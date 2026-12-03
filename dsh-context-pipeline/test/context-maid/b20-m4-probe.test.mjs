// test/b20-m4-probe.test.mjs —— B20 M4 层③：探针门禁（确定性版）
//
// 判据：折叠前能从区间生成「唯一答案」问题，折叠后拿摘要正文作答能给出 passRate；
// 抽不到就不编、作答失败不抛；引擎在折叠路径上真的落一条 kind=probe 的审计。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildProbes, answerProbes, describeProbe, summarizeProbeHistory, PROBE_KINDS } from '../../src/context-maid/probe.mjs'
import { MaidCompactionEngine } from '../../src/context-maid/engine.mjs'

const MSGS = [
  { role: 'user', content: '帮我看一下 D:/DSH_workspace/my-plugins/dsh-context-maid/src/engine.mjs 里的折叠逻辑，它老是静默失败。' },
  { role: 'assistant', content: '好的，我先跑 pnpm test --reporter=dot 看一下，再读 src/fold-verify.mjs。' },
  { role: 'tool', content: 'ev_57b8779ee79592b7 / session-a2f87673-9f28 / https://example.com/a' },
  { role: 'user', content: '顺便把 #534 那条 issue 也核一下。' },
]

test('从区间消息里抽出五类探针，且去重', () => {
  const probes = buildProbes(MSGS, { maxPerKind: 6, maxTotal: 24 })
  const kinds = new Set(probes.map((p) => p.kind))
  for (const k of ['path', 'command', 'id', 'url', 'userline']) assert.ok(kinds.has(k), '缺 ' + k)
  assert.equal(new Set(probes.map((p) => p.answer.toLowerCase())).size, probes.length, '答案不许重复')
  assert.ok(probes.every((p) => p.question && p.answer && p.id))
  assert.deepEqual(PROBE_KINDS, ['path', 'command', 'id', 'url', 'userline'])
})

test('作答：命中的记 hit，没命中的进 misses', () => {
  const probes = buildProbes(MSGS, { maxPerKind: 6, maxTotal: 24 })
  const full = answerProbes(probes, MSGS.map((m) => m.content).join('\n'))
  assert.equal(full.passRate, 1, '原文喂回去必然全中')

  const partial = answerProbes(probes, '只提到 D:/DSH_workspace/my-plugins/dsh-context-maid/src/engine.mjs 这一条')
  assert.ok(partial.hit >= 1 && partial.hit < probes.length)
  assert.ok(partial.misses.length >= 1)
  assert.equal(partial.total, probes.length)
  assert.equal(partial.hit + partial.miss, partial.total)
})

test('空输入不抛：没有可验事实就返回空，不编问题', () => {
  assert.deepEqual(buildProbes([]), [])
  assert.deepEqual(buildProbes(null), [])
  const r = answerProbes([], 'anything')
  assert.equal(r.total, 0)
  assert.equal(r.passRate, null)
  assert.equal(r.hit, 0)
})

test('passRate 按类型分开算（路径命中不等于用户原话命中）', () => {
  const probes = buildProbes(MSGS, { maxPerKind: 6, maxTotal: 24 })
  const text = 'D:/DSH_workspace/my-plugins/dsh-context-maid/src/engine.mjs'
  const r = answerProbes(probes, text)
  assert.ok(r.byKind.path.hit >= 1)
  assert.equal(r.byKind.userline.hit, 0, '只给路径不该让用户原话算命中')
})

test('describeProbe 给审计一行，空探针不装成 0%', () => {
  const probes = buildProbes(MSGS, { maxPerKind: 6, maxTotal: 24 })
  const r = answerProbes(probes, MSGS.map((m) => m.content).join('\n'))
  assert.match(describeProbe(r), /^probe \d+\/\d+（\d+%）/)
  assert.equal(describeProbe(null), 'probe=unavailable')
  assert.equal(describeProbe({ total: 0, hit: 0, passRate: null, byKind: {} }), 'probe=empty')
})

function makeEngine(config = {}) {
  const ctx = {
    reflect: { provide: () => async () => {} },
    get: () => undefined,
    on: () => () => {},
    logger: { info() {}, warn() {}, error() {} },
  }
  const engine = new MaidCompactionEngine(ctx, { enabled: true, auto: false, ...config })
  engine.rows = []
  engine.maidAudit = { append: (r) => engine.rows.push(r) }
  return engine
}

test('引擎接线：折叠路径落一条 kind=probe 审计，带 passRate 与分类', () => {
  const engine = makeEngine()
  const summary = { summary: [{ type: 'text', text: '摘要提到 D:/DSH_workspace/my-plugins/dsh-context-maid/src/engine.mjs' }] }
  const r = engine._runProbes(summary, MSGS, { session: { id: 'sess-p' } })
  assert.ok(r && r.total > 0)
  const row = engine.rows.find((x) => JSON.parse(x.detail || '{}').kind === 'probe')
  assert.ok(row, '必须留痕')
  const d = JSON.parse(row.detail)
  assert.ok(d.passRate > 0 && d.passRate <= 1)
  assert.ok(d.byKind && typeof d.byKind === 'object')
})

test('引擎接线：probe.enabled=false 时不留痕', () => {
  const engine = makeEngine({ 'probe.enabled': false })
  engine._runProbes({ summary: [{ type: 'text', text: 'x' }] }, MSGS, { session: { id: 's' } })
  assert.equal(engine.rows.length, 0)
})

test('引擎接线：抽不出探针时如实说「抽不出」，不编 0%', () => {
  const engine = makeEngine()
  engine._runProbes({ summary: [{ type: 'text', text: '抽象摘要' }] }, [], { session: { id: 's' } })
  const d = JSON.parse(engine.rows[0].detail)
  assert.equal(d.total, 0)
  assert.equal(d.passRate, null)
})

test('summarizeProbeHistory：三项一起报，只报平均会抹平骤降', () => {
  const rows = [
    { op: 'status', detail: JSON.stringify({ kind: 'probe', passRate: 0.9, byKind: { path: { hit: 5, total: 5 }, command: { hit: 4, total: 5 } } }) },
    { op: 'status', detail: JSON.stringify({ kind: 'probe', passRate: 0.4, byKind: { path: { hit: 2, total: 5 } } }) },
    { op: 'status', detail: JSON.stringify({ kind: 'probe', passRate: 1, byKind: { path: { hit: 3, total: 3 } } }) },
    { op: 'status', detail: JSON.stringify({ kind: 'checkpoint', lint: { ok: true } }) },
    { op: 'status', detail: JSON.stringify({ kind: 'probe', total: 0, passRate: null }) },
    { op: 'fold', detail: '{}' },
    { op: 'status', detail: '坏 JSON' },
  ]
  const p = summarizeProbeHistory(rows)
  assert.equal(p.runs, 3, 'passRate 为 null 的那次不算进通过率')
  assert.equal(Math.round(p.avg * 100) / 100, 0.77)
  assert.equal(p.best, 1)
  assert.equal(p.worst, 0.4)
  assert.equal(p.last, 1)
  assert.deepEqual(p.byKind.path, { hit: 10, total: 13 })
  assert.deepEqual(p.byKind.command, { hit: 4, total: 5 })
})

test('summarizeProbeHistory：没有探针行时全 null，不编 0%', () => {
  const p = summarizeProbeHistory([])
  assert.deepEqual(p, { runs: 0, avg: null, best: null, worst: null, last: null, byKind: {} })
  assert.deepEqual(summarizeProbeHistory(null).runs, 0)
})
test('userline：系统注入不算「用户原话」（三台真实折叠全灭的根因）', () => {
  const injected = [
    '[acp:observation | id=obs_1 | domain=user_fact] 用户 昵称：蜜柚',
    'The following workspace instructions are relevant to your work',
    'Approval prompts are disabled in this session',
    'If the user names a skill, call the skill tool first',
    'This is an automatically generated checkpoint condensing an earlier span',
    ['- ' + String.fromCharCode(96) + 'some-skill' + String.fromCharCode(96) + ': do something useful here'].join(''),
  ]
  const msgs = injected.map((t) => ({ role: 'user', content: t }))
  msgs.push({ role: 'user', content: '诶，登录404了，门户页也没有条目' })
  const probes = buildProbes(msgs)
  const ul = probes.filter((p) => p.kind === 'userline')
  assert.equal(ul.length, 1, '只该剩下真原话: ' + JSON.stringify(ul.map((p) => p.answer)))
  assert.match(ul[0].answer, /登录404/)
})

test('userline：同一条消息里混着注入尾巴时，只取她打的那段', () => {
  const mixed = '帮我看看这个报错到底怎么回事<system-reminder>' + 'x'.repeat(80) + '</system-reminder>'
  const probes = buildProbes([{ role: 'user', content: mixed }])
  const ul = probes.filter((p) => p.kind === 'userline')
  assert.equal(ul.length, 1)
  assert.match(ul[0].answer, /报错到底怎么回事/)
  assert.doesNotMatch(ul[0].answer, /system-reminder/)
})
