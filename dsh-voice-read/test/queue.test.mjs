import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SpeechQueue } from '../src/queue.mjs'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

test('按顺序逐句播放', async () => {
  const seen = []
  const q = new SpeechQueue({ speak: async (t) => { seen.push(t); await sleep(1) } })
  q.push('甲')
  q.push('乙')
  await sleep(30)
  assert.deepEqual(seen, ['甲', '乙'])
  assert.equal(q.stats().spoken, 2)
})

test('bump 之后排队中的句子被丢弃', async () => {
  const seen = []
  const q = new SpeechQueue({ speak: async (t) => { seen.push(t); await sleep(10) } })
  q.push('甲')
  q.push('乙')
  q.bump()
  q.push('丙')
  await sleep(60)
  assert.ok(seen.includes('甲'))
  assert.ok(seen.includes('丙'))
  assert.ok(!seen.includes('乙'))
  assert.ok(q.stats().dropped >= 1)
})

test('连续失败达到上限后放弃剩余句子', async () => {
  let calls = 0
  const q = new SpeechQueue({ speak: async () => { calls += 1; throw new Error('boom') }, maxFailures: 2 })
  q.push('1'); q.push('2'); q.push('3'); q.push('4')
  await sleep(50)
  assert.equal(calls, 2)
  assert.equal(q.stats().queued, 0)
})

test('单次失败后继续下一句', async () => {
  const seen = []
  let first = true
  const q = new SpeechQueue({ speak: async (t) => { if (first) { first = false; throw new Error('once') } seen.push(t) } })
  q.push('甲'); q.push('乙')
  await sleep(30)
  assert.deepEqual(seen, ['乙'])
})
