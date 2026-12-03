// test/b20-m4-audit-detail.test.mjs —— 审计 detail 截断必须保持 JSON 可读
//
// 事故（2026-11-14 第一次真实折叠后验收）：probe 的 detail 含 misses 数组，超过 500 字符
// 被硬切成半截 JSON → summarizeProbeHistory 的 JSON.parse 抛错 → 静默 continue
// → /context-maid status 的「探针通过率」恒显示「（无）」，而数据其实写进去了。
//
// 判据：detail 可以截，但截断后必须仍是合法 JSON；正常大小的结构化 detail 原样保存。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clipDetail, DETAIL_MAX } from '../../src/context-maid/audit.mjs'
import { summarizeProbeHistory } from '../../src/context-maid/probe.mjs'

test('短 detail 原样保存（不加工）', () => {
  const s = JSON.stringify({ kind: 'probe', total: 3, passRate: 0.33 })
  assert.equal(clipDetail(s), s)
})

test('detail 上限放得下一次完整的 probe 记账', () => {
  const detail = JSON.stringify({
    kind: 'probe', total: 24, hit: 6, miss: 18, passRate: 0.25,
    byKind: { path: { hit: 6, total: 6 }, command: { hit: 0, total: 6 } },
    misses: Array.from({ length: 8 }, (_, i) => ({ kind: 'command', answer: 'docker exec maim-bot-core find / -name "*.py" | grep maiweave（找插件目录） #' + i })),
  })
  assert.ok(detail.length > 500, '这正是旧上限会切坏的长度: ' + detail.length)
  assert.ok(detail.length <= DETAIL_MAX, '新上限应当容得下: ' + detail.length)
  assert.equal(clipDetail(detail), detail)
})

test('超长 detail 截成合法 JSON（不留半截）', () => {
  const big = JSON.stringify({ kind: 'index', files: 1, blob: 'x'.repeat(DETAIL_MAX + 100) })
  const out = clipDetail(big)
  const parsed = JSON.parse(out) // 不抛 = 合格
  assert.equal(parsed.truncated, true)
  assert.equal(parsed.kind, 'index', 'kind 要活下来，下游靠它分流')
  assert.equal(parsed.bytes, big.length)
  assert.ok(out.length < big.length)
})

test('超长且本来不是 JSON：仍产出合法 JSON', () => {
  const out = clipDetail('y'.repeat(DETAIL_MAX + 10))
  assert.doesNotThrow(() => JSON.parse(out))
  assert.equal(JSON.parse(out).truncated, true)
})

test('真实形状的 probe 行能进 summarizeProbeHistory', () => {
  const detail = clipDetail(JSON.stringify({
    kind: 'probe', total: 24, hit: 6, miss: 18, passRate: 0.25,
    byKind: { path: { hit: 6, total: 6 }, command: { hit: 0, total: 6 } },
    misses: Array.from({ length: 8 }, (_, i) => ({ kind: 'command', answer: 'cmd-' + i })),
  }))
  const r = summarizeProbeHistory([{ op: 'status', detail }])
  assert.equal(r.runs, 1)
  assert.equal(r.avg, 0.25)
  assert.equal(r.byKind.command.total, 6)
})

test('null/undefined detail 不炸', () => {
  assert.equal(clipDetail(null), '')
  assert.equal(clipDetail(undefined), '')
})
