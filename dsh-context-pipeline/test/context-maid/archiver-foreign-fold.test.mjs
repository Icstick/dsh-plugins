// test/archiver-foreign-fold.test.mjs —— MAID-B23（2026-11-13，真实折叠 #535）
//
// 守护的 issue：「这次折叠不是 maid 做的」在系统里是**静默的**。
//
// 现场（2026-11-13 16:41:53）：fold 行有 range、有归档、有 foldDepth，看起来一切正常；
// 但摘要里没有机械索引，审计里没有 op=pin / op=index。原因是 preset 的 compaction 组
// 用 isolate 开了私有 realm 并挂官方 compaction-basic —— agent 外层解析到 maid，
// /compact 那条命令（inject: ["compaction"]）解析到 realm 里的官方引擎。
// 两个引擎各干一半，两边都觉得自己正常。
//
// 本文件测两件事：hadMaidEngineRows 的判据（含「读不到就不报警」），
// 以及信号真的会落到一条 op=status 上。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerArchiver, hadMaidEngineRows, FOREIGN_FOLD_WINDOW_MS } from '../../src/context-maid/archiver.mjs'

const NOW = 1_800_000_000_000

test('MAID-B23：没有 recent 读侧 → 当作正常（不为误报制造噪音）', () => {
  assert.equal(hadMaidEngineRows({ append() {} }, 'sess1', NOW), true)
  assert.equal(hadMaidEngineRows(undefined, 'sess1', NOW), true)
  assert.equal(hadMaidEngineRows({ recent: () => { throw new Error('db closed') } }, 'sess1', NOW), true)
  assert.equal(hadMaidEngineRows({ recent: () => null }, 'sess1', NOW), true)
})

test('MAID-B23：窗口内本会话的 pin / index 行 = 自己做的', () => {
  for (const op of ['pin', 'index']) {
    const audit = { recent: () => [{ op, sessionId: 'sess1', ts: NOW - 5000 }] }
    assert.equal(hadMaidEngineRows(audit, 'sess1', NOW), true, op + ' 行应算自己人')
  }
})

test('MAID-B23：没有 pin/index 行 = 异己折叠', () => {
  const audit = { recent: () => [{ op: 'fold', sessionId: 'sess1', ts: NOW - 100 }] }
  assert.equal(hadMaidEngineRows(audit, 'sess1', NOW), false)
  assert.equal(hadMaidEngineRows({ recent: () => [] }, 'sess1', NOW), false)
})

test('MAID-B23：别的会话的 pin 行不算；窗口外的也不算', () => {
  const otherSession = { recent: () => [{ op: 'pin', sessionId: 'sess2', ts: NOW - 1000 }] }
  assert.equal(hadMaidEngineRows(otherSession, 'sess1', NOW), false, '别的会话的 pin 不是我的')

  const tooOld = { recent: () => [{ op: 'pin', sessionId: 'sess1', ts: NOW - FOREIGN_FOLD_WINDOW_MS - 1 }] }
  assert.equal(hadMaidEngineRows(tooOld, 'sess1', NOW), false, '窗口外的旧行不能冒充这一次')
})

function makeCtx() {
  const listeners = {}
  return {
    listeners,
    ctx: {
      get: () => undefined,          // ACP 离线也不影响这条检测
      on: (evt, cb) => { (listeners[evt] ??= []).push(cb); return () => {} },
      logger: { info() {}, warn() {}, error() {} },
    },
  }
}

function fire(listeners) {
  listeners['session/event'][0]({ id: 'sess1' }, {
    type: 'compaction/summary',
    seq: 42,
    data: {
      compactionId: 'cid_1',
      shadowedRange: { start: 8, end: 2709 },
      shadowedTokenCount: 336984,
      summary: JSON.stringify([{ type: 'text', text: '摘要正文' }]),
    },
  })
}

test('MAID-B23：异己折叠 → fold 行之后补一条 op=status（kind=foreign-fold）', () => {
  const rows = []
  const { ctx, listeners } = makeCtx()
  registerArchiver(ctx, {
    enabled: true,
    audit: { append: (r) => rows.push(r), recent: () => [] },   // 没有任何 pin/index 行
  })
  fire(listeners)

  assert.equal(rows.length, 2, 'fold + status')
  assert.equal(rows[0].op, 'fold')
  assert.equal(rows[1].op, 'status')
  const detail = JSON.parse(rows[1].detail)
  assert.equal(detail.kind, 'foreign-fold')
  assert.equal(detail.compactionId, 'cid_1', '带上 compactionId，能与会话日志里的那次折叠对上')
  assert.match(rows[1].summary, /不是 maid 引擎执行的/)
})

test('MAID-B23：自己做的折叠 → 只有 fold 行，不额外写 status（不制造噪音）', () => {
  const rows = []
  const { ctx, listeners } = makeCtx()
  registerArchiver(ctx, {
    enabled: true,
    audit: { append: (r) => rows.push(r), recent: () => [{ op: 'pin', sessionId: 'sess1', ts: Date.now() - 3000 }] },
  })
  fire(listeners)

  assert.equal(rows.length, 1, '正常路径不多写行')
  assert.equal(rows[0].op, 'fold')
})
