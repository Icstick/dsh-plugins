import test from 'node:test'
import assert from 'node:assert/strict'
import { classify, statusLine } from '../src/probe.mjs'

test('maid 接管 → ok/info', () => {
  const r = classify({ compactionName: 'MaidCompactionEngine', prunerName: 'MaidSlimmer' })
  assert.equal(r.state, 'ok')
  assert.equal(r.level, 'info')
})

test('官方占位 → bypass/error', () => {
  const r = classify({ compactionName: 'BasicCompactionEngine', prunerName: 'MaidSlimmer' })
  assert.equal(r.state, 'bypass')
  assert.equal(r.level, 'error')
  assert.match(r.detail, /BasicCompactionEngine/)
})

test('没有服务 → absent/error', () => {
  const r = classify({ compactionName: null, prunerName: null })
  assert.equal(r.state, 'absent')
  assert.equal(r.level, 'error')
})

test('官方占位 + maid 审计库未刷新 → stale/error', () => {
  const r = classify({ compactionName: 'BasicCompactionEngine', prunerName: 'MaidSlimmer', maidDbTouched: false })
  assert.equal(r.state, 'stale')
  assert.equal(r.level, 'error')
})

test('maid 压缩但瘦身器不是 maid → 仍 ok 但 warn', () => {
  const r = classify({ compactionName: 'MaidCompactionEngine', prunerName: 'ToolResultPruner' })
  assert.equal(r.state, 'ok')
  assert.equal(r.level, 'warn')
})

test('statusLine 带版本不吞字段', () => {
  const line = statusLine({ state: 'bypass', level: 'error', detail: 'x', versions: { maid: '0.3.0' } })
  assert.match(line, /state=bypass/)
  assert.match(line, /maid=0.3.0/)
})