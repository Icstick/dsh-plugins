// test/b19-fleet-verdict.test.mjs — B19 R5：巡检判定
//
// 判定要能回答「这台该不该动手」，所以每条分支都得有明确语义：
// 引擎不对 = FAILED（真的坏了）；24h 没有 op = WARN（可能只是没会话）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { verdict, ageHours } from '../../scripts/context-maid/fleet-verdict.mjs'

const now = Date.UTC(2026, 10, 13, 12, 0, 0)
const base = (over = {}) => ({
  probe: {
    ok: true,
    status: { compaction: 'MaidCompactionEngine', pruner: 'MaidSlimmer' },
    audit: { lastTs: now - 3600_000, lastOp: 'fold', folds: 3 },
    ...over,
  },
})

test('哨兵报对 + 1 小时内有 op → OK', () => {
  // 注入 now：原来用固定 now 造数据、判定里却读 Date.now()，跨天就红（2026-11-14 实测）。
  assert.equal(verdict(base(), now), 'OK')
})

test('compaction 不是 maid → FAILED（真的没接管）', () => {
  const r = base({ status: { compaction: 'BasicCompactionEngine', pruner: 'MaidSlimmer' } })
  assert.match(verdict(r), /^FAILED：compaction=BasicCompactionEngine/)
})

test('pruner 不对 → FAILED', () => {
  const r = base({ status: { compaction: 'MaidCompactionEngine', pruner: 'undefined' } })
  assert.match(verdict(r), /^FAILED：pruner=/)
})

test('24 小时没有 op → WARN 而不是 FAILED（可能只是没会话）', () => {
  const r = base({ audit: { lastTs: now - 30 * 3600_000, lastOp: 'fold', folds: 1 } })
  assert.match(verdict(r, now), /^WARN/)
})

test('读不到 status → 失败（不是 OK）', () => {
  assert.match(verdict({ probe: { ok: false, status: null, audit: null } }), /^失败/)
})

test('ageHours 不猜：无效时间戳返回 null', () => {
  assert.equal(ageHours(null), null)
  assert.equal(ageHours('not-a-date'), null)
  assert.equal(Math.round(ageHours(now - 7200_000, now)), 2)
})
