// test/b19-bundle-patch.test.mjs — B19 R4：bundle 自带 disable
//
// 这段守护的是「装上就该接管」这条承诺：bundle patch 里必须自带对官方两个实现的 disable，
// 否则新机装完还是半接管（官方先注册 → maid 旁路），而 README 里那句「装完即可」就成了假话。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const text = readFileSync(path.join(HERE, '../..', 'cordis.patch.yml'), 'utf8')

function disablesOf(id) {
  // 极简扫描：找 `- id: <id>` 之后紧邻的几行里有没有 disabled: true
  const lines = text.split('\n')
  const i = lines.findIndex((l) => l.trim() === '- id: ' + id)
  if (i < 0) return false
  return lines.slice(i + 1, i + 4).some((l) => l.trim() === 'disabled: true')
}

test('bundle patch 自带 disable：compaction-basic / tool-result-pruner', () => {
  assert.equal(disablesOf('compaction-basic'), true, '缺 compaction-basic 的 disable，装完仍然旁路')
  assert.equal(disablesOf('tool-result-pruner'), true, '缺 tool-result-pruner 的 disable')
})

test('context-maid 行带齐 inject（env 教训 + 0.2.3 的 sessionProjections）', () => {
  const lines = text.split('\n')
  const i = lines.findIndex((l) => l.trim() === '- id: context-maid')
  assert.ok(i >= 0, '找不到 context-maid 行')
  const line = lines.slice(i, i + 30).find((l) => /^\s*inject:/.test(l)) || ''
  for (const name of ['llm', 'tokenMeter', 'sessions', 'sessionProjections']) {
    assert.ok(line.includes(name), 'inject 行缺 ' + name + '：' + line.trim())
  }
})
