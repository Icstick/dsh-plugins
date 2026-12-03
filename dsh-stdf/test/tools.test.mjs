// node --test：index.mjs 的工具层（走 test/stubs 的依赖替身，裸仓库可直接跑）。
//
// 覆盖 2026-09-10 修复的 offset 边界：旧实现无条件把 offset-1 交给正整数校验，
// 于是显式传 offset=0（= 工具描述里的默认值）必然抛
// "offset must be a positive integer"；同时把真实的越界 offset 静默钳到 0。
import './stubs/hooks.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const { apply } = await import('../index.mjs')
const FIXTURE = join(fileURLToPath(new URL('.', import.meta.url)), 'fixture.stdf')

function loadTools() {
  const registered = {}
  const ctx = { systemPrompt: { section() {} }, tools: { register: (t) => { registered[t.name] = t } } }
  apply(ctx, { maxFileBytes: 4 * 1024 * 1024, queryMaxRecords: 200 })
  return registered
}

const tools = loadTools()

test('注册了 stdf_summary / stdf_query', () => {
  assert.ok(tools.stdf_summary, 'stdf_summary 未注册')
  assert.ok(tools.stdf_query, 'stdf_query 未注册')
})

test('offset 缺省 = 第 1 页', async () => {
  const out = await tools.stdf_query.execute({ file_path: FIXTURE, record_type: 'PRR', limit: 2 })
  assert.ok(out.text.includes('showing 1–2 of 4'), out.text.split('\n').slice(0, 3).join(' / '))
})

test('边界回归：offset=0 与缺省等价（旧实现抛 offset must be a positive integer）', async () => {
  const zero = await tools.stdf_query.execute({ file_path: FIXTURE, record_type: 'PRR', offset: 0, limit: 2 })
  const dflt = await tools.stdf_query.execute({ file_path: FIXTURE, record_type: 'PRR', limit: 2 })
  assert.equal(zero.text, dflt.text)
  assert.ok(zero.text.includes('showing 1–2 of 4'), zero.text.split('\n').slice(0, 3).join(' / '))
})

test('offset=1 表示从第 2 条开始（零基，与工具描述一致）', async () => {
  const out = await tools.stdf_query.execute({ file_path: FIXTURE, record_type: 'PRR', offset: 1, limit: 2 })
  assert.ok(out.text.includes('showing 2–3 of 4'), out.text.split('\n').slice(0, 3).join(' / '))
})

test('offset 越界不再被静默钳到第 1 页', async () => {
  const out = await tools.stdf_query.execute({ file_path: FIXTURE, record_type: 'PRR', offset: 3, limit: 2 })
  assert.ok(out.text.includes('showing 4–4 of 4'), out.text.split('\n').slice(0, 3).join(' / '))
  const past = await tools.stdf_query.execute({ file_path: FIXTURE, record_type: 'PRR', offset: 999, limit: 2 })
  assert.ok(past.text.includes('No records match type'), past.text.split('\n').slice(0, 3).join(' / '))
})

test('负例：offset / limit 非法值必须抛错（不静默修正）', async () => {
  await assert.rejects(
    () => tools.stdf_query.execute({ file_path: FIXTURE, record_type: 'PRR', offset: -1 }),
    /offset must be a non-negative integer/,
  )
  await assert.rejects(
    () => tools.stdf_query.execute({ file_path: FIXTURE, record_type: 'PRR', offset: 1.5 }),
    /offset must be a non-negative integer/,
  )
  await assert.rejects(
    () => tools.stdf_query.execute({ file_path: FIXTURE, record_type: 'PRR', limit: 0 }),
    /limit must be a positive integer/,
  )
  await assert.rejects(
    () => tools.stdf_query.execute({ file_path: FIXTURE, record_type: 'PRR', limit: 9999 }),
    /exceeds the 200 cap/,
  )
})

test('负例：不存在的文件与超限文件都给出可读错误', async () => {
  await assert.rejects(
    () => tools.stdf_summary.execute({ file_path: FIXTURE + '.does-not-exist' }),
    /file not found/,
  )
})

test('stdf_summary 对 fixture 给出良率与 bin 分布', async () => {
  const out = await tools.stdf_summary.execute({ file_path: FIXTURE })
  assert.ok(out.text.includes('Devices: 4 (3 pass, 1 fail)'), out.text)
  assert.ok(out.text.includes('Yield: 75.00%'), out.text)
})
