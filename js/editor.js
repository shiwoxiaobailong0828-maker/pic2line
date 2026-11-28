/**
 * editor.js — Pic2Line 涂色编辑器引擎（零依赖，原生 ES Module）
 *
 * 结构：lineCanvas 为只读底图，colorCanvas 为透明涂层，所有绘制只落在涂层上。
 * 坐标映射统一用 colorCanvas.getBoundingClientRect() 反算到画布像素：
 *   x = (clientX - rect.left) / rect.width  * canvas.width
 *   y = (clientY - rect.top)  / rect.height * canvas.height
 * 即使 #canvas-wrap 被 CSS transform 缩放（缩放按钮）也保持准确，不用 offsetX/offsetY。
 *
 * 撤销模型（快照后置，配合 history.js）：
 * - setSource 后压入一张空白初始快照作栈底；
 * - 每笔（画笔/橡皮收笔、油漆桶填色、清空）结束用 ctx.getImageData 存快照并 push；
 * - undo() = putImageData 上一个快照，redo() = putImageData 下一个快照；
 * - 栈深 10（含栈底），超出丢最旧。
 *
 * 油漆桶：扫描线 span flood fill；障碍 = lineCanvas 的黑线像素（亮度<128 且不透明）
 * 或 colorCanvas 中已有非透明像素；只填透明连通区，用当前颜色（不透明）填充。
 */
import { History } from './history.js'

const HISTORY_CAP = 10
// 涂层后备像素上限：涂层后备尺寸取「底图原生像素」（保证线条清晰、导出高分辨率），
// 上限 200 万像素以控制每张快照内存（200万×4×10 ≈ 80MB 上限）。
const MAX_BACKING_PIXELS = 2000000
const VALID_TOOLS = new Set(['brush', 'bucket', 'eraser'])

function isCanvasLike(v) {
  return !!v && typeof v === 'object' && typeof v.getContext === 'function'
}

/** 归一化颜色：接受 #rgb / #rrggbb / rgb / rrggbb，返回 '#rrggbb'，非法返回 null */
function normalizeHex(hex) {
  if (typeof hex !== 'string') return null
  let s = hex.trim()
  if (s.charAt(0) === '#') s = s.slice(1)
  if (/^[0-9a-fA-F]{3}$/.test(s)) {
    s = s.charAt(0) + s.charAt(0) + s.charAt(1) + s.charAt(1) + s.charAt(2) + s.charAt(2)
  }
  if (!/^[0-9a-fA-F]{6}$/.test(s)) return null
  return '#' + s.toLowerCase()
}

/** '#rrggbb' -> [r, g, b]（0..255） */
function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

export class PaintEditor {
  /**
   * @param {{ lineCanvas?: HTMLCanvasElement, colorCanvas?: HTMLCanvasElement, container?: HTMLElement }} options
   * 传入非法对象时编辑器保持「未就绪」空转状态，所有方法安全兜底不抛错。
   */
  constructor(options) {
    const opts = options && typeof options === 'object' ? options : {}
    this._colorCanvas = isCanvasLike(opts.colorCanvas) ? opts.colorCanvas : null
    this._lineCanvas = isCanvasLike(opts.lineCanvas) ? opts.lineCanvas : null
    this._container = opts.container && typeof opts.container === 'object' ? opts.container : null
    this._ctx = null
    this._lineMask = null
    this._w = 0
    this._h = 0
    this._dpr = 1
    this._ready = false
    this._destroyed = false
    this._tool = 'brush'
    this._color = '#0866ff'
    this._colorRGB = hexToRgb(this._color)
    this._size = 8
    this._history = new History(HISTORY_CAP)
    this._callbacks = []
    this._drawing = false
    this._activePointerId = null
    this._last = null
    this._manualListeners = []
    this._abort = typeof AbortController === 'function' ? new AbortController() : null

    if (this._colorCanvas) {
      try {
        this._ctx = this._colorCanvas.getContext('2d', { willReadFrequently: true })
      } catch (err) {
        this._ctx = null
      }
      try {
        this._colorCanvas.style.touchAction = 'none'
      } catch (err) {
        /* 样式设置失败不致命（CSS 里通常已有 touch-action:none） */
      }
    }

    this._onPointerDown = this._handlePointerDown.bind(this)
    this._onPointerMove = this._handlePointerMove.bind(this)
    this._onPointerUp = this._handlePointerUp.bind(this)
    this._onWindowBlur = this._handleWindowBlur.bind(this)
    this._onContextMenu = this._handleContextMenu.bind(this)
    this._bindEvents()
  }

  /* ===================== 公开 API ===================== */

  /**
   * 用 lineCanvas 的显示尺寸初始化 colorCanvas（按 devicePixelRatio 缩放后备像素），
   * 清空涂层、重建线条障碍掩码、重置历史（并压入空白初始快照作栈底）。
   * 需在编辑屏可见后调用（clientWidth 才有效；不可见时回退用 lineCanvas 的像素尺寸）。
   */
  setSource(lineCanvas) {
    if (this._destroyed) return
    const src = isCanvasLike(lineCanvas) ? lineCanvas : null
    if (!src || !this._colorCanvas || !this._ctx) return
    if (src === this._colorCanvas) return
    this._cancelStroke()
    const lw = typeof src.width === 'number' ? Math.round(src.width) : 0
    const lh = typeof src.height === 'number' ? Math.round(src.height) : 0
    const cw = (typeof src.clientWidth === 'number' && src.clientWidth > 0) ? src.clientWidth : lw
    const ch = (typeof src.clientHeight === 'number' && src.clientHeight > 0) ? src.clientHeight : lh
    if (!(lw > 0) || !(lh > 0) || !(cw > 0) || !(ch > 0)) return
    // 涂层后备尺寸尽量取底图原生像素（线条清晰、油漆桶边界可靠、导出分辨率高）；
    // 超过像素上限时等比降采样。CSS 显示尺寸仍取 clientWidth/Height（与 line-canvas 对齐）。
    let scale = 1
    const est = lw * lh
    if (est > MAX_BACKING_PIXELS) {
      scale = Math.sqrt(MAX_BACKING_PIXELS / est)
    }
    const w = Math.max(1, Math.round(lw * scale))
    const h = Math.max(1, Math.round(lh * scale))
    this._colorCanvas.width = w
    this._colorCanvas.height = h
    // 不写死内联显示尺寸：CSS 里 #color-canvas 用 inset:0 / 100% 跟随 #line-canvas，
    // 这样旋转屏幕或改变窗口时两层自动对齐（写死 px 会导致旋转后错位、涂色落点偏移）。
    this._w = w
    this._h = h
    this._dpr = w / cw
    this._lineCanvas = src
    this._lineMask = this._buildLineMask(src)
    this._history.reset()
    this._ready = true
    this._ctx.clearRect(0, 0, w, h)
    this._seedInitialSnapshot()
    this._notify()
  }

  /** 设置工具：'brush' | 'bucket' | 'eraser'；非法值忽略 */
  setTool(tool) {
    if (this._destroyed) return
    if (typeof tool !== 'string' || !VALID_TOOLS.has(tool)) return
    this._tool = tool
  }

  /** 设置颜色：接受 #rgb / #rrggbb；非法值忽略 */
  setColor(hex) {
    if (this._destroyed) return
    const c = normalizeHex(hex)
    if (!c) return
    this._color = c
    this._colorRGB = hexToRgb(c)
  }

  /** 设置笔刷大小（逻辑像素，钳制到 2..40）；非法值忽略 */
  setSize(px) {
    if (this._destroyed) return
    if (typeof px !== 'number' || !isFinite(px)) return
    this._size = Math.min(40, Math.max(2, px))
  }

  /** 撤销：成功恢复上一个快照返回 true；不可撤销/未就绪返回 false */
  undo() {
    if (!this._ready || this._destroyed || this._drawing) return false
    const snap = this._history.undo()
    if (!snap) return false
    if (!this._applySnapshot(snap)) {
      this._history.redo()
      return false
    }
    this._notify()
    return true
  }

  /** 重做：成功恢复下一个快照返回 true；不可重做/未就绪返回 false */
  redo() {
    if (!this._ready || this._destroyed || this._drawing) return false
    const snap = this._history.redo()
    if (!snap) return false
    if (!this._applySnapshot(snap)) {
      this._history.undo()
      return false
    }
    this._notify()
    return true
  }

  /** 清空涂层（可撤销：压入清空后的快照；画布本就空白时不产生多余撤销步） */
  clear() {
    if (!this._ready || this._destroyed || this._drawing) return
    const ctx = this._ctx
    if (!ctx || this._w <= 0 || this._h <= 0) return
    if (this._isBlank()) {
      this._history.reset()
      this._seedInitialSnapshot()
      this._notify()
      return
    }
    ctx.clearRect(0, 0, this._w, this._h)
    this._commit()
  }

  /**
   * 导出合成画布：白底 → lineCanvas → colorCanvas，尺寸与涂层一致。
   * 未就绪或无 DOM 环境时返回 null / 1×1 白画布兜底。
   * @returns {HTMLCanvasElement|null}
   */
  toExportCanvas() {
    if (typeof document === 'undefined' || !document.createElement) return null
    const w = this._w
    const h = this._h
    const out = document.createElement('canvas')
    if (!this._ready || !(w > 0) || !(h > 0)) {
      out.width = 1
      out.height = 1
      const c0 = out.getContext('2d')
      if (c0) {
        c0.fillStyle = '#ffffff'
        c0.fillRect(0, 0, 1, 1)
      }
      return out
    }
    out.width = w
    out.height = h
    const c = out.getContext('2d')
    if (!c) return out
    c.fillStyle = '#ffffff'
    c.fillRect(0, 0, w, h)
    if (this._lineCanvas) {
      try {
        c.drawImage(this._lineCanvas, 0, 0, w, h)
      } catch (err) {
        /* 底图绘制失败则导出纯白底 */
      }
    }
    try {
      c.drawImage(this._colorCanvas, 0, 0)
    } catch (err) {
      /* 涂层绘制失败则只导出底图 */
    }
    return out
  }

  /**
   * 注册状态回调：每次操作后（以及注册时立即）回调 { canUndo, canRedo }。
   * 回调异常被隔离，不影响引擎。
   */
  onStateChange(cb) {
    if (this._destroyed) return
    if (typeof cb !== 'function') return
    this._callbacks.push(cb)
    try {
      cb({ canUndo: this._history.canUndo(), canRedo: this._history.canRedo() })
    } catch (err) {
      /* 忽略回调异常 */
    }
  }

  /** 解绑所有事件、释放引用；可重复调用 */
  destroy() {
    if (this._destroyed) return
    this._destroyed = true
    this._cancelStroke()
    if (this._abort) {
      try {
        this._abort.abort()
      } catch (err) {
        /* 忽略 */
      }
      this._abort = null
    }
    const manual = this._manualListeners
    this._manualListeners = []
    for (let i = 0; i < manual.length; i++) {
      try {
        manual[i][0].removeEventListener(manual[i][1], manual[i][2], false)
      } catch (err) {
        /* 忽略 */
      }
    }
    this._callbacks = []
    this._history.reset()
    this._lineMask = null
    this._lineCanvas = null
    this._container = null
    this._ctx = null
    this._colorCanvas = null
    this._ready = false
  }

  /* ===================== 指针交互 ===================== */

  _handlePointerDown(e) {
    if (!this._ready || this._destroyed || this._drawing) return
    if (!e || !e.isPrimary || e.button !== 0) return
    const pt = this._toCanvasPoint(e)
    if (!pt) return
    if (e.cancelable) e.preventDefault()
    if (this._tool === 'bucket') {
      this._bucketFill(pt.x, pt.y)
      return
    }
    const ctx = this._ctx
    if (!ctx) return
    this._drawing = true
    this._activePointerId = e.pointerId
    try {
      if (typeof this._colorCanvas.setPointerCapture === 'function') {
        this._colorCanvas.setPointerCapture(e.pointerId)
      }
    } catch (err) {
      /* 捕获失败不致命：move/up 已挂在 window 上兜底 */
    }
    ctx.save()
    ctx.globalCompositeOperation = this._tool === 'eraser' ? 'destination-out' : 'source-over'
    ctx.strokeStyle = this._color
    // 动态取当前显示宽度换算画笔像素宽度，避免旋转/改窗口后 _dpr 失效导致笔触变粗变细
    let dpr = this._dpr
    try {
      const rect = this._colorCanvas.getBoundingClientRect()
      if (rect && rect.width > 0) dpr = this._w / rect.width
    } catch (err) { /* 忽略，沿用 setSource 时的 dpr */ }
    ctx.lineWidth = Math.max(1, this._size * dpr)
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(pt.x, pt.y)
    ctx.lineTo(pt.x + 0.01, pt.y)
    ctx.stroke()
    this._last = pt
  }

  _handlePointerMove(e) {
    if (!this._drawing || this._destroyed) return
    if (!e || e.pointerId !== this._activePointerId) return
    if (e.cancelable) e.preventDefault()
    let events = null
    if (typeof e.getCoalescedEvents === 'function') {
      try {
        events = e.getCoalescedEvents()
      } catch (err) {
        events = null
      }
    }
    if (events && events.length > 0) {
      for (let i = 0; i < events.length; i++) {
        this._drawSegment(events[i])
      }
    } else {
      this._drawSegment(e)
    }
  }

  _handlePointerUp(e) {
    if (!this._drawing || this._destroyed) return
    if (e && e.pointerId !== undefined && e.pointerId !== this._activePointerId) return
    if (e && e.cancelable) e.preventDefault()
    this._finishStroke()
  }

  _handleWindowBlur() {
    // 页面失焦/切后台：放弃进行中的笔画（不提交），避免指针状态卡死
    if (typeof document !== 'undefined' && !document.hidden) return
    this._cancelStroke(true)
  }

  _handleContextMenu(e) {
    if (e && e.cancelable) e.preventDefault()
  }

  /* ===================== 绘制内部 ===================== */

  /** 把指针事件坐标反算为涂层像素坐标（兼容 CSS transform 缩放） */
  _toCanvasPoint(e) {
    const canvas = this._colorCanvas
    if (!canvas) return null
    if (typeof e.clientX !== 'number' || typeof e.clientY !== 'number') return null
    const rect = canvas.getBoundingClientRect()
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) return null
    const x = ((e.clientX - rect.left) / rect.width) * canvas.width
    const y = ((e.clientY - rect.top) / rect.height) * canvas.height
    if (!isFinite(x) || !isFinite(y)) return null
    return { x, y }
  }

  /** 连点画一段（lineTo），笔触状态在 pointerdown 时已配置 */
  _drawSegment(e) {
    const pt = this._toCanvasPoint(e)
    if (!pt) return
    const last = this._last
    if (!last) {
      this._last = pt
      return
    }
    const ctx = this._ctx
    if (!ctx) return
    ctx.beginPath()
    ctx.moveTo(last.x, last.y)
    ctx.lineTo(pt.x, pt.y)
    ctx.stroke()
    this._last = pt
  }

  /** 收笔：恢复合成模式并提交快照 */
  _finishStroke() {
    this._cancelStroke(false)
    this._commit()
  }

  /**
   * 中断笔画：恢复上下文。rollback=true 时把这半笔已画的像素回滚到最近一次已提交快照
   * （用于 setSource / 失焦 / 销毁）；_finishStroke 传 false，因为马上要 commit。
   */
  _cancelStroke(rollback) {
    if (!this._drawing) return
    this._drawing = false
    this._activePointerId = null
    this._last = null
    const ctx = this._ctx
    if (ctx) {
      try {
        ctx.restore()
      } catch (err) {
        /* 忽略 */
      }
      if (rollback === true) {
        const cur = this._history && typeof this._history.current === 'function'
          ? this._history.current() : null
        if (cur) {
          try { ctx.putImageData(cur, 0, 0) } catch (err) { /* 尺寸不符时忽略 */ }
          this._notify()
        }
      }
    }
  }

  /**
   * 油漆桶：扫描线 span flood fill。
   * 可填充 = 非线条障碍（lineMask）且涂层 alpha===0；填充像素 alpha 置 255 后天然成为新障碍，
   * 无需单独的 visited 数组。种子在障碍上/越界时不做任何事。
   */
  _bucketFill(fx, fy) {
    const w = this._w
    const h = this._h
    const ctx = this._ctx
    const mask = this._lineMask
    if (!ctx || !mask || !(w > 0) || !(h > 0)) return
    const x0 = Math.floor(fx)
    const y0 = Math.floor(fy)
    if (!(x0 >= 0) || !(y0 >= 0) || x0 >= w || y0 >= h) return
    let img = null
    try {
      img = ctx.getImageData(0, 0, w, h)
    } catch (err) {
      return
    }
    const data = img.data
    const seedI = y0 * w + x0
    if (mask[seedI] !== 0 || data[seedI * 4 + 3] !== 0) return
    const cr = this._colorRGB[0]
    const cg = this._colorRGB[1]
    const cb = this._colorRGB[2]
    const stack = [x0, y0]
    let count = 0
    while (stack.length > 0) {
      const y = stack.pop()
      const x = stack.pop()
      const row = y * w
      const startI = row + x
      if (mask[startI] !== 0 || data[startI * 4 + 3] !== 0) continue
      let left = x
      while (left > 0) {
        const li = row + left - 1
        if (mask[li] !== 0 || data[li * 4 + 3] !== 0) break
        left -= 1
      }
      let spanUp = false
      let spanDown = false
      let cx = left
      while (cx < w) {
        const ci = row + cx
        if (mask[ci] !== 0 || data[ci * 4 + 3] !== 0) break
        const p = ci * 4
        data[p] = cr
        data[p + 1] = cg
        data[p + 2] = cb
        data[p + 3] = 255
        count += 1
        if (y > 0) {
          const ui = ci - w
          if (mask[ui] === 0 && data[ui * 4 + 3] === 0) {
            if (!spanUp) {
              stack.push(cx, y - 1)
              spanUp = true
            }
          } else {
            spanUp = false
          }
        } else {
          spanUp = false
        }
        if (y < h - 1) {
          const di = ci + w
          if (mask[di] === 0 && data[di * 4 + 3] === 0) {
            if (!spanDown) {
              stack.push(cx, y + 1)
              spanDown = true
            }
          } else {
            spanDown = false
          }
        } else {
          spanDown = false
        }
        cx += 1
      }
    }
    if (count === 0) return
    try {
      ctx.putImageData(img, 0, 0)
    } catch (err) {
      return
    }
    this._commit()
  }

  /**
   * 构建线条障碍掩码（与涂层同分辨率）：把 lineCanvas 缩放绘制到离屏画布后读像素，
   * 亮度<128 且 alpha>=128 的像素记为障碍。失败（无 DOM/跨域污染）退化为全零掩码，
   * 油漆桶仍以「已涂像素」为界。
   */
  _buildLineMask(src) {
    const w = this._w
    const h = this._h
    const mask = new Uint8Array(w * h)
    if (!(w > 0) || !(h > 0)) return mask
    if (typeof document === 'undefined' || !document.createElement) return mask
    try {
      const off = document.createElement('canvas')
      off.width = w
      off.height = h
      const octx = off.getContext('2d', { willReadFrequently: true })
      if (!octx) return mask
      octx.drawImage(src, 0, 0, w, h)
      const d = octx.getImageData(0, 0, w, h).data
      for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
        if (d[p + 3] < 128) continue
        const lum = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2]
        if (lum < 128) mask[i] = 1
      }
    } catch (err) {
      return new Uint8Array(w * h)
    }
    return mask
  }

  /* ===================== 历史 / 状态 ===================== */

  /** 操作结束：压入当前快照并通知 */
  _commit() {
    if (!this._ready || this._destroyed) return
    if (!this._ctx || this._w <= 0 || this._h <= 0) return
    try {
      this._history.push(this._ctx.getImageData(0, 0, this._w, this._h))
    } catch (err) {
      /* 快照失败：保持现状，不中断 */
    }
    this._notify()
  }

  /** 压入初始空白快照作栈底；失败则标记未就绪 */
  _seedInitialSnapshot() {
    if (!this._ctx || this._w <= 0 || this._h <= 0) {
      this._ready = false
      return
    }
    try {
      this._history.push(this._ctx.getImageData(0, 0, this._w, this._h))
    } catch (err) {
      this._ready = false
    }
  }

  /** 应用快照到涂层（尺寸不匹配/失败返回 false） */
  _applySnapshot(snap) {
    if (!this._ctx || !snap) return false
    if (snap.width !== this._w || snap.height !== this._h) return false
    try {
      this._ctx.putImageData(snap, 0, 0)
    } catch (err) {
      return false
    }
    return true
  }

  /** 涂层是否全透明（读取失败按「非空」处理，走可撤销路径） */
  _isBlank() {
    if (!this._ctx || this._w <= 0 || this._h <= 0) return true
    try {
      const d = this._ctx.getImageData(0, 0, this._w, this._h).data
      for (let i = 3; i < d.length; i += 4) {
        if (d[i] !== 0) return false
      }
      return true
    } catch (err) {
      return false
    }
  }

  /** 通知所有注册回调最新的按钮可用态 */
  _notify() {
    if (this._destroyed) return
    const state = { canUndo: this._history.canUndo(), canRedo: this._history.canRedo() }
    const list = this._callbacks.slice()
    for (let i = 0; i < list.length; i++) {
      try {
        list[i](state)
      } catch (err) {
        /* 回调异常不外抛 */
      }
    }
  }

  /* ===================== 事件绑定 ===================== */

  _bindEvents() {
    const canvas = this._colorCanvas
    if (!canvas || typeof window === 'undefined') return
    this._addListener(canvas, 'pointerdown', this._onPointerDown)
    this._addListener(window, 'pointermove', this._onPointerMove)
    this._addListener(window, 'pointerup', this._onPointerUp)
    this._addListener(window, 'pointercancel', this._onPointerUp)
    this._addListener(canvas, 'lostpointercapture', this._onPointerUp)
    this._addListener(window, 'blur', this._onWindowBlur)
    if (typeof document !== 'undefined') {
      this._addListener(document, 'visibilitychange', this._onWindowBlur)
    }
    this._addListener(canvas, 'contextmenu', this._onContextMenu)
  }

  /** 优先用 AbortController signal 解绑；老环境退化为手动登记 */
  _addListener(target, type, handler) {
    if (!target || typeof target.addEventListener !== 'function') return
    if (this._abort) {
      target.addEventListener(type, handler, { signal: this._abort.signal })
    } else {
      target.addEventListener(type, handler, false)
      this._manualListeners.push([target, type, handler])
    }
  }
}
