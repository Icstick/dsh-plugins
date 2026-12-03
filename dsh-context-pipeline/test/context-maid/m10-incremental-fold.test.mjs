// test/m10-incremental-fold.test.mjs — M10：增量折叠的区间选择
//
// 守护的是「压哪一段」这个判断本身（纯函数层）：
//  - 有 checkpoint 才从 checkpoint 之后起压（第一次交给官方）；
//  - 尾部保留窗口与官方算法一致；
//  - tool-pairing 不切对（收边；收不动就这轮不压）；
//  - 计量与 surface 对不上一律不猜。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CHECKPOINT_SOURCE_KIND,
  eventPairingDelta,
  findLastCheckpointIndex,
  isCompactionCheckpointEvent,
  pairingBalanceThrough,
  selectIncrementalRange,
  selectTailWindow,
} from '../../src/context-maid/fold.mjs'

const userText = (text = 'hi') => ({
  type: 'user/message',
  data: { message: { role: 'user', content: [{ type: 'text', text }] } },
})
// 落盘形状：data 扁平，source 直接在 data.source（2026-10-26 对真实会话核实）
const checkpoint = (text = 'summary') => ({
  type: 'user/message',
  data: {
    role: 'user',
    source: { kind: CHECKPOINT_SOURCE_KIND, compactionId: 'c1' },
    content: [{ type: 'text', text }],
  },
})
const call = () => ({
  type: 'assistant/message',
  data: { message: { role: 'assistant', content: [{ type: 'tool-call', name: 'read' }] } },
})
const result = () => ({
  type: 'tool/result',
  data: { message: { role: 'tool', source: { callId: 'x' }, content: [{ type: 'text', text: 'ok' }] } },
})

function makeSession(events, tokensPerNode = 1000) {
  const nodes = events.map((_, index) => index + 1)
  return {
    surface: { nodes },
    eventAt: (seq) => events[seq - 1],
    measurement: { totalTokens: events.length * tokensPerNode, nodes: nodes.map((seq) => ({ seq, tokens: tokensPerNode })) },
  }
}

test('isCompactionCheckpointEvent：只认 compact-checkpoint source', () => {
  assert.equal(isCompactionCheckpointEvent(checkpoint()), true)
  assert.equal(isCompactionCheckpointEvent(userText()), false)
  assert.equal(isCompactionCheckpointEvent({ type: 'compaction/summary', data: {} }), false)
})

test('findLastCheckpointIndex：取最后一个 checkpoint 的位置', () => {
  const s = makeSession([userText(), checkpoint('a'), userText(), checkpoint('b'), userText()])
  assert.equal(findLastCheckpointIndex(s), 3)
  const none = makeSession([userText(), userText()])
  assert.equal(findLastCheckpointIndex(none), -1)
})

test('eventPairingDelta：tool-call +1 / tool/result -1 / 其余 0', () => {
  assert.equal(eventPairingDelta(call()), 1)
  assert.equal(eventPairingDelta(result()), -1)
  assert.equal(eventPairingDelta(userText()), 0)
  assert.equal(eventPairingDelta(undefined), 0)
})

test('selectTailWindow：从尾部累加到 retainTokens', () => {
  const priced = [100, 100, 100, 100, 100].map((tokens, i) => ({ seq: i + 1, tokens }))
  assert.equal(selectTailWindow(priced, 250), 2) // 尾部三个够 300，从 idx2 起
  assert.equal(selectTailWindow(priced, 10), 4) // 一个就够
  assert.equal(selectTailWindow(priced, 10_000), 0) // 全不够 → 从头
})

test('没有 checkpoint → null（第一次压缩交给官方）', () => {
  const s = makeSession([userText(), call(), result(), userText()])
  assert.equal(selectIncrementalRange(s, s.measurement, 1000), null)
})

test('有 checkpoint：区间从 checkpoint 之后开始，不包含已折叠内容', () => {
  const s = makeSession([userText(), checkpoint(), userText(), call(), result(), userText()])
  const range = selectIncrementalRange(s, s.measurement, 1000) // 保留区 1 个 → end=4
  assert.ok(range, '应选出区间')
  assert.equal(range.startIdx, 2, '起点在 checkpoint 之后')
  assert.equal(range.endIdx, 4, '保留区从 idx5 起，增量止于 idx4（call+result 成对）')
})

test('tool-pairing：整段区间会切开一对时向后收边', () => {
  // idx: 0 user, 1 checkpoint, 2 user, 3 call, 4 result, 5 call（未配对）
  const s = makeSession([userText(), checkpoint(), userText(), call(), result(), call()])
  const range = selectIncrementalRange(s, s.measurement, 1000) // keepFrom=5 → end=4
  assert.ok(range)
  assert.equal(range.endIdx, 4, '收到 result 为止，不把 idx5 的 call 切进来')
  assert.equal(range.startIdx, 2)
})

test('配对不齐（start 之前就不平衡）→ null', () => {
  // idx0 call 悬空，idx1 checkpoint → start 之前 balance 不为 0
  const s = makeSession([call(), checkpoint(), userText(), call(), result()])
  assert.equal(selectIncrementalRange(s, s.measurement, 1000), null)
})

test('增量区为空（checkpoint 就在尾部）→ null', () => {
  const s = makeSession([userText(), call(), result(), checkpoint()])
  assert.equal(selectIncrementalRange(s, s.measurement, 1000), null)
})

test('计量与 surface 对不上 → null（不猜）', () => {
  const s = makeSession([userText(), checkpoint(), userText(), call(), result()])
  const bad = { totalTokens: 5000, nodes: s.measurement.nodes.slice(0, 3) }
  assert.equal(selectIncrementalRange(s, bad, 1000), null)
})

test('pairingBalanceThrough：累计到指定位置的平衡', () => {
  const s = makeSession([call(), result(), call()])
  assert.equal(pairingBalanceThrough(s, 0), 1)
  assert.equal(pairingBalanceThrough(s, 1), 0)
  assert.equal(pairingBalanceThrough(s, 2), 1)
})
