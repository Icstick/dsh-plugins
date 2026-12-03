// test/b20-m4-checkpoint-lint.test.mjs —— B20 M4 层①：检查点工件的机器 lint
//
// 验收（计划书 M4）：对账者假阴性率可测——注入 N 例已知坏工件，抓出率 ≥90%。
// 这里注入 21 例（每类错误一例，含组合外的边界），要求 **21/21 全抓**；
// 另用 5 例合法工件证明不误杀（unknown authority、空数组、未记录标注都是合法的）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildCheckpoint, renderLintSection } from '../../src/context-maid/checkpoint.mjs'
import { lintCheckpoint, summarizeLint, summarizeLintHistory, ARTIFACT_KINDS, AUTHORITIES } from '../../src/context-maid/checkpoint-lint.mjs'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { MaidCompactionEngine } from '../../src/context-maid/engine.mjs'


/** 一份结构完整的合法工件（M3 的 buildCheckpoint 产出后再补上 M4 才会有的字段） */
function valid(over = {}) {
  const cp = buildCheckpoint({
    sessionId: 'session-test',
    fold: 2,
    region: { start: 100, end: 400 },
    shadowedTokens: 1234,
    index: { files: 3, commands: 1, ids: 0, urls: 0, chars: 88 },
    constraints: ['不许动线上配置'],
    archiveId: 'archive-1',
  })
  cp.decisions = [{ what: '先做 lint 再做语义对账', why: '确定判据优先', source: 'seq 210' }]
  cp.dropped = [{ what: '中间 300 条工具结果', why: 'budget', recover: 'session-test seq 100..400' }]
  cp.intent = '把对账拆三层'
  cp.next = '接语义对账'
  return { ...cp, ...over }
}

const codes = (r) => r.errors.map((e) => e.code)
const hit = (r, code) => codes(r).includes(code)

test('合法工件零误报（5 种合法形态）', () => {
  const cases = [
    valid(),
    valid({ decisions: [], dropped: [], open: [] }),
    valid({ constraints: [{ text: 'X', authority: 'user_explicit' }] }),
    valid({ constraints: [{ text: 'X', authority: 'unknown' }] }),
    valid({ intent: '未记录', next: '未记录' }), // 诚实标注：warning，不是错
  ]
  for (const cp of cases) {
    const r = lintCheckpoint(cp)
    assert.equal(r.ok, true, '误报: ' + JSON.stringify(codes(r)))
    assert.equal(r.errors.length, 0)
  }
})

test('21 例已知坏工件全部抓出（假阴性率 0）', () => {
  const bad = [
    ['CP_NOT_OBJECT', null],
    ['CP_MISSING_FIELD', (() => { const c = valid(); delete c.artifacts; return c })()],
    ['CP_VERSION', valid({ checkpoint: 'v2' })],
    ['CP_SESSION_EMPTY', valid({ session: '  ' })],
    ['CP_FOLD_INVALID', valid({ fold: 'first' })],
    ['CP_FIELD_EMPTY', valid({ intent: '' })],
    ['CP_TYPE', valid({ decisions: 'nope' })],
    ['DEC_NO_WHAT', valid({ decisions: [{ what: '', source: 'seq 1' }] })],
    ['DEC_NO_SOURCE', valid({ decisions: [{ what: '做了什么', source: '' }] })],
    ['DEC_NOT_OBJECT', valid({ decisions: ['字符串决策'] })],
    ['DROP_NO_RECOVER', valid({ dropped: [{ what: '丢了一段', why: 'budget' }] })],
    ['DROP_NO_WHAT', valid({ dropped: [{ what: '', why: 'budget', recover: 'seq 1' }] })],
    ['DROP_BAD_WHY', valid({ dropped: [{ what: 'x', why: 'because', recover: 'seq 1' }] })],
    ['ART_BAD_KIND', valid({ artifacts: [{ kind: 'ftp', ref: 'x' }] })],
    ['ART_NO_REF', valid({ artifacts: [{ kind: 'file', ref: '' }] })],
    ['CON_NO_TEXT', valid({ constraints: [{ text: '', authority: 'user_explicit' }] })],
    ['CON_BAD_AUTHORITY', valid({ constraints: [{ text: 'x', authority: 'because-i-said' }] })],
    ['OPEN_NO_QUESTION', valid({ open: [{ question: '' }] })],
    ['FIELD_TOO_LONG', valid({ intent: 'x'.repeat(5000) })],
    ['CTRL_CHARS', valid({ decisions: [{ what: '坏\u0001字符', source: 'seq 1' }] })],
    ['CP_TOO_BIG', valid({ decisions: Array.from({ length: 40 }, (_, i) => ({ what: 'x'.repeat(300), source: 'seq ' + i })) })],
  ]
  const missed = []
  for (const [code, cp] of bad) {
    let r
    try { r = lintCheckpoint(cp) } catch (e) { missed.push([code, 'threw: ' + e.message]); continue }
    if (!hit(r, code)) missed.push([code, codes(r).join(',')])
  }
  assert.deepEqual(missed, [], '漏报: ' + JSON.stringify(missed))
  assert.equal(missed.length, 0)
  // 抓出率 = 21/21；假阴性率 0%
  assert.equal((bad.length - missed.length) / bad.length, 1)
})

test('严格模式：未记录升级成错', () => {
  const r = lintCheckpoint(valid({ intent: '未记录' }), { requireRecorded: true })
  assert.equal(r.ok, false)
  assert.ok(hit(r, 'CP_INTENT_UNRECORDED'))
})

test('未记录在默认模式只是 warning（M3 阶段预期）', () => {
  const r = lintCheckpoint(valid({ intent: '未记录', next: '未记录' }))
  assert.equal(r.ok, true)
  assert.deepEqual(r.warnings.map((w) => w.code).sort(), ['CP_INTENT_UNRECORDED', 'CP_NEXT_UNRECORDED'])
})

test('枚举常量与计划书一致', () => {
  assert.deepEqual(ARTIFACT_KINDS, ['file', 'session-seq', 'ledger', 'weaver', 'url', 'commit'])
  assert.deepEqual(AUTHORITIES, ['user_explicit', 'user_correction', 'system_policy', 'unknown'])
})

test('summarizeLint 给出可落审计的一行', () => {
  const ok = lintCheckpoint(valid())
  assert.match(summarizeLint(ok), /^lint=ok checked=\d+ errors=0 warnings=0$/)
  const bad = lintCheckpoint(valid({ decisions: [{ what: 'x' }] }))
  assert.match(summarizeLint(bad), /^lint=fail .*errors=1 /)
  assert.equal(summarizeLint(null), 'lint=unavailable')
})

test('工件尾段如实写出 lint 结果（通过/未通过 + 前几个错误）', () => {
  const ok = renderLintSection(lintCheckpoint(valid()))
  assert.match(ok, /## 工件自检（机器 lint）/)
  assert.match(ok, /结果: 通过/)
  assert.equal(renderLintSection(null), '')

  const bad = renderLintSection(lintCheckpoint(valid({ dropped: [{ what: 'x', why: 'budget' }] })))
  assert.match(bad, /结果: 未通过/)
  assert.match(bad, /\[DROP_NO_RECOVER\]/)
})

test('checked 计数覆盖逐项规则（decisions/dropped/artifacts/constraints/open）', () => {
  const r = lintCheckpoint(valid({
    decisions: [{ what: 'a', source: 'seq 1' }, { what: 'b', source: 'seq 2' }],
    dropped: [{ what: 'c', why: 'budget', recover: 'seq 3' }],
    artifacts: [{ kind: 'file', ref: 'src/a.mjs' }],
    constraints: [{ text: 'd', authority: 'unknown' }],
    open: [{ question: 'e' }],
  }))
  assert.equal(r.checked, 6)
})

test('summarizeLintHistory：只数带 lint 的工件行，未过的单列不平均掉', () => {
  const rows = [
    { op: 'status', detail: JSON.stringify({ kind: 'checkpoint', fold: 1, lint: { ok: true } }) },
    { op: 'status', detail: JSON.stringify({ kind: 'checkpoint', fold: 2, lint: { ok: false } }) },
    { op: 'status', detail: JSON.stringify({ kind: 'checkpoint-lint', fold: 2, errors: [{ code: 'DROP_NO_RECOVER', path: 'dropped[0].recover' }] }) },
    { op: 'status', detail: JSON.stringify({ kind: 'checkpoint', fold: 3, lint: { ok: true } }) },
    { op: 'fold', detail: '{"foldDepth":1}' },
    { op: 'status', detail: '不是 JSON' },
    { op: 'status', detail: JSON.stringify({ kind: 'fold-gain', gain: 0.2 }) },
  ]
  const s = summarizeLintHistory(rows)
  assert.equal(s.total, 3)
  assert.equal(s.pass, 2)
  assert.equal(s.fail, 1)
  assert.equal(s.lastBad.fold, 2)
  assert.equal(s.lastBad.errors[0].code, 'DROP_NO_RECOVER')
})

test('summarizeLintHistory：空审计不编数字', () => {
  const s = summarizeLintHistory([])
  assert.deepEqual(s, { total: 0, pass: 0, fail: 0, lastBad: null })
  assert.deepEqual(summarizeLintHistory(null), { total: 0, pass: 0, fail: 0, lastBad: null })
})

// —— 引擎接线：工件写盘时必须带上 lint 结论（M4 层① 的落点） ——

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

test('引擎写工件时附「## 工件自检」，审计 detail 带 lint 汇总', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'maid-m4lint-'))
  try {
    const engine = makeEngine({ 'checkpoint.dir': dir })
    engine._foldRanges = new Map([['sess-lint', { start: 3, end: 30, sessionId: 'sess-lint' }]])
    const file = engine._writeCheckpoint({ session: { id: 'sess-lint' } }, { files: 2, commands: 1, ids: 0, urls: 0 }, ['约束A'])
    const md = readFileSync(file, 'utf8')
    assert.match(md, /## 工件自检（机器 lint）/)
    assert.match(md, /结果: 通过/)
    const ck = engine.rows.find((r) => JSON.parse(r.detail || '{}').kind === 'checkpoint')
    assert.equal(JSON.parse(ck.detail).lint.ok, true)
    assert.equal(engine.rows.some((r) => JSON.parse(r.detail || '{}').kind === 'checkpoint-lint'), false, '通过的工件不该落 lint 失败行')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('工件 lint 不过时：md 标「未通过」，并落一条 kind=checkpoint-lint 审计', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'maid-m4lint2-'))
  try {
    const engine = makeEngine({ 'checkpoint.dir': dir })
    engine._foldRanges = new Map([['sess-bad', { start: 1, end: 9, sessionId: 'sess-bad' }]])
    const file = engine._writeCheckpoint({ session: { id: 'sess-bad' } }, { files: 0, commands: 0, ids: 0, urls: 0 }, ['含控制字符\u0001的约束'])
    assert.ok(file, 'lint 不过也必须写盘——折叠已提交，工件不能凭空消失')
    const md = readFileSync(file, 'utf8')
    assert.match(md, /结果: 未通过/)
    assert.match(md, /\[CTRL_CHARS\]/)
    const bad = engine.rows.find((r) => JSON.parse(r.detail || '{}').kind === 'checkpoint-lint')
    assert.ok(bad, '没过必须留痕')
    assert.equal(JSON.parse(bad.detail).fold, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
