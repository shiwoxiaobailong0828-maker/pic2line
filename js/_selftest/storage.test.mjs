/**
 * Pic2Line · storage 契约自测（Node 运行，零依赖）
 * 运行：node js/_selftest/storage.test.mjs
 * Node 环境无 IndexedDB：验证导出齐全 + 所有方法按契约优雅降级（不抛异常）。
 */
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

const selfDir = dirname(fileURLToPath(import.meta.url))
const jsDir = join(selfDir, '..')

async function loadStorage() {
  try {
    return await import(pathToFileURL(join(jsDir, 'storage.js')).href)
  } catch (err) {
    const tmp = mkdtempSync(join(tmpdir(), 'pic2line-storage-selftest-'))
    writeFileSync(join(tmp, 'storage.mjs'), readFileSync(join(jsDir, 'storage.js'), 'utf8'))
    try {
      return await import(pathToFileURL(join(tmp, 'storage.mjs')).href)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  }
}

const s = await loadStorage()
let passed = 0
const failures = []
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  ok   ${name}`) }
  else { failures.push(detail ? `${name}（${detail}）` : name); console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`) }
}

console.log('Pic2Line storage 契约自测')
check('initStorage 是函数', typeof s.initStorage === 'function')
check('saveDraft 是函数', typeof s.saveDraft === 'function')
check('updateDraft 是函数', typeof s.updateDraft === 'function')
check('pruneDrafts 是函数', typeof s.pruneDrafts === 'function')
check('listDrafts 是函数', typeof s.listDrafts === 'function')
check('getDraft 是函数', typeof s.getDraft === 'function')
check('deleteDraft 是函数', typeof s.deleteDraft === 'function')
check('clearDrafts 是函数', typeof s.clearDrafts === 'function')

const initOk = await s.initStorage()
check('无 IndexedDB 时 initStorage 返回 false', initOk === false, 'got=' + initOk)
check('无 IndexedDB 时 listDrafts 返回空数组', Array.isArray(await s.listDrafts()) && (await s.listDrafts()).length === 0)
check('无 IndexedDB 时 saveDraft 返回 null', (await s.saveDraft({ name: 'x' })) === null)
check('无 IndexedDB 时 updateDraft 返回 null', (await s.updateDraft(1, { name: 'x' })) === null)
await s.pruneDrafts(12)
check('无 IndexedDB 时 pruneDrafts 不抛错', true)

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
