// test/resolve-service.test.mjs — 可选服务两路解析（2026-11-13 P0-2：pinner 静默失效的回归）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveService } from '../../src/context-maid/resolve-service.mjs'

test('resolveService：get 能拿到就用 get', () => {
  const svc = { ping() {} }
  const ctx = { get: (n) => (n === 'x' ? svc : undefined) }
  const r = resolveService(ctx, 'x', (s) => typeof s.ping === 'function')
  assert.equal(r.svc, svc)
  assert.equal(r.via, 'get')
  assert.deepEqual(r.tried, [])
})

test('resolveService：get 解析不到时回落到属性访问（今日实测的形态）', () => {
  const svc = { queryObservations() {} }
  const ctx = { get: () => undefined, acp: svc }
  const r = resolveService(ctx, 'acp', (s) => typeof s.queryObservations === 'function')
  assert.equal(r.svc, svc)
  assert.equal(r.via, 'property')
  assert.deepEqual(r.tried, ['get:absent'])
})

test('resolveService：get 抛错不阻断，继续走属性访问', () => {
  const svc = { get() {} }
  const ctx = { get: () => { throw new Error('cannot get property without inject') }, work: svc }
  const r = resolveService(ctx, 'work', (s) => typeof s.get === 'function')
  assert.equal(r.svc, svc)
  assert.equal(r.via, 'property')
  assert.match(r.tried[0], /^get:cannot get property/)
})

test('resolveService：形态不符也算未解析（防同名异物）', () => {
  const ctx = { get: () => ({ append: null }), acp: { append: 'nope' } }
  const r = resolveService(ctx, 'acp', (s) => typeof s.append === 'function')
  assert.equal(r.svc, undefined)
  assert.equal(r.via, null)
  assert.deepEqual(r.tried, ['get:shape', 'property:shape'])
})

test('resolveService：两路皆无 → svc undefined + tried 明细', () => {
  const ctx = { get: () => undefined }
  const r = resolveService(ctx, 'acp')
  assert.equal(r.svc, undefined)
  assert.deepEqual(r.tried, ['get:absent', 'property:absent'])
})

test('resolveService：ctx 为空不抛', () => {
  assert.deepEqual(resolveService(null, 'acp').tried, ['no-ctx'])
})
