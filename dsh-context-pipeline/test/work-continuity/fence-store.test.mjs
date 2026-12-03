import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openWorkStore } from '../../src/work-continuity/store.mjs'

// store 层的围栏接线（2026-11-04）：围栏能不能从「只告警」转成「拒写」，
// 取决于正常路径（追加 / 退役 / 改写 / 清空）在 block 模式下是不是全绿。
// 这几条跑不过，就等于永远不能开 WC_FENCE=block。

function fresh() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'wc-fence-'))
  const store = openWorkStore({ dir })
  return {
    store,
    close() { try { store.close() } catch {} try { rmSync(dir, { recursive: true, force: true }) } catch {} },
  }
}

function withMode(mode, fn) {
  const prev = process.env.WC_FENCE
  if (mode === null) delete process.env.WC_FENCE
  else process.env.WC_FENCE = mode
  try { return fn() } finally {
    if (prev === undefined) delete process.env.WC_FENCE
    else process.env.WC_FENCE = prev
  }
}

const src = (k = 'plugin:test') => ({ id: k + '@' + Date.now(), kind: 'plugin' })

function seed(store, decisions) {
  store.save({ scopeId: 'ws:t', goal: 'g', status: 'active', decisions, source: src('seed') })
}

test('block 模式：带来源的正常追加通过', () => {
  const { store, close } = fresh()
  try {
    withMode('block', () => {
      seed(store, ['甲：第一条决策内容'])
      store.save({ scopeId: 'ws:t', decisions: ['甲：第一条决策内容', '乙：第二条决策内容'], source: src() })
      assert.equal(store.get({ scopeId: 'ws:t' }).decisions.length, 2)
    })
  } finally { close() }
})

test('block 模式：未登记的删除被拒（WC_FENCE_BLOCKED）', () => {
  const { store, close } = fresh()
  try {
    withMode('block', () => {
      seed(store, ['甲：第一条决策内容', '乙：第二条决策内容'])
      assert.throws(
        () => store.save({ scopeId: 'ws:t', decisions: ['甲：第一条决策内容'], source: src() }),
        /WC_FENCE_BLOCKED/,
      )
      assert.equal(store.get({ scopeId: 'ws:t' }).decisions.length, 2, '被拒的写不能落库')
    })
  } finally { close() }
})

test('block 模式：登记退役后删除放行（retire 的路径）', () => {
  const { store, close } = fresh()
  try {
    withMode('block', () => {
      seed(store, ['甲：第一条决策内容', '乙：第二条决策内容'])
      store.save({
        scopeId: 'ws:t',
        decisions: ['甲：第一条决策内容'],
        fenceRetired: [{ section: 'decisions', text: '乙：第二条决策内容', reason: '过期' }],
        source: src('retire'),
      })
      assert.equal(store.get({ scopeId: 'ws:t' }).decisions.length, 1)
    })
  } finally { close() }
})

test('block 模式：登记改写后放行（edit 的路径）', () => {
  const { store, close } = fresh()
  try {
    withMode('block', () => {
      const before = '部署口径：A 机只跑 desktop 一份'
      seed(store, [before])
      const after = '部署口径：A 机只跑 desktop 两份（B 也跑）'
      store.save({
        scopeId: 'ws:t',
        decisions: [after],
        fenceRewrites: [{ section: 'decisions', before, after, reason: 'edit' }],
        source: src('edit'),
      })
      assert.equal(store.get({ scopeId: 'ws:t' }).decisions[0], after)
    })
  } finally { close() }
})

test('block 模式：未登记的改写被拒', () => {
  const { store, close } = fresh()
  try {
    withMode('block', () => {
      seed(store, ['部署口径：A 机只跑 desktop 一份'])
      assert.throws(
        () => store.save({ scopeId: 'ws:t', decisions: ['部署口径：A 机只跑 desktop 两份（B 也跑）'], source: src() }),
        /WC_FENCE_BLOCKED/,
      )
    })
  } finally { close() }
})

test('block 模式：清空（clear 的路径）全量登记后放行', () => {
  const { store, close } = fresh()
  try {
    withMode('block', () => {
      seed(store, ['甲：第一条决策内容', '乙：第二条决策内容'])
      store.save({
        scopeId: 'ws:t', goal: '', status: 'planned', focus: null,
        decisions: [], checkpoints: [], unresolved: [], nextSteps: [], nextMeta: [],
        artifacts: [], completedSteps: [], handoff: null,
        fenceRetired: [
          { section: 'decisions', text: '甲：第一条决策内容', reason: 'clear' },
          { section: 'decisions', text: '乙：第二条决策内容', reason: 'clear' },
        ],
        source: src('clear'),
      })
      assert.equal(store.get({ scopeId: 'ws:t' }).decisions.length, 0)
    })
  } finally { close() }
})

test('默认模式（未设 WC_FENCE）：违规只留痕，不阻塞', () => {
  const { store, close } = fresh()
  try {
    withMode(null, () => {
      seed(store, ['甲：第一条决策内容'])
      store.save({ scopeId: 'ws:t', decisions: [], source: src() })
      assert.equal(store.get({ scopeId: 'ws:t' }).decisions.length, 0, '默认不阻塞')
    })
  } finally { close() }
})

test('fence 审计的 detail 一定是可解析 JSON（v1 截断的回归）', () => {
  const { store, close } = fresh()
  try {
    withMode(null, () => {
      seed(store, ['甲：第一条决策内容', '乙：第二条决策内容'])
      store.save({ scopeId: 'ws:t', decisions: [], source: src() })
      const rows = store.db.prepare("SELECT detail FROM work_audit WHERE op='fence'").all()
      assert.ok(rows.length > 0, '应该记了 fence 审计')
      for (const r of rows) {
        const parsed = JSON.parse(r.detail)
        assert.ok(parsed && typeof parsed.c === 'object', 'detail 应含 code 计数: ' + r.detail)
      }
    })
  } finally { close() }
})
