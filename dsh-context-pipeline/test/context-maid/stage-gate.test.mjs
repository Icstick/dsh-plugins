// test/stage-gate.test.mjs — I3：阶段门（工具刚失败时 pressure 先别压）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findRecentToolFailure } from '../../src/context-maid/engine.mjs'

function ev(type, data) { return { type, data } }

test('最近有失败的 tool/result → 返回 seq 与工具名', () => {
  const events = {
    10: ev('assistant/message', {}),
    11: ev('tool/result', { isError: true, message: { source: { toolName: 'bash' } } }),
    12: ev('assistant/message', {}),
  }
  const nodes = [10, 11, 12]
  const hit = findRecentToolFailure(nodes, (s) => events[s], 6)
  assert.deepEqual(hit, { seq: 11, tool: 'bash' })
})

test('失败在 lookback 之外 → 不算', () => {
  const events = { 1: ev('tool/result', { isError: true, message: { source: { toolName: 'bash' } } }) }
  const nodes = [1, 2, 3, 4, 5, 6, 7, 8]
  assert.equal(findRecentToolFailure(nodes, (s) => events[s], 3), null)
})

test('只有成功的结果 → null', () => {
  const events = { 5: ev('tool/result', { isError: false }) }
  assert.equal(findRecentToolFailure([5], (s) => events[s], 6), null)
})

test('eventAt 抛错不崩，空输入返回 null', () => {
  assert.equal(findRecentToolFailure([1, 2], () => { throw new Error('boom') }, 6), null)
  assert.equal(findRecentToolFailure(undefined, () => undefined, 6), null)
  assert.equal(findRecentToolFailure([], () => undefined, 6), null)
})
