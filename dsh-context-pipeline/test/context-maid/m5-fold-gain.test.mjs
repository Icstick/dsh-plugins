// test/m5-fold-gain.test.mjs — B20 M5：折叠收益护栏
//
// 真实数据：单会话折到 17 轮、另一个 6.7 分钟折 8 次。递归不是缺陷，**折完不变小**才是。
// 判据：单次收益低只 WARN；连续 N 次才升级 error；测不到就不猜（gain=null 不算失败）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { foldGain, classifyFoldGain } from '../../src/context-maid/guard.mjs'
import { MaidCompactionEngine } from '../../src/context-maid/engine.mjs'

test('foldGain：算得对，缺数返回 null', () => {
  assert.equal(foldGain(100, 50), 0.5)
  assert.equal(foldGain(100, 200), -1)
  assert.equal(foldGain(0, 10), null)
  assert.equal(foldGain(null, 10), null)
  assert.equal(foldGain(100, 'x'), null)
})

test('单次低收益：low=true，但还没到升级线', () => {
  const r = classifyFoldGain({ before: 100000, after: 99000, minRatio: 0.05, consecutive: 0, thrashingRuns: 2 })
  assert.equal(r.low, true)
  assert.equal(r.escalate, false)
  assert.equal(r.consecutive, 1)
})

test('连续两次低收益 → 升级', () => {
  const r = classifyFoldGain({ before: 100000, after: 99000, minRatio: 0.05, consecutive: 1, thrashingRuns: 2 })
  assert.equal(r.escalate, true)
  assert.equal(r.consecutive, 2)
})

test('一次有效折叠会清零连击（别把偶发当成常态）', () => {
  const r = classifyFoldGain({ before: 100000, after: 50000, minRatio: 0.05, consecutive: 3, thrashingRuns: 2 })
  assert.equal(r.low, false)
  assert.equal(r.consecutive, 0)
  assert.equal(r.escalate, false)
})

test('测不到计量 → 不猜、不升级', () => {
  const r = classifyFoldGain({ before: null, after: 10 })
  assert.equal(r.gain, null)
  assert.equal(r.escalate, false)
})

function makeEngine(config = {}, meter) {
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

test('引擎落 op=status(kind=fold-gain)，带前后计量', () => {
  let now = 200000
  const meter = { measure: () => ({ totalTokens: now }) }
  const engine = makeEngine({}, meter)
  engine._auditFoldGain({ session: { id: 's1' } }, 200000)
  assert.equal(engine.rows.length, 1)
  const row = engine.rows[0]
  assert.equal(row.op, 'status')
  const d = JSON.parse(row.detail)
  assert.equal(d.kind, 'fold-gain')
  assert.equal(d.before, 200000)
  assert.equal(d.after, 200000)
  assert.equal(d.gain, 0)
})

test('折叠前测不到计量时干脆不落行（不制造噪声）', () => {
  const meter = { measure: () => ({ totalTokens: 1000 }) }
  const engine = makeEngine({}, meter)
  engine._auditFoldGain({ session: { id: 's1' } }, null)
  assert.equal(engine.rows.length, 0)
})
