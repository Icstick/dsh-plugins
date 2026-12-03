import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')

test('部署组壳：只 insert 两条，id 为 weaver / knowledge-recall', () => {
  const ids = [...patch.matchAll(/^\s*-\s+id:\s*['"]?([^'"\s]+)['"]?\s*$/gm)].map((m) => m[1])
  assert.deepEqual(ids, ['weaver', 'knowledge-recall'])
})

test('合体后：name 指向本包子路径（代码已搬进来）', () => {
  const body = patch
  assert.match(body, /name:\s*'dsh-knowledge\/weaver'/, "weaver 的 name 应为 dsh-knowledge/weaver")
  assert.match(body, /name:\s*'dsh-knowledge\/recall'/, "knowledge-recall 的 name 应为 dsh-knowledge/recall")
})

test('部署组壳：不得出现 disabled —— 迁移 disabled 状态是落地时的人工动作', () => {
  assert.equal(/disabled\s*:/.test(patch), false)
})

test('包根不得被当作 entry（防止有人用 . 挂载）', async () => {
  const m = await import('../index.mjs')
  assert.equal(typeof m.apply, 'function')
  assert.throws(() => m.apply(), /部署组壳/)
})
