// node --test：**独立构造**的 STDF 字节 —— 不复用 test/fixture.mjs 的写入器。
//
// 为什么另起一份编码器（2026-09-10 审计发现「测试与实现同构，fixture 自产自销」）：
// test/fixture.mjs 的 ByteWriter 与实现共享同一套布局假设，一旦 recorder/parser
// 双方对同一处布局理解一致地写错，测试依然全绿。这里的 REF 编码器按 STDF V4
// 记录头（REC_LEN:U2 / REC_TYP:U1 / REC_SUB:U1，大端）与字段表**另写一遍**，
// 用于：
//   1) 对同一份字节给出与 fixture.test 不同的构造路径（交叉验证）；
//   2) 提供**能失败的负例**（截断、非法 REC_LEN、超长数组计数）；
//   3) 守住「无 PRR 时不得报 0% 良率」这类静默错误输出的边界。
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseStdf, partPassed } from '../lib/stdf-format.mjs'
import { renderSummary } from '../lib/render.mjs'

/** 独立实现的 STDF 字节编码器（只覆盖本文件用到的记录）。 */
function u1(v) { return [v & 0xff] }
function u2(v) { return [(v >> 8) & 0xff, v & 0xff] }
function u4(v) { return [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff] }
function i2(v) { return u2(v & 0xffff) }
function cn(s) { const b = [...String(s)].map(c => c.charCodeAt(0) & 0xff); return [b.length, ...b] }
function c1(ch) { return [String(ch).charCodeAt(0) & 0xff] }
function rec(typ, sub, body) { return [...u2(4 + body.length), ...u1(typ), ...u1(sub), ...body] }

/** FAR: CPU_TYPE=2 (68020), STDF_VER=4 */
export function refFar(cpu = 2, ver = 4) { return rec(0, 10, [...u1(cpu), ...u1(ver)]) }
/** ATR: MOD_TIME + CMD_LINE */
export function refAtr(modTime, cmdLine) { return rec(0, 20, [...u4(modTime), ...cn(cmdLine)]) }
/** MIR: SETUP_T START_T STAT_NUM MODE_COD RTST_COD PROT_COD BURN_TIM CMOD_COD LOT_ID PART_TYP NODE_NAM TSTR_TYP + 30 空 Cn */
export function refMir({ lotId, partTyp, nodeNam = '', tstrTyp = '' }) {
  const body = [
    ...u4(1750000000 - 60), ...u4(1750000000), ...u1(1),
    ...c1(' '), ...c1(' '), ...c1(' '), ...u2(0), ...c1(' '),
    ...cn(lotId), ...cn(partTyp), ...cn(nodeNam), ...cn(tstrTyp),
  ]
  for (let i = 0; i < 30; i++) body.push(...cn(''))
  return rec(1, 10, body)
}
/** PRR: HEAD_NUM SITE_NUM PART_FLG NUM_TEST HARD_BIN SOFT_BIN X_COORD Y_COORD TEST_T PART_ID PART_TXT PART_FIX */
export function refPrr({ pass, hardBin, softBin, partId, testT = 1750000100 }) {
  const body = [
    ...u1(1), ...u1(0), ...u1(pass ? 0x01 : 0x00), ...u2(3),
    ...u2(hardBin), ...u2(softBin), ...i2(0), ...i2(0), ...u4(testT),
    ...cn(partId), ...cn(''), ...cn(''),
  ]
  return rec(5, 20, body)
}
/** PIR: HEAD_NUM SITE_NUM */
export function refPir() { return rec(5, 10, [...u1(1), ...u1(0)]) }

function bytes(...parts) { return Uint8Array.from(parts.flat()) }

test('独立编码器产出的最小 lot：版本/记录数/良率与种子状态一致', () => {
  const buf = bytes(
    refFar(2, 4),
    refMir({ lotId: 'REF-001', partTyp: 'REF-PART' }),
    refPir(), refPrr({ pass: true, hardBin: 1, softBin: 10, partId: 'R0' }),
    refPir(), refPrr({ pass: false, hardBin: 7, softBin: 70, partId: 'R1' }),
  )
  const p = parseStdf(buf)
  assert.equal(p.stats.parseErrors, 0, p.errors.join('; '))
  assert.deepEqual(p.far, { cpuType: 2, stdfVer: 4 })
  assert.equal(p.stats.recordCount, 6)
  assert.equal(p.records.filter(r => r.name === 'PRR').length, 2)
  assert.equal(p.records.filter(r => r.name === 'PRR').filter(partPassed).length, 1)

  const text = renderSummary('ref.stdf', buf.length, p)
  assert.ok(text.includes('Devices: 2 (1 pass, 1 fail)'), text)
  assert.ok(text.includes('Yield: 50.00%'), text)
  assert.ok(text.includes('bin7=1'), text)
  assert.ok(text.includes('REF-001'), text)
})

test('负例：半条记录头（<4 字节）报 trailing 而不是静默丢弃', () => {
  const p = parseStdf(bytes(refFar(), [0x00, 0x0a]))
  assert.equal(p.stats.parseErrors, 1)
  assert.match(p.errors[0], /trailing 2 bytes/)
})

test('负例：REC_LEN=0（非法）被拒绝并记录', () => {
  const p = parseStdf(bytes(refFar(), [0x00, 0x00, 50, 10]))
  assert.equal(p.stats.parseErrors, 1)
  assert.match(p.errors[0], /invalid REC_LEN=0/)
})

test('负例：截断的记录体（声明 8 字节只给 2 字节）被拒绝并记录', () => {
  const malformed = [...u2(8 + 4), ...u1(50), ...u1(30), 0x00, 0x00]
  const p = parseStdf(bytes(refFar(), malformed))
  assert.ok(p.stats.parseErrors >= 1)
  assert.match(p.errors.join(' | '), /truncated/)
})

test('负例：PRR 体被截断 → 该记录只可能失败，绝不产出"通过"的假良率', () => {
  // 完整 PRR 体 22 字节，只给 4 字节
  const truncated = [...u2(4 + 22), ...u1(5), ...u1(20), ...u1(1), ...u1(0), ...u1(1), ...u1(0)]
  const p = parseStdf(bytes(refFar(), truncated))
  const prrs = p.records.filter(r => r.name === 'PRR')
  const pass = prrs.filter(partPassed)
  assert.equal(pass.length, 0, '截断的 PRR 不得被判为 pass')
  const text = renderSummary('ref.stdf', 0, p)
  assert.ok(!/Yield: (?!0\.00%)/.test(text) || text.includes('Devices: 0 (0 pass, 0 fail)'), text)
})

test('边界：没有任何 PRR 时不得输出良率（0 设备算良率是静默错误信息）', () => {
  const buf = bytes(refFar(), refAtr(1750000000, 'ref-encoder'), refMir({ lotId: 'REF-EMPTY', partTyp: 'REF-PART' }))
  const p = parseStdf(buf)
  assert.equal(p.stats.parseErrors, 0, p.errors.join('; '))
  assert.equal(p.records.filter(r => r.name === 'PRR').length, 0)
  const text = renderSummary('ref-empty.stdf', buf.length, p)
  assert.ok(text.includes('REF-EMPTY'), text)
  assert.ok(!text.includes('Yield:'), '没有 PRR 就不能报良率：\n' + text)
  assert.ok(!text.includes('Devices: 0'), '没有 PRR 就不该报 Devices 行：\n' + text)
})
