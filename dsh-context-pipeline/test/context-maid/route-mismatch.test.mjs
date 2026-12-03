// test/route-mismatch.test.mjs — R2：摘要路由只读比对（不改路由）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeRouteMismatch } from '../../src/context-maid/engine.mjs'

test('两个目标一致 → 不算不一致', () => {
  const r = describeRouteMismatch({ provider: 'p', model: 'm' }, { provider: 'p', model: 'm' })
  assert.deepEqual(r, { mismatch: false, maid: 'p/m', answered: 'p/m' })
})

test('两个目标不同 → 报不一致，带上两边', () => {
  const r = describeRouteMismatch({ provider: 'p', model: 'small' }, { provider: 'p', model: 'big' })
  assert.equal(r.mismatch, true)
  assert.equal(r.maid, 'p/small')
  assert.equal(r.answered, 'p/big')
})

test('任一侧缺失 → null（不编造不一致）', () => {
  assert.equal(describeRouteMismatch(null, { provider: 'p', model: 'm' }), null)
  assert.equal(describeRouteMismatch({ provider: 'p', model: 'm' }, null), null)
  assert.equal(describeRouteMismatch({ provider: '', model: 'm' }, { provider: 'p', model: 'm' }), null)
  assert.equal(describeRouteMismatch(undefined, undefined), null)
})
