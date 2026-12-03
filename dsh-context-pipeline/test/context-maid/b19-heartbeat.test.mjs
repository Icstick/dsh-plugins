// test/b19-heartbeat.test.mjs — B19 R2：阈值内沉默必须可见
//
// 失效面 F2：插件加载了、阈值配错 → 永远不折，且此前完全静默（没有 fold 行，也没有别的痕迹）。
// 心跳把「我还活着、当前计量多少、阈值多少」定期落 op=heartbeat，让沉默与正常分得开。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MaidCompactionEngine } from '../../src/context-maid/engine.mjs'

function makeEngine(config = {}, meter = { measure: () => ({ totalTokens: 123456 }) }) {
  const ctx = {
    reflect: { provide: () => async () => {} },
    get: (k) => (k === 'tokenMeter' ? meter : undefined),
    on: () => () => {},
    logger: { info() {}, warn() {}, error() {} },
  }
  const engine = new MaidCompactionEngine(ctx, { enabled: true, auto: false, ...config })
  engine.rows = []
  engine.maidAudit = { append: (r) => engine.rows.push(r) }
  return engine
}

const agent = { session: { id: 'sess-beat', surface: { nodes: [] } } }

test('心跳落 op=heartbeat，带计量与阈值', () => {
  const engine = makeEngine({ 'trigger.userRatio': 0.59 })
  engine._maybeHeartbeat(agent, 'pressure')
  assert.equal(engine.rows.length, 1)
  const row = engine.rows[0]
  assert.equal(row.op, 'heartbeat')
  assert.equal(row.sessionId, 'sess-beat')
  const d = JSON.parse(row.detail)
  assert.equal(d.totalTokens, 123456)
  assert.equal(d.thresholdRatio, 0.59)
  assert.match(row.summary, /未触发折叠/)
})

test('节流：同一时间窗口内只打一条', () => {
  const engine = makeEngine({ 'heartbeat.everyMs': 3600000 })
  engine._maybeHeartbeat(agent, 'pressure')
  engine._maybeHeartbeat(agent, 'pressure')
  engine._maybeHeartbeat(agent, 'pressure')
  assert.equal(engine.rows.length, 1)
})

test('heartbeat.enabled=false 时一条都不打', () => {
  const engine = makeEngine({ 'heartbeat.enabled': false })
  engine._maybeHeartbeat(agent, 'pressure')
  assert.equal(engine.rows.length, 0)
})

test('计量拿不到也要发心跳（totalTokens 留 null，不编数字）', () => {
  const engine = makeEngine({}, { measure: () => { throw new Error('meter boom') } })
  engine._maybeHeartbeat(agent, 'pressure')
  assert.equal(engine.rows.length, 1)
  const d = JSON.parse(engine.rows[0].detail)
  assert.equal(d.totalTokens, null)
  assert.match(engine.rows[0].summary, /计量 —/)
})

test('没有 session id 时不打（无从归属）', () => {
  const engine = makeEngine()
  engine._maybeHeartbeat({ session: {} }, 'pressure')
  assert.equal(engine.rows.length, 0)
})
