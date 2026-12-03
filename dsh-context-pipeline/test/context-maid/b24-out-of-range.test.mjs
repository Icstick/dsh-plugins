// test/b24-out-of-range.test.mjs — MAID-B24：先判区间，再判命中
//
// 真实折叠 #538（2026-11-13）暴露的误判：pin 报 partial（命中 1/5），missed 是
// AGENTS.md / ADR 路径 / 环境变量——这三个锚点在 7829 字符的折叠原文里出现 0 次。
// 它们本来就不在被折的那一段（保留区或常驻注入层），旧口径把它们算成「模型丢了」。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildConstraintManifest, verifyFoldConstraints } from '../../src/context-maid/fold-verify.mjs'

const fact = 'AGENTS.md 必须保留；约束键 DSH_DAEMON_EXE 不能改名'
const mk = () => buildConstraintManifest([fact], { injected: 1 }, { maxAnchors: 5 })

test('区间门：锚点不在折叠原文里 → outOfRange，不计入命中率', () => {
  const m = mk()
  const summary = '摘要只提了 AGENTS.md，别的一概没写。'
  const v = verifyFoldConstraints(m, summary, { sourceText: '这段折叠原文只有 AGENTS.md 一件事' })
  assert.ok(v.outOfRangeCount >= 1, '至少 DSH_DAEMON_EXE 应被判定为不在区间内')
  assert.ok(v.outOfRange.includes('DSH_DAEMON_EXE'))
  assert.ok(!v.missed.includes('DSH_DAEMON_EXE'), '区间外的东西不许进 missed')
  assert.equal(v.checked, v.hits + v.missed.length)
  assert.equal(v.status, 'ok', '区间内的锚点全中 → ok，而不是被区间外的拉成 partial')
})

test('区间门：全部锚点都在区间外 → unverifiable（没得验，不是丢了）', () => {
  const m = mk()
  const v = verifyFoldConstraints(m, '摘要正文', { sourceText: '这段折叠原文里一个锚点都没有' })
  assert.equal(v.status, 'unverifiable')
  assert.equal(v.reason, 'out-of-range')
  assert.equal(v.checked, 0)
  assert.deepEqual(v.missed, [])
})

test('区间内的锚点仍然照常判丢失（区间门不放水）', () => {
  const m = mk()
  const src = '折叠原文里 AGENTS.md 与 DSH_DAEMON_EXE 都出现过'
  const v = verifyFoldConstraints(m, '摘要里只剩 AGENTS.md', { sourceText: src })
  assert.ok(v.checked >= 2)
  assert.ok(v.missed.includes('DSH_DAEMON_EXE'), '在区间内却没进摘要 → 该 miss')
  assert.equal(v.status, 'partial')
})

test('不给 sourceText 时行为与改前一致（向后兼容）', () => {
  const m = mk()
  const v = verifyFoldConstraints(m, '摘要里只剩 AGENTS.md')
  assert.equal(v.outOfRangeCount, 0)
  assert.equal(v.status, 'partial')
})
