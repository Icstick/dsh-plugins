// test/b19-contract.test.mjs — B19 R3：契约指纹与降级
//
// 这条守的是「官方包换了形状，我们要在装配期就知道」。
// 2026-09/10 两次静默失效都是 loader 吞掉 import 异常、全程零告警；
// 这里的要求反过来：契约不过 → 该层不接管，但**降级必须可见**。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ENGINE_CONTRACT,
  PRUNER_CONTRACT,
  checkContract,
  checkMaidContract,
  planRegistration,
} from '../../src/context-maid/contract.mjs'

const fullEngine = { compactIfNeeded() {}, compactRegion() {}, compactNow() {}, summarize() {} }
const fullPruner = { pruneSession() {} }

test('形状齐全 → ok', () => {
  assert.deepEqual(checkContract(fullEngine, ENGINE_CONTRACT), { ok: true, checked: 4, missing: [] })
  assert.equal(checkMaidContract({ engine: fullEngine, pruner: fullPruner }).ok, true)
})

test('缺一个方法 → 精确报出缺哪个（不笼统报失败）', () => {
  const broken = { ...fullEngine }
  delete broken.compactNow
  const r = checkContract(broken, ENGINE_CONTRACT)
  assert.equal(r.ok, false)
  assert.deepEqual(r.missing, ['compactNow'])
})

test('类（而不是实例）也能查——查的是 prototype', () => {
  class Good { compactIfNeeded() {} compactRegion() {} compactNow() {} summarize() {} }
  assert.equal(checkContract(Good, ENGINE_CONTRACT).ok, true)
  class Bad { compactIfNeeded() {} }
  assert.deepEqual(checkContract(Bad, ENGINE_CONTRACT).missing, ['compactRegion', 'compactNow', 'summarize'])
})

test('传空/undefined → 全缺（不静默当成 ok）', () => {
  assert.equal(checkContract(undefined, ENGINE_CONTRACT).ok, false)
  assert.equal(checkContract(undefined, ENGINE_CONTRACT).missing.length, ENGINE_CONTRACT.length)
})

test('瘦身层单独判定：pruner 缺 pruneSession 不影响 compaction', () => {
  const c = checkMaidContract({ engine: fullEngine, pruner: {} })
  assert.equal(c.ok, false)
  const plan = planRegistration(c)
  assert.equal(plan.engineBlocked, false, 'compaction 该照常接管')
  assert.equal(plan.prunerBlocked, true)
  assert.match(plan.summary, /^pruner 缺 pruneSession$/)
})

test('全好时 plan 不拦任何一层', () => {
  const plan = planRegistration(checkMaidContract({ engine: fullEngine, pruner: fullPruner }))
  assert.equal(plan.engineBlocked, false)
  assert.equal(plan.prunerBlocked, false)
  assert.deepEqual(plan.degraded, [])
  assert.equal(plan.summary, 'ok')
})

test('契约清单只钉我们真正依赖的四个方法（钉多了等于长期半瘫）', () => {
  assert.deepEqual(ENGINE_CONTRACT, ['compactIfNeeded', 'compactRegion', 'compactNow', 'summarize'])
  assert.deepEqual(PRUNER_CONTRACT, ['pruneSession'])
})
