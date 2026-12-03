// node --test 测试：解析 fixture，验证记录数、字段值、bin 分布与 summary 渲染。
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseStdf, partPassed } from '../lib/stdf-format.mjs'
import { renderSummary, renderQuery, selectRecords } from '../lib/render.mjs'
import { buildFixture } from './fixture.mjs'

const bytes = buildFixture()
const parsed = parseStdf(bytes)

test('fixture parses without errors', () => {
  assert.equal(parsed.stats.parseErrors, 0, parsed.errors.join('; '))
  assert.deepEqual(parsed.errors, [])
})

test('FAR reports V4 and CPU 68020', () => {
  assert.deepEqual(parsed.far, { cpuType: 2, stdfVer: 4 })
})

test('record counts match the fixture layout', () => {
  assert.equal(parsed.stats.recordCount, 22) // FAR ATR MIR PTRx3 PIRx4 PRRx4 HBRx2 SBRx2 MRR TSRx3
  assert.equal(parsed.stats.countByType['0.10'], 1)
  assert.equal(parsed.stats.countByType['0.20'], 1)
  assert.equal(parsed.stats.countByType['1.10'], 1)
  assert.equal(parsed.stats.countByType['1.20'], 1)
  assert.equal(parsed.stats.countByType['15.10'], 3)
  assert.equal(parsed.stats.countByType['5.10'], 4)
  assert.equal(parsed.stats.countByType['5.20'], 4)
  assert.equal(parsed.stats.countByType['1.40'], 2)
  assert.equal(parsed.stats.countByType['1.50'], 2)
  assert.equal(parsed.stats.countByType['10.30'], 3)
})

test('MIR lot fields decode', () => {
  const mir = parsed.records.find((r) => r.name === 'MIR')
  assert.equal(mir.LOT_ID.text, 'ABC123')
  assert.equal(mir.PART_TYP.text, 'XYZ-9000')
})

test('PRR pass/fail and bins', () => {
  const prrs = parsed.records.filter((r) => r.name === 'PRR')
  const pass = prrs.filter(partPassed)
  assert.equal(pass.length, 3)
  const fail = prrs.filter((r) => !partPassed(r))
  assert.equal(fail.length, 1)
  assert.equal(fail[0].HARD_BIN, 3)
  assert.equal(fail[0].SOFT_BIN, 30)
  assert.equal(fail[0].PART_ID.text, 'DEV2')
})

test('PTR values and opt-flag spec limits', () => {
  const ptrs = parsed.records.filter((r) => r.name === 'PTR')
  assert.equal(ptrs.length, 3)
  const vdd = ptrs.find((r) => r.TEST_NUM === 200)
  assert.ok(Math.abs(vdd.RESULT - 3.299) < 1e-4)
  assert.ok(Math.abs(vdd.LO_SPEC - 3.0) < 1e-4)   // OPT_FLAG bit0 → LO_SPEC present
  assert.ok(Math.abs(vdd.HI_SPEC - 3.6) < 1e-4)
  const cont = ptrs.find((r) => r.TEST_NUM === 100)
  assert.equal(cont.LO_SPEC, undefined)            // OPT_FLAG bit0 clear → no spec fields
  const leak = ptrs.find((r) => r.TEST_NUM === 300)
  assert.ok(leak.TEST_FLG & 0x80)                  // failed device
})

test('TSR opt-flag min/max decode', () => {
  const tsrs = parsed.records.filter((r) => r.name === 'TSR')
  assert.equal(tsrs.length, 3)
  assert.ok(Math.abs(tsrs[0].TEST_MIN - 0.1) < 1e-4)
})

test('summary render contains yield, bins, tests', () => {
  const text = renderSummary('fixture.stdf', bytes.length, parsed)
  assert.ok(text.includes('Devices: 4 (3 pass, 1 fail)'))
  assert.ok(text.includes('Yield: 75.00%'))
  assert.ok(text.includes('bin1=3'))
  assert.ok(text.includes('bin3=1'))
  assert.ok(text.includes('#200 VDD'))
  assert.ok(text.includes('STDF V4'))
})

test('query render filters by type and pages', () => {
  const prrs = selectRecords(parsed, 'PRR')
  assert.equal(prrs.length, 4)
  const page = selectRecords(parsed, 'PRR').slice(1, 3)
  const text = renderQuery('fixture.stdf', page, 'PRR', 1, 2, 4)
  assert.ok(text.includes('showing 2–3 of 4'))
  assert.ok(text.includes('DEV1'))
  assert.ok(!text.includes('DEV0'))
})

test('query by TYP.SUB key works', () => {
  const ptrs = selectRecords(parsed, '15.10')
  assert.equal(ptrs.length, 3)
})

console.log('\nAll stdf core tests passed. Sample summary:\n')
console.log(renderSummary('fixture.stdf', bytes.length, parsed))
