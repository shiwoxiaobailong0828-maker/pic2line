/**
 * Pic2Line · imageproc 纯函数自测（Node 运行，零依赖）
 * 运行：node js/_selftest/imageproc.test.mjs
 * 全部通过时打印 ALL PASS 并以退出码 0 结束；任一失败打印 FAILED 并以退出码 1 结束。
 *
 * 核心断言（契约要求）：
 *   - 合成 64×64「左半亮度 0、右半亮度 255」的 RGBA 图；
 *   - sobel 在分界列附近显著大于内部；
 *   - binarize 在分界处产生黑线像素。
 */
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { copyFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

// ---------- 加载被测模块 ----------
const selfDir = dirname(fileURLToPath(import.meta.url))
const modulePath = join(selfDir, '..', 'imageproc.js')

async function loadModule() {
  try {
    return await import(pathToFileURL(modulePath).href)
  } catch (err) {
    // 兼容旧 Node：无 package.json 时 .js 可能被按 CommonJS 解析；复制为 .mjs 再导入
    const why = err && err.message ? err.message.split('\n')[0] : String(err)
    console.log(`（直接导入失败：${why}，改用临时 .mjs 副本重试）`)
    const tmp = join(tmpdir(), `pic2line-imageproc-selftest-${process.pid}.mjs`)
    copyFileSync(modulePath, tmp)
    try {
      return await import(pathToFileURL(tmp).href)
    } finally {
      rmSync(tmp, { force: true })
    }
  }
}

const mod = await loadModule()
const { toGray, gaussianBlur, sobel, binarize, denoise, renderLineArt } = mod

// ---------- 极简断言框架 ----------
let passed = 0
const failures = []
function check(name, cond, detail) {
  if (cond) {
    passed++
    console.log(`  ok   ${name}`)
  } else {
    failures.push(detail ? `${name}（${detail}）` : name)
    console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`)
  }
}
function throws(fn, re, name) {
  try {
    fn()
    check(name, false, '未抛出异常')
  } catch (err) {
    const msg = err && err.message ? err.message : String(err)
    check(name, re.test(msg), `异常信息不匹配：${msg}`)
  }
}
const near = (a, b, eps) => Math.abs(a - b) <= eps

// ---------- 合成图：64×64，左半黑(0)、右半白(255) ----------
const W = 64
const H = 64
const HALF = W / 2 // 32：列 0..31 黑，列 32..63 白
const rgba = new Uint8ClampedArray(W * H * 4)
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const j = (y * W + x) * 4
    const v = x < HALF ? 0 : 255
    rgba[j] = v; rgba[j + 1] = v; rgba[j + 2] = v; rgba[j + 3] = 255
  }
}
const px = (x, y) => y * W + x
const isBlackAt = (b, x, y) => {
  const j = px(x, y) * 4
  return b[j] === 0 && b[j + 1] === 0 && b[j + 2] === 0 && b[j + 3] === 255
}
const isWhiteAt = (b, x, y) => {
  const j = px(x, y) * 4
  return b[j] === 255 && b[j + 1] === 255 && b[j + 2] === 255 && b[j + 3] === 255
}
function blackCountRegion(b, x0, x1) {
  let c = 0
  for (let y = 0; y < H; y++) {
    for (let x = x0; x <= x1; x++) {
      if (isBlackAt(b, x, y)) c++
    }
  }
  return c
}
function blackCount(b, w, h) {
  let c = 0
  for (let i = 0; i < w * h; i++) {
    const j = i * 4
    if (b[j] === 0 && b[j + 1] === 0 && b[j + 2] === 0 && b[j + 3] === 255) c++
  }
  return c
}

console.log('Pic2Line imageproc 自测')
console.log('== 导出清单 ==')
for (const name of ['toGray', 'gaussianBlur', 'sobel', 'binarize', 'denoise', 'renderLineArt']) {
  check(`导出 ${name} 为函数`, typeof mod[name] === 'function')
}

console.log('== toGray ==')
const gray = toGray(rgba, W, H)
check('返回 Float32Array，长度 w*h', gray instanceof Float32Array && gray.length === W * H)
check('左半（黑）→ 0', gray[px(0, 0)] === 0 && gray[px(31, 31)] === 0)
check('右半（白）→ 255', gray[px(32, 10)] === 255 && gray[px(63, 63)] === 255)
check('纯红 (255,0,0) → ≈76.245', near(toGray([255, 0, 0, 255], 1, 1)[0], 0.299 * 255, 0.01))
check('全透明 (0,0,0,0) 按白底合成 → 255', toGray([0, 0, 0, 0], 1, 1)[0] === 255)

console.log('== sobel（未模糊的硬边缘） ==')
const mag = sobel(gray, W, H)
check('返回 Float32Array，长度 w*h', mag instanceof Float32Array && mag.length === W * H)
let rangeOK = true
let interiorMax = 0
let boundaryMin = 255
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const v = mag[px(x, y)]
    if (!(v >= 0 && v <= 255)) rangeOK = false
    if (x <= 29 || x >= 34) {
      if (v > interiorMax) interiorMax = v
    }
    if (x === 31 || x === 32) {
      if (v < boundaryMin) boundaryMin = v
    }
  }
}
check('所有值都在 0..255 内（归一化正确）', rangeOK)
check('内部（远离分界）最大值 = 0（平坦区无梯度）', interiorMax === 0, `interiorMax=${interiorMax}`)
check('分界列（31/32）最小值 ≈ 180.31', near(boundaryMin, 180.3122, 0.01), `boundaryMin=${boundaryMin}`)
check('分界列附近 sobel 显著大于内部（差 > 100）', boundaryMin - interiorMax > 100, `${boundaryMin} vs ${interiorMax}`)

console.log('== gaussianBlur ==')
const blurred = gaussianBlur(gray, W, H, 1.4)
check('返回 Float32Array，长度 w*h', blurred instanceof Float32Array && blurred.length === W * H)
check('远端保持原值（左 0 / 右 255）', blurred[px(0, 32)] === 0 && blurred[px(63, 32)] === 255)
let mono = true
for (let x = 0; x < W - 1; x++) {
  if (blurred[px(x, 32)] > blurred[px(x + 1, 32)]) { mono = false; break }
}
check('沿行单调不减（阶跃被平滑）', mono)
let mid = false
for (let x = 0; x < W; x++) {
  const v = blurred[px(x, 32)]
  if (v > 10 && v < 245) { mid = true; break }
}
check('分界附近出现中间灰度', mid)
const noBlur = gaussianBlur(gray, W, H, 0)
let same = true
for (let i = 0; i < W * H; i++) {
  if (noBlur[i] !== gray[i]) { same = false; break }
}
check('radius=0 原样返回', same)
noBlur[0] = 999
check('返回副本，不修改入参', gray[0] === 0)

console.log('== binarize（未模糊，threshold=64） ==')
const sharp = binarize(mag, W, H, 64)
check('返回 Uint8ClampedArray，长度 w*h*4', sharp instanceof Uint8ClampedArray && sharp.length === W * H * 4)
const sharpBlack = blackCountRegion(sharp, 31, 32)
check('分界处产生黑线（列 31/32 全黑 = 128 像素）', sharpBlack === 128, `black=${sharpBlack}`)
check('黑线只出现在分界处', blackCountRegion(sharp, 0, 30) === 0 && blackCountRegion(sharp, 33, 63) === 0)
check('线 = 黑 (0,0,0,255)', sharp[px(31, 5) * 4] === 0 && sharp[px(31, 5) * 4 + 1] === 0 && sharp[px(31, 5) * 4 + 2] === 0 && sharp[px(31, 5) * 4 + 3] === 255)
check('底 = 白 (255,255,255,255)', sharp[px(5, 5) * 4] === 255 && sharp[px(5, 5) * 4 + 1] === 255 && sharp[px(5, 5) * 4 + 2] === 255 && sharp[px(5, 5) * 4 + 3] === 255)

console.log('== 流水线：blur(1.4) → sobel → binarize(64) ==')
const magB = sobel(gaussianBlur(gray, W, H, 1.4), W, H)
const line = binarize(magB, W, H, 64)
const nearBlack = blackCountRegion(line, 28, 35)
check('分界附近（列 28..35）出现黑线像素', nearBlack >= 64, `black=${nearBlack}`)
check('分界远处（列 0..25 / 39..63）无黑线', blackCountRegion(line, 0, 25) === 0 && blackCountRegion(line, 39, 63) === 0)

console.log('== threshold 语义（越小黑线越多） ==')
const m6 = new Float32Array([0, 30, 60, 90, 120, 200])
const c100 = blackCount(binarize(m6, 6, 1, 100), 6, 1)
const c50 = blackCount(binarize(m6, 6, 1, 50), 6, 1)
const c0 = blackCount(binarize(m6, 6, 1, 0), 6, 1)
check('threshold=100 → 2 个黑像素', c100 === 2, `c100=${c100}`)
check('threshold=50 → 4 个黑像素', c50 === 4, `c50=${c50}`)
check('threshold=0 → 全黑', c0 === 6, `c0=${c0}`)
check('阈值越小黑线单调不减', c0 >= c50 && c50 >= c100)

console.log('== denoise ==')
const dn = new Uint8ClampedArray(W * H * 4).fill(255) // 白底
function setPx(b, x, y, r, g, bl) {
  const j = px(x, y) * 4
  b[j] = r; b[j + 1] = g; b[j + 2] = bl; b[j + 3] = 255
}
for (let x = 8; x <= 20; x++) setPx(dn, x, 32, 0, 0, 0) // 一条水平 1px 黑线
setPx(dn, 5, 5, 0, 0, 0) // 孤立黑点
for (let y = 40; y <= 42; y++) {
  for (let x = 40; x <= 42; x++) setPx(dn, x, y, 0, 0, 0) // 3×3 黑块
}
setPx(dn, 41, 41, 255, 255, 255) // 黑块中心的白色小孔
const cleaned = denoise(dn, W, H)
check('返回 Uint8ClampedArray，长度 w*h*4', cleaned instanceof Uint8ClampedArray && cleaned.length === W * H * 4)
check('孤立黑点被移除', isWhiteAt(cleaned, 5, 5))
check('1px 线保留（含端点）', isBlackAt(cleaned, 8, 32) && isBlackAt(cleaned, 14, 32) && isBlackAt(cleaned, 20, 32))
check('白色小孔被填补', isBlackAt(cleaned, 41, 41))
check('3×3 黑块保留', isBlackAt(cleaned, 40, 40) && isBlackAt(cleaned, 42, 42))
check('入参未被修改', isBlackAt(dn, 5, 5))

console.log('== 参数校验 ==')
throws(() => toGray(new Uint8ClampedArray(10), 4, 4), /toGray/, 'toGray 数据过短时抛 TypeError')
throws(() => toGray(rgba, 0, 64), /toGray/, 'toGray w=0 时抛 TypeError')
throws(() => toGray(null, 4, 4), /toGray/, 'toGray data=null 时抛 TypeError')
throws(() => gaussianBlur(new Float32Array(10), 64, 64), /gaussianBlur/, 'gaussianBlur 数据过短时抛 TypeError')
throws(() => sobel(null, 64, 64), /sobel/, 'sobel gray=null 时抛 TypeError')
throws(() => binarize(new Float32Array(10), 64, 64), /binarize/, 'binarize 数据过短时抛 TypeError')
throws(() => denoise(new Uint8ClampedArray(10), 64, 64), /denoise/, 'denoise 数据过短时抛 TypeError')

console.log('== 退化尺寸（1×1） ==')
const g1 = toGray([128, 128, 128, 255], 1, 1)
check('1×1 toGray', g1.length === 1 && near(g1[0], 128, 0.01))
const s1 = sobel(g1, 1, 1)
check('1×1 sobel → 0', s1.length === 1 && s1[0] === 0)
const b1 = gaussianBlur(g1, 1, 1, 1.4)
check('1×1 gaussianBlur 原样', b1.length === 1 && near(b1[0], 128, 0.01))
const bin1 = binarize(s1, 1, 1, 64)
check('1×1 binarize → 白', bin1.length === 4 && bin1[0] === 255)
const dn1 = denoise(bin1, 1, 1)
check('1×1 denoise 不抛错', dn1.length === 4)

console.log('')
if (failures.length === 0) {
  console.log(`共 ${passed} 项断言全部通过`)
  console.log('ALL PASS')
  process.exit(0)
} else {
  console.error(`共 ${failures.length} 项失败：`)
  for (const f of failures) console.error(`  FAIL ${f}`)
  console.error('FAILED')
  process.exit(1)
}
