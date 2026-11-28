/**
 * Pic2Line · editor 纯算法自测（Node 运行，零依赖）
 * 运行：node js/_selftest/editor.test.mjs
 * 覆盖新增的 bucketFillPixels：透明区填充、已涂区换色、同色跳过、容差、visited 防环、mask 阻挡、边缘外扩 1px。
 */
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { mkdtempSync, readFileSync, writeFileSync, cpSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

const selfDir = dirname(fileURLToPath(import.meta.url))
const jsDir = join(selfDir, '..')

async function loadEditor() {
  try {
    return await import(pathToFileURL(join(jsDir, 'editor.js')).href)
  } catch (err) {
    // 无 package.json 时 .js 被当 CJS：造一个临时 ESM 目录，改 import 后缀再加载
    const tmp = mkdtempSync(join(tmpdir(), 'pic2line-editor-selftest-'))
    cpSync(join(jsDir, 'history.js'), join(tmp, 'history.mjs'))
    const src = readFileSync(join(jsDir, 'editor.js'), 'utf8')
      .replace(/from ['"]\.\/history\.js['"]/g, "from './history.mjs'")
    writeFileSync(join(tmp, 'editor.mjs'), src)
    try {
      return await import(pathToFileURL(join(tmp, 'editor.mjs')).href)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  }
}

const mod = await loadEditor()
const { bucketFillPixels, dilateMask } = mod

let passed = 0
const failures = []
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  ok   ${name}`) }
  else { failures.push(detail ? `${name}（${detail}）` : name); console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`) }
}

function makeData(w, h) {
  return new Uint8ClampedArray(w * h * 4) // 全透明
}
function setPx(data, w, x, y, r, g, b, a = 255) {
  const p = (y * w + x) * 4
  data[p] = r; data[p + 1] = g; data[p + 2] = b; data[p + 3] = a
}
function getPx(data, w, x, y) {
  const p = (y * w + x) * 4
  return [data[p], data[p + 1], data[p + 2], data[p + 3]]
}

console.log('Pic2Line editor bucket 自测')

console.log('== 构造 & 导出 ==')
check('bucketFillPixels 为函数', typeof bucketFillPixels === 'function')
check('非法入参返回 0', bucketFillPixels(null, 4, 4, new Uint8Array(16), 0, 0, [1, 2, 3]) === 0)

console.log('== 透明区填充（mask 隔断） ==')
{
  const w = 5, h = 3
  const data = makeData(w, h)
  const mask = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) mask[y * w + 2] = 1
  const n = bucketFillPixels(data, w, h, mask, 0, 0, [10, 20, 30])
  check('填充左侧透明区 6 像素', n === 6, 'n=' + n)
  check('左侧变目标色', getPx(data, w, 0, 0).join() === '10,20,30,255')
  check('线右侧未被填', getPx(data, w, 3, 0)[3] === 0)
  check('mask 像素未变', getPx(data, w, 2, 0)[3] === 0)
}

console.log('== 已涂区换色 ==')
{
  const w = 5, h = 3
  const data = makeData(w, h)
  const mask = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) mask[y * w + 2] = 1
  for (let y = 0; y < h; y++) for (let x = 0; x < 2; x++) setPx(data, w, x, y, 255, 0, 0)
  const n = bucketFillPixels(data, w, h, mask, 0, 0, [0, 0, 255])
  check('红区被替换成蓝 6 像素', n === 6, 'n=' + n)
  check('颜色已改为蓝', getPx(data, w, 1, 1).join() === '0,0,255,255')
  check('右侧透明区未受影响', getPx(data, w, 4, 1)[3] === 0)
}

console.log('== 同色跳过 ==')
{
  const w = 3, h = 1
  const data = makeData(w, h)
  const mask = new Uint8Array(w * h)
  setPx(data, w, 0, 0, 12, 34, 56)
  const n = bucketFillPixels(data, w, h, mask, 0, 0, [12, 34, 56])
  check('种子已是目标色 → 返回 0（不产生历史）', n === 0, 'n=' + n)
}

console.log('== 容差匹配 ==')
{
  const w = 3, h = 1
  const data = makeData(w, h)
  const mask = new Uint8Array(w * h)
  setPx(data, w, 0, 0, 255, 0, 0)
  setPx(data, w, 1, 0, 250, 5, 4) // 与种子差 5，±28 内
  setPx(data, w, 2, 0, 0, 255, 0) // 绿色，超出容差
  const n = bucketFillPixels(data, w, h, mask, 0, 0, [0, 0, 255], 28)
  check('容差内的近似色一起换色 2 像素', n === 2, 'n=' + n)
  check('近似色已换蓝', getPx(data, w, 1, 0).join() === '0,0,255,255')
  check('超容差的绿色未被改', getPx(data, w, 2, 0).join() === '0,255,0,255')
}

console.log('== visited 防环（目标色仍在容差内） ==')
{
  const w = 4, h = 1
  const data = makeData(w, h)
  const mask = new Uint8Array(w * h)
  for (let x = 0; x < w; x++) setPx(data, w, x, 0, 200, 100, 100)
  const n = bucketFillPixels(data, w, h, mask, 0, 0, [205, 102, 102], 28)
  check('同容差内改色有界（4 像素，不无限循环）', n === 4, 'n=' + n)
}

console.log('== 边缘外扩 1px ==')
{
  const w = 5, h = 1
  const data = makeData(w, h)
  const mask = new Uint8Array(w * h)
  setPx(data, w, 0, 0, 255, 0, 0)
  setPx(data, w, 1, 0, 255, 0, 0)
  // 2..4 透明
  const n = bucketFillPixels(data, w, h, mask, 0, 0, [0, 0, 255])
  check('红区 2px + 外扩 1px = 3 像素', n === 3, 'n=' + n)
  check('外扩边为蓝不透明', getPx(data, w, 2, 0).join() === '0,0,255,255')
  check('再往外仍透明', getPx(data, w, 3, 0)[3] === 0)
}
{
  const w = 4, h = 1
  const data = makeData(w, h)
  const mask = new Uint8Array(w * h)
  mask[1] = 1 // 第 1 列是线
  setPx(data, w, 0, 0, 255, 0, 0)
  const n = bucketFillPixels(data, w, h, mask, 0, 0, [0, 0, 255])
  check('外扩不越过 mask 线', n === 1, 'n=' + n)
  check('线右侧透明保持原样', getPx(data, w, 2, 0)[3] === 0)
}

console.log('== 扫描线大片填充 ==')
{
  const w = 300, h = 200
  const data = makeData(w, h)
  const mask = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) mask[y * w + 150] = 1 // 中间一竖线分隔
  const n = bucketFillPixels(data, w, h, mask, 10, 10, [7, 8, 9])
  check('扫描线整片填左半（150×200=30000）', n === 30000, 'n=' + n)
  check('竖线右侧保持透明', getPx(data, w, 200, 100)[3] === 0)
  check('竖线本身未被填', getPx(data, w, 150, 100)[3] === 0)
  check('左半内部已上色', getPx(data, w, 149, 199).join() === '7,8,9,255')
}

console.log('== 防漏色 dilateMask 1px 膨胀 ==')
{
  check('dilateMask 为函数', typeof dilateMask === 'function')
  const w = 5, h = 5
  const mask = new Uint8Array(w * h)
  mask[2 * w + 2] = 1 // 正中一个障碍点
  const out = dilateMask(mask, w, h)
  const on = Array.from(out).filter((v) => v === 1).length
  check('单点膨胀成十字 5 像素', on === 5, 'on=' + on)
  check('原中心仍为障碍', out[2 * w + 2] === 1)
  check('上下左右都被填为障碍', out[1 * w + 2] === 1 && out[3 * w + 2] === 1 && out[2 * w + 1] === 1 && out[2 * w + 3] === 1)
  check('对角线不受影响', out[1 * w + 1] === 0)
  check('入参未被修改', mask[1 * w + 2] === 0)
  const edge = new Uint8Array(w * h)
  edge[0] = 1 // 左上角
  const out2 = dilateMask(edge, w, h)
  check('边界点膨胀不越界且计数为 3', Array.from(out2).filter((v) => v === 1).length === 3)
  check('非法尺寸返回空数组', dilateMask(mask, 0, 0).length === 0)
}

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
