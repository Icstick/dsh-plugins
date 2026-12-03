// test/b20-m4-semantic-reconcile.test.mjs —— B20 M4 层②：语义对账（换口径 judge）
//
// 判据：逐条三态判定（kept/rewritten/lost），judge 输出解析不了就整轮作废（不当作通过），
// 统计口径只把「真正判了的」放分母；引擎在没配 judge 时如实落 skipped，不装作跑过。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  fieldsOf, buildPrompt, parseJudge, normalizeVerdicts, reconcile, describeReconcile,
  summarizeReconcileHistory, VERDICTS,
} from '../../src/context-maid/semantic-reconcile.mjs'
import { MaidCompactionEngine } from '../../src/context-maid/engine.mjs'

const CP = {
  decisions: [
    { what: '先做探针再做阈值', why: '', source: '摘要#Errors and Fixes' },
    { what: '默认关窗口瘦身', why: '', source: '摘要#Errors and Fixes' },
  ],
  constraints: [{ text: '不许在折叠路径抛错', authority: 'unknown' }],
}

test('fieldsOf：抽决策与约束，按 maxItems 截断，跳过空条目', () => {
  const items = fieldsOf(CP)
  assert.equal(items.length, 3)
  assert.deepEqual(items.map((x) => x.kind), ['decision', 'decision', 'constraint'])
  assert.equal(items[0].id, 'd1')
  assert.equal(items[2].id, 'c1')
  assert.equal(fieldsOf(CP, { maxItems: 2 }).length, 2)
  assert.deepEqual(fieldsOf({ decisions: [{ what: '  ' }], constraints: [] }), [])
  assert.deepEqual(fieldsOf(null), [])
})

test('buildPrompt：带条目编号与摘要，条目可追溯', () => {
  const p = buildPrompt(fieldsOf(CP), '摘要正文')
  assert.match(p, /\[d1\] \(decision\) 先做探针再做阈值/)
  assert.match(p, /\[c1\] \(constraint\) 不许在折叠路径抛错/)
  assert.match(p, /## 摘要\n摘要正文/)
  assert.match(p, /kept = 意思完整保留/)
})

test('parseJudge：容忍前后寒暄，取第一个平衡的 JSON', () => {
  const ok = parseJudge('好的，结果如下：\n{"items":[{"id":"d1","verdict":"kept"}],"summary":"ok"}\n以上。')
  assert.equal(ok.items[0].id, 'd1')
  assert.equal(parseJudge('没有 JSON'), null)
  assert.equal(parseJudge('{"items":['), null)
  // 字符串里带花括号不能提前截断
  const tricky = parseJudge('{"items":[{"id":"d1","verdict":"kept","note":"含 { 和 } 的说明"}],"summary":"x"}')
  assert.equal(tricky.items[0].note, '含 { 和 } 的说明')
})

test('normalizeVerdicts：三态 + 漏判记 missing + 未知值记 invalid，分母只算判了的', () => {
  const items = fieldsOf(CP, { maxItems: 4 })
  const r = normalizeVerdicts(items, {
    items: [
      { id: 'd1', verdict: 'kept', note: '意思在' },
      { id: 'd2', verdict: 'rewritten' },
      { id: 'c1', verdict: 'maybe' },
    ],
  })
  assert.equal(r.checked, 3)
  assert.equal(r.judged, 2, 'invalid 不进分母')
  assert.equal(r.kept, 1)
  assert.equal(r.rewritten, 1)
  assert.equal(r.lost, 0)
  assert.equal(r.invalid, 1)
  assert.equal(r.score, 0.5)
})

test('normalizeVerdicts：judge 一条都没判 → score 为 null（不是 0，也不是 1）', () => {
  const r = normalizeVerdicts(fieldsOf(CP), { items: [] })
  assert.equal(r.judged, 0)
  assert.equal(r.score, null)
  assert.equal(r.missing, 3)
})

test('reconcile：正常 judge → 统计正确；坏输出/抛错 → null（不当作通过）', async () => {
  const good = async () => '{"items":[{"id":"d1","verdict":"lost","note":"摘要里没有了"},{"id":"d2","verdict":"kept"},{"id":"c1","verdict":"rewritten"}]}'
  const r = await reconcile({ cp: CP, summaryText: '摘要', judge: good })
  assert.equal(r.lost, 1)
  assert.equal(r.kept, 1)
  assert.equal(r.rewritten, 1)
  assert.equal(r.score, 1 / 3)

  assert.equal(await reconcile({ cp: CP, summaryText: 'x', judge: async () => '不是 JSON' }), null)
  assert.equal(await reconcile({ cp: CP, summaryText: 'x', judge: async () => { throw new Error('boom') } }), null)
  assert.equal(await reconcile({ cp: CP, summaryText: 'x', judge: null }), null)
  assert.equal(await reconcile({ cp: { decisions: [] }, summaryText: 'x', judge: good }), null, '没条目就不跑')
})

test('VERDICTS 与 describeReconcile', () => {
  assert.deepEqual(VERDICTS, ['kept', 'rewritten', 'lost'])
  assert.equal(describeReconcile(null), 'reconcile=skipped')
  const r = { checked: 3, judged: 3, kept: 2, rewritten: 0, lost: 1, missing: 0, invalid: 0, score: 2 / 3 }
  assert.match(describeReconcile(r), /^reconcile kept=2 rewritten=0 lost=1（67%）$/)
})

function makeEngine(config = {}) {
  const ctx = {
    reflect: { provide: () => async () => {} },
    get: () => undefined,
    on: () => () => {},
    logger: { info() {}, warn() {}, error() {} },
    llm: { stream: async function* () { yield { type: 'text', text: '{}' } } },
  }
  const engine = new MaidCompactionEngine(ctx, { enabled: true, auto: false, ...config })
  engine.rows = []
  engine.maidAudit = { append: (r) => engine.rows.push(r) }
  return engine
}

test('引擎接线：默认关 → 一次都不调', async () => {
  const engine = makeEngine()
  engine._lastCheckpoint = { sid: 's1', cp: CP, file: 'x' }
  const r = await engine._reconcileIfEnabled({ session: { id: 's1' } }, { summary: [{ type: 'text', text: '摘要' }] })
  assert.equal(r, null)
  assert.equal(engine.rows.length, 0)
})

test('引擎接线：开了但没配 judge → 落 skipped 审计，不装作跑过', async () => {
  const engine = makeEngine({ 'reconcile.enabled': true })
  engine._lastCheckpoint = { sid: 's1', cp: CP, file: 'x' }
  const r = await engine._reconcileIfEnabled({ session: { id: 's1' } }, { summary: [{ type: 'text', text: '摘要' }] })
  assert.equal(r, null)
  const d = JSON.parse(engine.rows[0].detail)
  assert.equal(d.kind, 'reconcile')
  assert.equal(d.skipped, 'no-judge')
})

test('引擎接线：配了 judge 且工件在手 → 落 kind=reconcile 审计', async () => {
  const engine = makeEngine({
    'reconcile.enabled': true, 'reconcile.provider': 'p', 'reconcile.model': 'm',
  })
  engine._lastCheckpoint = { sid: 's1', cp: CP, file: 'x' }
  // 直接替换 judge 工厂：本测试要验的是 _reconcileIfEnabled 的接线与落账，
  // 不是 BlockAssembler 的 chunk 形状（那是 maid-summarizer 的事）
  engine._makeJudge = () => async () => '{"items":[]}'
  const r = await engine._reconcileIfEnabled({ session: { id: 's1' } }, { summary: [{ type: 'text', text: '摘要' }] })
  assert.ok(r, 'judge 返回空 items 时整轮仍成立（全 missing）')
  assert.equal(r.judged, 0)
  const d = JSON.parse(engine.rows[0].detail)
  assert.equal(d.kind, 'reconcile')
  assert.equal(d.missing, 3)
})

test('summarizeReconcileHistory：skipped 单独计数，平均只看跑成的', () => {
  const rows = [
    { op: 'status', detail: JSON.stringify({ kind: 'reconcile', skipped: 'no-judge' }) },
    { op: 'status', detail: JSON.stringify({ kind: 'reconcile', checked: 3, judged: 3, kept: 2, rewritten: 0, lost: 1, score: 0.67 }) },
    { op: 'status', detail: JSON.stringify({ kind: 'reconcile', checked: 3, judged: 3, kept: 3, rewritten: 0, lost: 0, score: 1 }) },
    { op: 'status', detail: JSON.stringify({ kind: 'probe', total: 1 }) },
    { op: 'status', detail: '坏 JSON' },
  ]
  const r = summarizeReconcileHistory(rows)
  assert.equal(r.runs, 2)
  assert.equal(r.skipped, 1)
  assert.equal(r.kept, 5)
  assert.equal(r.lost, 1)
  assert.equal(Math.round(r.avgScore * 100) / 100, 0.84)
  assert.deepEqual(summarizeReconcileHistory([]), {
    runs: 0, skipped: 0, kept: 0, rewritten: 0, lost: 0, judged: 0, avgScore: null,
  })
})
