// test/fold-range.test.mjs —— M4：折叠区间的捕获与降级（回取指针的来源）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import { MaidCompactionEngine } from '../../src/context-maid/engine.mjs'

function makeEngine() {
  const ctx = {
    reflect: { provide: () => async () => {} },
    get: () => undefined,
    on: () => () => {},
    logger: { info() {}, warn() {}, error() {} },
  }
  const engine = new MaidCompactionEngine(ctx, { enabled: true, auto: false })
  engine.maidAudit = { append: () => {} }
  return engine
}

test('M4：compactRegion 调用期间区间在手边，结束后清空（无论成功失败）', async () => {
  const engine = makeEngine()
  const agent = { session: { id: 'sess-m4', surface: { nodes: [] }, seq: 0 } }

  // 官方 compactRegion 在这个残缺 session 上必然失败——正好用来验 finally
  const p = engine.compactRegion(5, 9, agent)
  assert.deepEqual(engine._foldRangeOf(agent), { start: 5, end: 9, sessionId: 'sess-m4' },
    '调用进行中必须能取到区间——summarize 就在这个窗口里跑')

  await assert.rejects(p)
  assert.equal(engine._foldRangeOf(agent), null, '结束后槽位必须清掉，否则下一个会话会拿到旧区间')
})

test('M4：没有 session id 时不落槽位（不猜）', async () => {
  const engine = makeEngine()
  const agent = { session: {} }
  await assert.rejects(engine.compactRegion(1, 2, agent))
  assert.equal(engine._foldRanges?.size ?? 0, 0)
})

test('M4：未折叠时 _foldRangeOf 返回 null（指针不编造）', () => {
  const engine = makeEngine()
  assert.equal(engine._foldRangeOf({ session: { id: 'x' } }), null)
  assert.equal(engine._foldRangeOf(undefined), null)
})

test('M4：compactNow 期间放「只有 sessionId」的降级槽位（官方绕开了 compactRegion）', async (t) => {
  const orig = BasicCompactionEngine.prototype.compactNow
  let seen = null
  BasicCompactionEngine.prototype.compactNow = async function (agent) {
    seen = this._foldRangeOf(agent)
  }
  t.after(() => { BasicCompactionEngine.prototype.compactNow = orig })

  const engine = makeEngine()
  const agent = { session: { id: 'sess-manual' } }
  await engine.compactNow(agent, undefined, undefined)

  assert.deepEqual(seen, { sessionId: 'sess-manual', start: null, end: null, source: 'compactNow' },
    '手动压缩拿不到 seq，只能降级到会话级指针——但绝不能是 null（null 会让指针整行消失）')
  assert.equal(engine._foldRangeOf(agent), null, '结束后必须清空')
})
