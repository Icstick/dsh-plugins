// test/pinner-diag.test.mjs — PIN 收集诊断（2026-11-13：让「为什么一条都没发出去」可读）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { collectPinnedFacts, describePinDiag, scopeIdForCwd } from '../../src/context-maid/pinner.mjs'

const highAuth = (text, authority = 'user_explicit') => ({ authority, text })

test('collectPinnedFacts：acp 只能经属性访问时仍能收到事实（P0-2 回归）', async () => {
  const acp = { queryObservations: async () => ({ items: [highAuth('必须用 pnpm')] }) }
  const ctx = { get: () => undefined, acp }   // get 拿不到，只有属性
  const diag = {}
  const facts = await collectPinnedFacts(ctx, { diag })
  assert.equal(facts.length, 1)
  assert.ok(facts[0].includes('必须用 pnpm'))
  assert.equal(diag.acp.via, 'property')
  assert.equal(diag.acp.items, 1)
  assert.equal(diag.acp.kept, 1)
  assert.equal(diag.total, 1)
})

test('collectPinnedFacts：两路都解析不到时 diag 记下原因（不再是静默 0）', async () => {
  const ctx = { get: () => undefined }
  const diag = {}
  const facts = await collectPinnedFacts(ctx, { cwd: 'D:/ws/x', diag })
  assert.deepEqual(facts, [])
  assert.equal(diag.acp.via, null)
  assert.deepEqual(diag.acp.tried, ['get:absent', 'property:absent'])
  assert.equal(diag.work.via, null)
  const line = describePinDiag(diag)
  assert.match(line, /acp:未解析/)
  assert.match(line, /work:未解析/)
  assert.match(line, /合计=0/)
})

test('collectPinnedFacts：服务在但 0 条，与「服务不在」区分得开', async () => {
  const acp = { queryObservations: async () => ({ items: [] }) }
  const ctx = { get: (n) => (n === 'acp' ? acp : undefined) }
  const diag = {}
  const facts = await collectPinnedFacts(ctx, { diag })
  assert.deepEqual(facts, [])
  assert.equal(diag.acp.via, 'get')
  assert.equal(diag.acp.items, 0)
  assert.match(describePinDiag(diag), /acp\[get\] 命中0 入列0/)
})

test('collectPinnedFacts：queryObservations 抛错写进 diag，不冒出去', async () => {
  const acp = { queryObservations: async () => { throw new Error('ledger locked') } }
  const ctx = { get: (n) => (n === 'acp' ? acp : undefined) }
  const diag = {}
  const facts = await collectPinnedFacts(ctx, { diag })
  assert.deepEqual(facts, [])
  assert.match(diag.acp.error, /ledger locked/)
  assert.match(describePinDiag(diag), /acp:出错\(ledger locked\)/)
})

test('collectPinnedFacts：work goal 走属性访问也能取到', async () => {
  const work = { get: (sid) => (sid === scopeIdForCwd('D:/ws/x') ? { goal: '完成 B20' } : null) }
  const ctx = { get: () => undefined, work }
  const diag = {}
  const facts = await collectPinnedFacts(ctx, { cwd: 'D:/ws/x', diag })
  assert.ok(facts.some((f) => f.includes('完成 B20')))
  assert.equal(diag.work.via, 'property')
  assert.equal(diag.work.hasGoal, true)
})

test('describePinDiag：无 cwd 时标「跳过」，不冒充「无 goal」', () => {
  const line = describePinDiag({ acp: { via: 'get', items: 0, kept: 0 }, work: { via: 'get', note: 'no-cwd' }, extra: 0, total: 0 })
  assert.match(line, /work\[get\] 跳过\(no-cwd\)/)
  assert.ok(!line.includes('无goal'))
})

test('describePinDiag：空诊断不炸', () => {
  assert.equal(describePinDiag(undefined), '无诊断')
  assert.equal(describePinDiag(null), '无诊断')
})
