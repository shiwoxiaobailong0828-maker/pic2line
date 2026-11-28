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
 * 油漆桶：读取涂层像素走纯函数 bucketFillPixels；障碍 = lineCanvas 黑线掩码（亮度<128）。
 * 透明连通区可填充；已有颜色区域可在容差内直接换色；填充后外扩 1px 盖住抗锯齿白边。
 */
import { History } from './history.js'

const HISTORY_CAP = 10
// 涂层后备像素上限：涂层后备尺寸取「底图原生像素」（保证线条清晰、导出高分辨率），
// 上限 200 万像素以控制每张快照内存（200万×4×10 ≈ 80MB 上限）。
const MAX_BACKING_PIXELS = 2000000
const VALID_TOOLS = new Set(['brush', 'bucket', 'eraser', 'eyedropper'])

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

/* 油漆桶颜色容差：每通道最大差值，用于「同色区域换色」，也容忍轻微抗锯齿/半透明差异 */
const BUCKET_TOLERANCE = 28

/**
 * 纯函数（零 DOM）：把线条障碍掩码做 1px 4 邻域膨胀。
 * 用于「防漏色」：线稿有 1px 断口时，把障碍向外扩一圈把缝堵上；
 * 因为页面用 multiply 混合，掩码变粗不会让黑线视觉变粗。
 * @param {Uint8Array} mask 1=障碍
 * @param {number} w
 * @param {number} h
 * @returns {Uint8Array} 新掩码（不修改入参）
 */
export function dilateMask(mask, w, h) {
  const n = (w > 0 && h > 0) ? w * h : 0
  const out = new Uint8Array(n)
  if (!mask || !n) return out
  for (let y = 0; y < h; y++) {
    const row = y * w
    for (let x = 0; x < w; x++) {
      const i = row + x
      if (!mask[i]) continue
      out[i] = 1
      if (x > 0) out[i - 1] = 1
      if (x < w - 1) out[i + 1] = 1
      if (y > 0) out[i - w] = 1
      if (y < h - 1) out[i + w] = 1
    }
  }
  return out
}

/**
 * 纯像素级油漆桶（零 DOM，可在 Node 单测）。
 * 支持两种语义：
 *   1) 种子为透明：填充与种子连通的透明区域（mask===0）；
 *   2) 种子已有颜色：替换与种子颜色在容差内的连通色块（可直接换色重填）。
 * 填充后对区域外扩 1px，盖住线稿抗锯齿灰边（仍避让 mask 与其它已上色像素）。
 * @param {Uint8ClampedArray} data RGBA 像素（原地修改）
 * @param {number} w
 * @param {number} h
 * @param {Uint8Array} mask 线条障碍掩码（1=不可填）
 * @param {number} seedX 种子 x（像素）
 * @param {number} seedY 种子 y（像素）
 * @param {number[]} target 目标颜色 [r,g,b]
 * @param {number} [tolerance=28] 每通道容差
 * @returns {number} 实际填充/改色的像素数（0 表示未做任何事）
 */
export function bucketFillPixels(data, w, h, mask, seedX, seedY, target, tolerance = BUCKET_TOLERANCE) {
  if (!data || !mask || !target || target.length < 3) return 0
  if (!(w > 0) || !(h > 0)) return 0
  const T = typeof tolerance === 'number' && isFinite(tolerance) && tolerance >= 0
    ? tolerance : BUCKET_TOLERANCE
  const x0 = Math.floor(seedX)
  const y0 = Math.floor(seedY)
  if (!(x0 >= 0) || !(y0 >= 0) || x0 >= w || y0 >= h) return 0
  const seedI = y0 * w + x0
  if (mask[seedI] !== 0) return 0
  const sp = seedI * 4
  const sa = data[sp + 3]
  const transparentSeed = sa < 16
  const sr = data[sp]
  const sg = data[sp + 1]
  const sb = data[sp + 2]
  const tr = target[0] | 0
  const tg = target[1] | 0
  const tb = target[2] | 0
  // 种子已是目标色：不产生无效历史快照
  if (!transparentSeed && sr === tr && sg === tg && sb === tb) return 0

  const N = w * h
  const visited = new Uint8Array(N)
  const filled = new Uint8Array(N)
  const match = (i) => {
    if (mask[i] !== 0) return false
    const p = i * 4
    const a = data[p + 3]
    if (transparentSeed) return a < 16
    return a >= 16 &&
      Math.abs(data[p] - sr) <= T &&
      Math.abs(data[p + 1] - sg) <= T &&
      Math.abs(data[p + 2] - sb) <= T
  }

  // 扫描线（Span Flood Fill）：一次吃掉整行连续可填段，再向上下行撒种子。
  // 比逐像素 4 邻域压栈快得多（大图尤明显），语义与逐像素版完全一致：
  // 透明区填充 / 已涂区容差换色 / 同色跳过返回 0 / mask 不可越界。
  let count = 0
  const fillPixel = (i) => {
    const p = i * 4
    data[p] = tr
    data[p + 1] = tg
    data[p + 2] = tb
    data[p + 3] = 255
    filled[i] = 1
    count += 1
  }
  const stack = [seedI]
  while (stack.length > 0) {
    const start = stack.pop()
    if (visited[start] || !match(start)) continue
    const y = (start / w) | 0
    const row = y * w
    let xl = start - row
    let xr = xl
    // 向左右扩展当前连续段（遇到已访问/不可填/颜色不符即停）
    while (xl > 0 && !visited[row + xl - 1] && match(row + xl - 1)) xl -= 1
    while (xr < w - 1 && !visited[row + xr + 1] && match(row + xr + 1)) xr += 1
    for (let x = xl; x <= xr; x++) {
      const i = row + x
      if (visited[i]) continue
      visited[i] = 1
      fillPixel(i)
    }
    // 扫描上/下一行同区间，把可填像素作为新种子
    const scanRow = (yy) => {
      if (yy < 0 || yy >= h) return
      const r2 = yy * w
      for (let x = xl; x <= xr; x++) {
        const i = r2 + x
        if (!visited[i] && match(i)) stack.push(i)
      }
    }
    scanRow(y - 1)
    scanRow(y + 1)
  }
  if (count === 0) return 0

  // 边缘外扩 1px：只吞透明邻居，既不越过线条也不覆盖别的颜色块
  const added = new Uint8Array(N)
  const list = []
  const consider = (n) => {
    if (mask[n] !== 0 || filled[n] || added[n]) return
    if (data[n * 4 + 3] >= 16) return
    added[n] = 1
    list.push(n)
  }
  for (let i = 0; i < N; i++) {
    if (!filled[i]) continue
    const y = (i / w) | 0
    const x = i - y * w
    if (x > 0) consider(i - 1)
    if (x < w - 1) consider(i + 1)
    if (y > 0) consider(i - w)
    if (y < h - 1) consider(i + w)
  }
  for (let k = 0; k < list.length; k++) {
    const p = list[k] * 4
    data[p] = tr
    data[p + 1] = tg
    data[p + 2] = tb
    data[p + 3] = 255
    filled[list[k]] = 1
    count += 1
  }
  return count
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
    this._rawLineMask = null
    this._gapClose = false
    this._pickCb = null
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
    this._rawLineMask = this._buildLineMask(src)
    this._lineMask = this._gapClose ? dilateMask(this._rawLineMask, w, h) : this._rawLineMask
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

  /**
   * 开启/关闭「防漏色」：开启时把原始线条掩码膨胀 1px 再交给油漆桶，
   * 可堵住线稿 1px 断口；关闭时恢复原始掩码。可重复调用。
   * @param {boolean} enabled
   */
  setGapClose(enabled) {
    if (this._destroyed) return
    this._gapClose = !!enabled
    if (!this._ready || !this._rawLineMask) return
    this._lineMask = this._gapClose
      ? dilateMask(this._rawLineMask, this._w, this._h)
      : this._rawLineMask
  }

  /** 注册取色回调：吸管点到有效颜色时回调 '#rrggbb'，点到透明区回调 null */
  onPick(cb) {
    if (this._destroyed) return
    if (typeof cb === 'function') this._pickCb = cb
  }

  /**
   * 读取涂层指定像素的 RGBA：alpha>=16 返回 '#rrggbb'；透明或越界返回 null。
   * @param {number} fx 涂层像素坐标
   * @param {number} fy
   * @returns {string|null}
   */
  pickColorAt(fx, fy) {
    if (!this._ready || this._destroyed || !this._ctx) return null
    const x = Math.floor(fx)
    const y = Math.floor(fy)
    if (!(x >= 0) || !(y >= 0) || x >= this._w || y >= this._h) return null
    try {
      const d = this._ctx.getImageData(x, y, 1, 1).data
      if (d[3] < 16) return null
      const hx = (v) => v.toString(16).padStart(2, '0')
      return '#' + hx(d[0]) + hx(d[1]) + hx(d[2])
    } catch (err) {
      return null
    }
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

  /** 是否可撤销（供返回确认等处使用） */
  canUndo() {
    return !this._destroyed && this._history.canUndo()
  }

  /** 是否可重做 */
  canRedo() {
    return !this._destroyed && this._history.canRedo()
  }

  /** 中止当前进行中的笔画并回滚半笔（供双指缩放手势抢占时调用） */
  cancelStroke() {
    if (this._drawing) this._cancelStroke(true)
  }

  /**
   * 载入已保存的涂色层（断点续涂）：把 source（Image/Canvas）缩放绘制到涂层，
   * 并以当前状态重置历史（此后第一笔撤销回到这个已载入状态）。
   * @param {CanvasImageSource} source
   * @returns {boolean}
   */
  restoreColor(source) {
    if (!this._ready || this._destroyed || !this._ctx || !source) return false
    if (!(this._w > 0) || !(this._h > 0)) return false
    try {
      this._cancelStroke(true)
      this._ctx.clearRect(0, 0, this._w, this._h)
      this._ctx.globalCompositeOperation = 'source-over'
      this._ctx.drawImage(source, 0, 0, this._w, this._h)
    } catch (err) {
      return false
    }
    this._history.reset()
    this._seedInitialSnapshot()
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
   * 导出合成画布：白底 → colorCanvas →（multiply）lineCanvas，尺寸与涂层一致。
   * 用 multiply 叠加线稿，保证黑色线条始终盖在最上层、不会被涂层糊掉，
   * 与编辑画布上 CSS mix-blend-mode:multiply 的所见一致。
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
    // 先画涂层（白底之上），再用 multiply 叠加线稿：黑线压在最上层
    try {
      c.drawImage(this._colorCanvas, 0, 0, w, h)
    } catch (err) {
      /* 涂层绘制失败则只导出白底与线稿 */
    }
    c.globalCompositeOperation = 'multiply'
    if (this._lineCanvas) {
      try {
        c.drawImage(this._lineCanvas, 0, 0, w, h)
      } catch (err) {
        /* 底图绘制失败则导出白底+涂层 */
      }
    }
    c.globalCompositeOperation = 'source-over'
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
    this._rawLineMask = null
    this._pickCb = null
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
    if (this._tool === 'eyedropper') {
      const hex = this.pickColorAt(pt.x, pt.y)
      if (typeof this._pickCb === 'function') {
        try { this._pickCb(hex) } catch (err) { /* 回调异常不影响编辑器 */ }
      }
      return
    }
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
    // 用 clientWidth（不受 CSS transform 影响）换算画笔像素宽度：
    // 放大到 3× 时 getBoundingClientRect().width 会变成 1/3，导致笔触视觉变细；
    // clientWidth 始终是布局宽度，缩放多少倍笔触在底图上的像素粗细都一样。
    let dpr = this._dpr
    try {
      const cw = this._colorCanvas.clientWidth
      if (cw > 0) dpr = this._w / cw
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
   * 油漆桶：读取整张涂层像素，交给纯函数 bucketFillPixels 做「扫描/换色 + 外扩 1px」，
   * 再写回并提交快照。支持已涂区域直接换色；点在黑线上或与目标同色时无操作、不产生历史。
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
    const count = bucketFillPixels(img.data, w, h, mask, x0, y0, this._colorRGB, BUCKET_TOLERANCE)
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
