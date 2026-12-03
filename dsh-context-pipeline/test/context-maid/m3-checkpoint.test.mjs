// test/m3-checkpoint.test.mjs — B20 M3：检查点工件
//
// 工件要能回答三件事：这次折了哪一段、丢的东西怎么找回来、哪些字段我们没有。
// 最后一条同样重要——「未记录」必须显式写出来，不能空着让人读成「没有」。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { buildCheckpoint, renderCheckpointMarkdown, UNRECORDED } from '../../src/context-maid/checkpoint.mjs'
import { MaidCompactionEngine } from '../../src/context-maid/engine.mjs'

test('字段齐全时按 schema 落，未提供的写「未记录」而不是空', () => {
  const cp = buildCheckpoint({
    sessionId: 'sess-1', fold: 3, time: '2026-11-13T12:00:00.000Z',
    region: { start: 10, end: 99 }, shadowedTokens: 1234,
    index: { files: 5, commands: 2, ids: 1, urls: 0, chars: 300, lint: { dropped: 1, unverified: 0 } },
    constraints: ['必须用 pnpm'],
    archiveId: 'ev_abc12345',
  })
  assert.equal(cp.checkpoint, 'v1')
  assert.equal(cp.session, 'sess-1')
  assert.equal(cp.fold, 3)
  assert.equal(cp.intent, UNRECORDED, '机械通道拿不到 intent——必须写未记录，不许编')
  assert.deepEqual(cp.decisions, [])
  assert.equal(cp.constraints[0].text, '必须用 pnpm')
  assert.ok(cp.artifacts.some((a) => a.kind === 'ledger' && a.ref === 'ev_abc12345'))
  assert.ok(cp.artifacts.some((a) => a.kind === 'session-seq' && a.ref.includes('10..99')))
})

test('渲染后的 md 含区间、指针、未记录三段', () => {
  const md = renderCheckpointMarkdown(buildCheckpoint({
    sessionId: 's', fold: 1, region: { start: 1, end: 8 }, index: { files: 1, commands: 0, ids: 0, urls: 0 },
  }))
  assert.match(md, /^# CHECKPOINT v1/)
  assert.match(md, /区间: seq 1\.\.8/)
  assert.match(md, /## 目标\n未记录/)
  assert.match(md, /## 产物（指针，不是内容）/)
  assert.match(md, /files=1/)
})

test('没有区间（手动压缩）时明确说拿不到，不写假 seq', () => {
  const md = renderCheckpointMarkdown(buildCheckpoint({ sessionId: 's', fold: 2 }))
  assert.match(md, /区间: 未记录（手动\/空闲压缩拿不到 seq）/)
  assert.doesNotMatch(md, /seq \d+\.\.\d+/, '没有区间就不许出现 seq 数字')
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

test('引擎把工件写到 <auditDir>/checkpoints，并落 op=status(kind=checkpoint)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'maid-cp-'))
  try {
    const engine = makeEngine({ 'checkpoint.dir': dir })
    engine._foldRanges = new Map([['sess-cp', { start: 3, end: 30, sessionId: 'sess-cp' }]])
    const file = engine._writeCheckpoint({ session: { id: 'sess-cp' } }, { files: 2, commands: 1, ids: 0, urls: 0 }, ['约束A'])
    assert.ok(file && file.endsWith('sess-cp-1.md'))
    const md = readFileSync(file, 'utf8')
    assert.match(md, /seq 3\.\.30/)
    assert.match(md, /约束A/)
    // 2026-12-02（I1 半步）：checkpoint 行之后还会跟一条 resume-hint，看「存在」不看「第一条」
    assert.ok(engine.rows.some((r) => r.op === 'status' && JSON.parse(r.detail || '{}').kind === 'checkpoint'))
    assert.ok(engine.rows.some((r) => r.op === 'status' && JSON.parse(r.detail || '{}').kind === 'resume-hint'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('checkpoint.enabled=false 时不写文件', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'maid-cp2-'))
  try {
    const engine = makeEngine({ 'checkpoint.dir': dir, 'checkpoint.enabled': false })
    const file = engine._writeCheckpoint({ session: { id: 'x' } }, null, [])
    assert.equal(file, null)
    assert.equal(engine.rows.length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
