/**
 * Pic2Line · 「照片 → 线稿」图像处理模块（子代理 A）
 *
 * 结构分两层：
 *   1) 纯函数（不碰 DOM，可在 Node 里单测）：
 *      toGray / gaussianBlur / sobel / binarize / denoise
 *   2) DOM 包装：renderLineArt（内部只调用纯函数处理 ImageData）
 *
 * 线稿流水线：降采样(长边 ≤ maxEdge) → 灰度 → 高斯平滑(radius)
 *             → Sobel 梯度(0..255 归一) → 二值化(threshold，越小黑线越多)
 *             → 去孤立点
 * 零第三方依赖；目标环境：现代 Chromium/WebKit（小米浏览器等）。
 */

// ==================== 内部工具 ====================

/** 校验正整数尺寸；非法则抛 TypeError（带函数名前缀，便于定位） */
function posInt(v, name, who) {
  const n = Number(v)
  if (!Number.isInteger(n) || n <= 0) {
    throw new TypeError(`${who}: ${name} 必须是正整数（收到 ${String(v)}）`)
  }
  return n
}

/** 校验像素缓冲：任意带 length 的数组/类型化数组，且长度足够 */
function requirePixels(arr, minLen, who) {
  if (arr == null || (typeof arr !== 'object' && typeof arr !== 'function')
      || typeof arr.length !== 'number' || arr.length < minLen) {
    const got = arr == null ? 'null' : (typeof arr.length === 'number' ? arr.length : '无 length')
    throw new TypeError(`${who}: 像素数据无效或长度不足（需要 ≥ ${minLen}，收到 ${got}）`)
  }
  return arr
}

// ==================== 纯函数（Node 可单测） ====================

/**
 * RGBA → 灰度。
 * @param {Uint8ClampedArray|Array} data 长度 ≥ w*h*4
 * @param {number} w 正整数宽
 * @param {number} h 正整数高
 * @returns {Float32Array} 长度 w*h，取值 0..255；透明像素按白底合成（利于线稿）
 */
export function toGray(data, w, h) {
  w = posInt(w, 'w', 'toGray')
  h = posInt(h, 'h', 'toGray')
  const n = w * h
  requirePixels(data, n * 4, 'toGray')
  const gray = new Float32Array(n)
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const a = data[j + 3] / 255
    const lum = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2]
    gray[i] = lum * a + 255 * (1 - a)
  }
  return gray
}

/**
 * 可分离高斯模糊（边缘用复制式 clamp 采样）。
 * @param {Float32Array} gray 长度 ≥ w*h
 * @param {number} radius 高斯 σ，推荐 0.5..3；< 0.05 视为不模糊；上限 10
 * @returns {Float32Array} 新数组，不修改入参
 */
export function gaussianBlur(gray, w, h, radius = 1.4) {
  w = posInt(w, 'w', 'gaussianBlur')
  h = posInt(h, 'h', 'gaussianBlur')
  const n = w * h
  requirePixels(gray, n, 'gaussianBlur')
  let sigma = Number(radius)
  if (!Number.isFinite(sigma) || sigma < 0) sigma = 0
  if (sigma > 10) sigma = 10
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = gray[i]
  if (sigma < 0.05) return out
  // 一维高斯核（水平/垂直共用，可分离）
  const tapR = Math.max(1, Math.ceil(sigma * 3))
  const size = tapR * 2 + 1
  const kernel = new Float32Array(size)
  let sum = 0
  for (let k = -tapR; k <= tapR; k++) {
    const v = Math.exp(-(k * k) / (2 * sigma * sigma))
    kernel[k + tapR] = v
    sum += v
  }
  for (let k = 0; k < size; k++) kernel[k] /= sum
  // 水平 pass → tmp，垂直 pass → out
  const tmp = new Float32Array(n)
  for (let y = 0; y < h; y++) {
    const row = y * w
    for (let x = 0; x < w; x++) {
      let acc = 0
      for (let k = -tapR; k <= tapR; k++) {
        let sx = x + k
        if (sx < 0) sx = 0
        else if (sx >= w) sx = w - 1
        acc += kernel[k + tapR] * gray[row + sx]
      }
      tmp[row + x] = acc
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc = 0
      for (let k = -tapR; k <= tapR; k++) {
        let sy = y + k
        if (sy < 0) sy = 0
        else if (sy >= h) sy = h - 1
        acc += kernel[k + tapR] * tmp[sy * w + x]
      }
      out[y * w + x] = acc
    }
  }
  return out
}

/**
 * 中值滤波：去掉细小纹理/孤立噪点（树叶、草地这类高频细节会被抹平成色块），
 * 同时保留大结构边缘。用于「照片简化」，让照片更接近可涂色的卡通线稿。
 * @param {Float32Array} gray 长度 ≥ w*h
 * @param {number} [radius=1] 窗口半径（0..3 → 3x3/7x7）
 * @returns {Float32Array} 长度 w*h 的新数组（不修改入参）
 */
export function medianFilter(gray, w, h, radius = 1) {
  w = posInt(w, 'w', 'medianFilter')
  h = posInt(h, 'h', 'medianFilter')
  const n = w * h
  requirePixels(gray, n, 'medianFilter')
  let r = Math.floor(Number(radius))
  if (!Number.isFinite(r) || r < 0) r = 1
  r = Math.min(3, r)
  if (r === 0) return Float32Array.from(gray.subarray ? gray.subarray(0, n) : gray.slice(0, n))
  const out = new Float32Array(n)
  const win = []
  for (let y = 0; y < h; y++) {
    const y0 = y - r < 0 ? 0 : y - r
    const y1 = y + r >= h ? h - 1 : y + r
    for (let x = 0; x < w; x++) {
      const x0 = x - r < 0 ? 0 : x - r
      const x1 = x + r >= w ? w - 1 : x + r
      win.length = 0
      for (let yy = y0; yy <= y1; yy++) {
        const row = yy * w
        for (let xx = x0; xx <= x1; xx++) win.push(gray[row + xx])
      }
      win.sort((a, b) => a - b)
      out[y * w + x] = win[win.length >> 1]
    }
  }
  return out
}

/** Sobel 归一化系数：理论最大梯度 4*255*√2 映射为 255（硬边缘≈180，不会全黑/全白） */
const SOBEL_NORM = 1 / (4 * Math.SQRT2)

/**
 * 3x3 Sobel 梯度幅值，归一化到 0..255。
 * @param {Float32Array} gray 长度 ≥ w*h
 * @returns {Float32Array} 长度 w*h；平坦区为 0，硬边缘 ≈ 180
 */
export function sobel(gray, w, h) {
  w = posInt(w, 'w', 'sobel')
  h = posInt(h, 'h', 'sobel')
  const n = w * h
  requirePixels(gray, n, 'sobel')
  const mag = new Float32Array(n)
  for (let y = 0; y < h; y++) {
    const yUp = (y > 0 ? y - 1 : 0) * w
    const yMid = y * w
    const yDown = (y < h - 1 ? y + 1 : h - 1) * w
    for (let x = 0; x < w; x++) {
      const xL = x > 0 ? x - 1 : 0
      const xR = x < w - 1 ? x + 1 : w - 1
      const tl = gray[yUp + xL], tc = gray[yUp + x], tr = gray[yUp + xR]
      const ml = gray[yMid + xL], mr = gray[yMid + xR]
      const bl = gray[yDown + xL], bc = gray[yDown + x], br = gray[yDown + xR]
      const gx = (tr + 2 * mr + br) - (tl + 2 * ml + bl)
      const gy = (bl + 2 * bc + br) - (tl + 2 * tc + tr)
      const m = Math.sqrt(gx * gx + gy * gy) * SOBEL_NORM
      mag[yMid + x] = m > 255 ? 255 : m
    }
  }
  return mag
}

/**
 * 梯度幅值 → 黑白 RGBA。mag ≥ threshold 判为线（黑）。
 * threshold 越小 → 黑线越多（符合直觉）；取值 0..255，非法值回退 64。
 * @returns {Uint8ClampedArray} 长度 w*h*4：线=(0,0,0,255)，底=(255,255,255,255)
 */
export function binarize(mag, w, h, threshold = 64) {
  w = posInt(w, 'w', 'binarize')
  h = posInt(h, 'h', 'binarize')
  const n = w * h
  requirePixels(mag, n, 'binarize')
  let t = Number(threshold)
  if (!Number.isFinite(t)) t = 64
  t = Math.min(255, Math.max(0, t))
  const out = new Uint8ClampedArray(n * 4)
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    if (mag[i] >= t) {
      out[j] = 0; out[j + 1] = 0; out[j + 2] = 0
    } else {
      out[j] = 255; out[j + 1] = 255; out[j + 2] = 255
    }
    out[j + 3] = 255
  }
  return out
}

/**
 * 二值图去孤立点：
 *   - 删除 8 邻域内没有任何黑邻居的孤立黑点（盐噪声）；
 *   - 填补被 ≥7 个黑邻居包围的白色小孔（胡椒噪声）。
 * 特意不做完整开运算——开运算的腐蚀步会把 1px 细线和端点整段抹掉。
 * 邻居越界直接跳过（不 clamp 到自身），保证边缘处的孤立点也能被删掉。
 * @param {Uint8ClampedArray} rgba 长度 ≥ w*h*4
 * @returns {Uint8ClampedArray} 新数组（长度 w*h*4），不修改入参
 */
export function denoise(rgba, w, h) {
  w = posInt(w, 'w', 'denoise')
  h = posInt(h, 'h', 'denoise')
  const n = w * h
  requirePixels(rgba, n * 4, 'denoise')
  const out = new Uint8ClampedArray(n * 4)
  for (let i = 0; i < n * 4; i++) out[i] = rgba[i]
  // 亮度 < 128 视为黑（线）
  const dark = new Uint8Array(n)
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    dark[i] = (0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2]) < 128 ? 1 : 0
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let dn = 0
      for (let dy = -1; dy <= 1; dy++) {
        const sy = y + dy
        if (sy < 0 || sy >= h) continue
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue
          const sx = x + dx
          if (sx < 0 || sx >= w) continue
          dn += dark[sy * w + sx]
        }
      }
      const j = (y * w + x) * 4
      if (dark[y * w + x] === 1 && dn === 0) {
        out[j] = 255; out[j + 1] = 255; out[j + 2] = 255
      } else if (dark[y * w + x] === 0 && dn >= 7) {
        out[j] = 0; out[j + 1] = 0; out[j + 2] = 0
      }
    }
  }
  return out
}

// ==================== DOM 包装（浏览器） ====================

function hasGlobal(name) {
  return typeof globalThis !== 'undefined' && typeof globalThis[name] !== 'undefined'
}

/** 读取图片源尺寸；HTMLImageElement / HTMLCanvasElement / ImageBitmap，含跨 realm 鸭子兜底 */
function readSourceSize(source) {
  if (source == null || (typeof source !== 'object' && typeof source !== 'function')) {
    throw new TypeError('renderLineArt: source 无效（需要 HTMLImageElement / HTMLCanvasElement / ImageBitmap）')
  }
  let w = 0
  let h = 0
  if (hasGlobal('HTMLImageElement') && source instanceof HTMLImageElement) {
    w = source.naturalWidth || source.width
    h = source.naturalHeight || source.height
  } else if (hasGlobal('HTMLCanvasElement') && source instanceof HTMLCanvasElement) {
    w = source.width
    h = source.height
  } else if (hasGlobal('ImageBitmap') && source instanceof ImageBitmap) {
    w = source.width
    h = source.height
  } else if (typeof source.width === 'number' && typeof source.height === 'number') {
    w = source.width
    h = source.height
  }
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    throw new TypeError('renderLineArt: source 尺寸无效（图片可能尚未加载完成）')
  }
  return { w: Math.round(w), h: Math.round(h) }
}

function createCanvas2D(w, h) {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    throw new Error('renderLineArt: 当前环境没有 DOM/Canvas（需在浏览器中调用）')
  }
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('renderLineArt: 无法获取 2D 绘图上下文')
  return { canvas, ctx }
}

/** 素描模式：幅值反转 → 白底灰线，边缘越强笔触越深 */
function writeSketch(mag, out) {
  const n = mag.length
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const m = mag[i] < 0 ? 0 : (mag[i] > 255 ? 255 : mag[i])
    const v = 255 - m
    out[j] = v; out[j + 1] = v; out[j + 2] = v; out[j + 3] = 255
  }
}

/* ===== 自适应阈值（让同一根滑杆在不同照片上都稳定出线，避免"要么全白要么全黑"） ===== */

/** 滑杆 1..100 → 目标线条覆盖率（占像素比例）：约 0.4% ~ 3.6%，越大线越多 */
function coverageFromSlider(slider) {
  const t = Math.min(100, Math.max(1, Number(slider) || 55)) / 100
  return 0.004 + t * 0.032
}

/** 取幅值直方图并按覆盖率求分位阈值；无有效边缘时返回 1（不产生黑线） */
function percentileThreshold(mag, n, coverage) {
  const hist = new Uint32Array(256)
  for (let i = 0; i < n; i++) {
    let v = mag[i]
    v = v < 0 ? 0 : (v > 255 ? 255 : (v | 0))
    hist[v]++
  }
  const target = (1 - coverage) * n
  let acc = 0
  for (let v = 0; v < 256; v++) {
    acc += hist[v]
    if (acc >= target) return v < 1 ? 1 : v
  }
  return 255
}

/** 素描自动拉伸：把 99 分位幅值映射到 255（增益 1..8），改善低对比照片的素描可读性 */
function autoLevelMagnitude(mag, n) {
  const hist = new Uint32Array(256)
  for (let i = 0; i < n; i++) {
    let v = mag[i]
    v = v < 0 ? 0 : (v > 255 ? 255 : (v | 0))
    hist[v]++
  }
  const target = 0.99 * n
  let acc = 0
  let p99 = 1
  for (let v = 0; v < 256; v++) {
    acc += hist[v]
    if (acc >= target) { p99 = v; break }
  }
  let gain = p99 > 1 ? 255 / p99 : 1
  if (!Number.isFinite(gain)) gain = 1
  gain = Math.min(8, Math.max(1, gain))
  if (gain <= 1.0001) return mag
  for (let i = 0; i < n; i++) {
    const m = mag[i] * gain
    mag[i] = m > 255 ? 255 : m
  }
  return mag
}

/**
 * 照片 → 线稿/素描，返回 { canvas, width, height }。
 * @param {HTMLImageElement|HTMLCanvasElement|ImageBitmap} source
 * @param {object} [opts]
 *   - maxEdge   目标长边上限，默认 1600（先降采样，防大图爆内存；范围 16..4096）
 *   - radius    高斯平滑 σ，默认 1.4（推荐 0.5..3）
 *   - threshold 线条浓度 1..100，默认 55；越大黑线越多（自适应按像素比例出线）
 *   - adaptive  默认 true：按分位自适应出线，保证不同照片都稳定有线条；false 时 threshold 当原始 0..255 阈值
 *   - mode      'line'（默认）= 白底黑线，可涂色；'sketch' = 灰度素描
 *   - simplify  默认 false；true 时先做两遍中值滤波抹平细碎纹理再描边，适合实景照片
 * @returns {{ canvas: HTMLCanvasElement, width: number, height: number }}
 * 处理失败（如跨域污染触发 SecurityError）时打印 console.warn 并返回白底兜底画布，不抛出。
 */
export function renderLineArt(source, opts) {
  const o = (opts && typeof opts === 'object') ? opts : {}
  let maxEdge = Number(o.maxEdge)
  if (!Number.isFinite(maxEdge) || maxEdge <= 0) maxEdge = 1600
  maxEdge = Math.min(4096, Math.max(16, maxEdge))
  let radius = Number(o.radius)
  if (!Number.isFinite(radius) || radius < 0) radius = 1.4
  radius = Math.min(10, radius)
  let threshold = Number(o.threshold)
  if (!Number.isFinite(threshold)) threshold = 55
  threshold = Math.min(100, Math.max(1, threshold))
  const adaptive = o.adaptive !== false
  const mode = o.mode === 'sketch' ? 'sketch' : 'line'
  const simplify = o.simplify === true

  const size = readSourceSize(source)
  const scale = Math.min(1, maxEdge / Math.max(size.w, size.h))
  const tw = Math.max(1, Math.round(size.w * scale))
  const th = Math.max(1, Math.round(size.h * scale))

  try {
    const { canvas, ctx } = createCanvas2D(tw, th)
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, tw, th)
    ctx.imageSmoothingEnabled = true
    try { ctx.imageSmoothingQuality = 'high' } catch { /* 老内核忽略 */ }
    ctx.drawImage(source, 0, 0, tw, th)
    const imgData = ctx.getImageData(0, 0, tw, th)
    const gray = toGray(imgData.data, tw, th)
    let smooth
    if (simplify) {
      // 简化：两遍 3x3 中值先把树叶/草地这类细碎纹理抹平，再轻微高斯平滑，最后只保留强边缘
      smooth = medianFilter(gray, tw, th, 1)
      smooth = medianFilter(smooth, tw, th, 1)
      smooth = gaussianBlur(smooth, tw, th, Math.max(radius, 1.8))
    } else {
      smooth = gaussianBlur(gray, tw, th, radius)
    }
    const mag = sobel(smooth, tw, th)
    const out = ctx.createImageData(tw, th)
    if (mode === 'sketch') {
      const leveled = autoLevelMagnitude(mag, mag.length)
      writeSketch(leveled, out.data)
    } else {
      const coverage = coverageFromSlider(threshold) * (simplify ? 0.55 : 1)
      const binThreshold = adaptive ? percentileThreshold(mag, mag.length, coverage) : threshold
      out.data.set(denoise(binarize(mag, tw, th, binThreshold), tw, th))
    }
    ctx.putImageData(out, 0, 0)
    return { canvas, width: tw, height: th }
  } catch (err) {
    // 兜底：任何一步失败（跨域污染、解码失败等）都返回合法的白底画布，保证调用方不崩
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[imageproc] renderLineArt 处理失败，返回白底兜底画布：', err)
    }
    const { canvas, ctx } = createCanvas2D(tw, th)
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, tw, th)
    return { canvas, width: tw, height: th }
  }
}
