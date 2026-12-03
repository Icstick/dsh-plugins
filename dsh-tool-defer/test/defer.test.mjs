/**
 * 纯逻辑单测（零依赖，直接跑 `node --test`）。
 * @module dsh-tool-defer/test/defer
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ALWAYS_PROTECT,
  DEFAULT_CONFIG,
  DEFAULT_DEFER,
  TOOL_LOAD_NAME,
  TOOL_SEARCH_NAME,
  clip,
  formatIndex,
  formatLoadResult,
  formatSearchResult,
  jsonChars,
  matchesAny,
  matchesPattern,
  normalizeConfig,
  planReveal,
  searchCatalog,
  selectDeferred,
} from '../src/defer.mjs'

test('通配匹配：精确 / 前缀* / 全匹配 / 空值', () => {
  assert.equal(matchesPattern('mcp__cua__click', 'mcp__*'), true)
  assert.equal(matchesPattern('mcp__cua__click', 'mcp__cua__click'), true)
  assert.equal(matchesPattern('mcp__cua__click', 'mcp__cua__cli'), false)
  assert.equal(matchesPattern('anything', '*'), true)
  assert.equal(matchesPattern('', '*'), false)
  assert.equal(matchesPattern('x', ''), false)
  assert.equal(matchesPattern('x', null), false)
  assert.equal(matchesAny('web_search_pro', ['mcp__*', 'web_*']), true)
  assert.equal(matchesAny('read', ['mcp__*', 'web_*']), false)
})

test('默认清单 = G 实测的可延迟组，且不含原生核心工具', () => {
  assert.deepEqual(DEFAULT_DEFER, ['mcp__*', 'browser_*', 'web_*'])
  const names = [
    'mcp__cua__click', 'mcp__chromedevtools__click', 'browser_open', 'web_search_pro',
    'read', 'write', 'pwsh', 'todo_write', 'run_code', 'fs_read',
  ]
  const deferred = selectDeferred(names, DEFAULT_CONFIG)
  assert.deepEqual(deferred, ['mcp__cua__click', 'mcp__chromedevtools__click', 'browser_open', 'web_search_pro'])
  for (const keep of ['read', 'write', 'pwsh', 'todo_write', 'fs_read']) {
    assert.equal(deferred.includes(keep), false, keep + ' 不应被默认掩掉')
  }
})

test('run_code 是硬保护：defer 写 * 也不掩', () => {
  assert.deepEqual(ALWAYS_PROTECT, ['run_code', TOOL_SEARCH_NAME, TOOL_LOAD_NAME])
  const names = ['run_code', 'read', 'mcp__cua__click']
  assert.deepEqual(selectDeferred(names, { defer: ['*'], protect: [] }), ['read', 'mcp__cua__click'])
  assert.deepEqual(selectDeferred(names, { defer: ['*'], protect: ['run_code'] }), ['read', 'mcp__cua__click'])
})

test('发现工具本身永不被掩（无论配置怎么写）', () => {
  const names = [TOOL_SEARCH_NAME, TOOL_LOAD_NAME, 'read']
  assert.deepEqual(selectDeferred(names, { defer: ['*'], protect: [] }), ['read'])
  // 指名道姓要掩发现工具也不行：硬保护优先于任何配置。
  assert.deepEqual(selectDeferred(names, { defer: ['tool*'], protect: [] }), [])
  assert.deepEqual(selectDeferred(names, { defer: [TOOL_SEARCH_NAME, TOOL_LOAD_NAME], protect: [] }), [])
})

test('掩码顺序稳定（同一输入 → 同一 deny 数组，保护 cache 前缀）', () => {
  const names = ['mcp__cua__b', 'read', 'mcp__cua__a', 'web_x']
  const first = selectDeferred(names, DEFAULT_CONFIG)
  const second = selectDeferred(names, DEFAULT_CONFIG)
  assert.deepEqual(first, second)
  assert.deepEqual(first, ['mcp__cua__b', 'mcp__cua__a', 'web_x'])
})

test('配置归一化：非法值回落默认，只有显式 false 才关', () => {
  assert.equal(normalizeConfig(undefined).enabled, true)
  assert.equal(normalizeConfig({}).enabled, true)
  assert.equal(normalizeConfig({ enabled: 0 }).enabled, true)
  assert.equal(normalizeConfig({ enabled: false }).enabled, false)
  assert.deepEqual(normalizeConfig({ defer: 'mcp__*' }).defer, DEFAULT_DEFER)
  assert.deepEqual(normalizeConfig({ defer: [] }).defer, [])
  assert.deepEqual(normalizeConfig({ defer: ['a', 1] }).defer, DEFAULT_DEFER)
  assert.deepEqual(normalizeConfig({ defer: ['  '] }).defer, DEFAULT_DEFER)
  assert.deepEqual(normalizeConfig({ defer: [' mcp__* '] }).defer, ['mcp__*'])
  assert.equal(normalizeConfig({ searchMaxResults: 999 }).searchMaxResults, 20)
  assert.equal(normalizeConfig({ searchMaxResults: 0 }).searchMaxResults, 1)
  assert.equal(normalizeConfig({ searchMaxResults: 3.7 }).searchMaxResults, 3)
  assert.equal(normalizeConfig({ searchMaxChars: 'x' }).searchMaxChars, DEFAULT_CONFIG.searchMaxChars)
})

test('planReveal：只增不减，重复 load 不改变任何集合', () => {
  const deferred = ['a', 'b', 'c']
  const first = planReveal({ requested: ['a'], deferred, enabled: [] })
  assert.deepEqual(first.newlyEnabled, ['a'])
  assert.deepEqual(first.denyNext, ['b', 'c'])
  assert.deepEqual(first.enabledNext, ['a'])
  assert.deepEqual(first.rejected, [])

  const second = planReveal({ requested: ['a'], deferred, enabled: first.enabledNext })
  assert.deepEqual(second.newlyEnabled, [])
  assert.deepEqual(second.enabledNext, ['a'])
  assert.deepEqual(second.denyNext, ['b', 'c'])
  assert.deepEqual(second.rejected, [{ name: 'a', reason: 'already-enabled' }])

  const third = planReveal({ requested: ['c'], deferred, enabled: second.enabledNext })
  assert.deepEqual(third.enabledNext, ['a', 'c'])
  assert.deepEqual(third.denyNext, ['b'])
})

test('planReveal：非延迟组 / 重复请求被判拒', () => {
  const plan = planReveal({ requested: ['pwsh', 'a', 'a'], deferred: ['a'], enabled: [] })
  assert.deepEqual(plan.newlyEnabled, ['a'])
  assert.deepEqual(plan.rejected, [
    { name: 'pwsh', reason: 'not-a-deferred-tool' },
    { name: 'a', reason: 'duplicate-in-request' },
  ])
})

test('planReveal：deny 与 enabled 恒不相交且并集 = deferred', () => {
  const deferred = ['a', 'b', 'c', 'd']
  const plan = planReveal({ requested: ['b', 'd'], deferred, enabled: ['a'] })
  assert.deepEqual(plan.denyNext, ['c'])
  assert.deepEqual([...new Set([...plan.denyNext, ...plan.enabledNext])].sort(), ['a', 'b', 'c', 'd'])
  for (const name of plan.denyNext) assert.equal(plan.enabledNext.includes(name), false)
})

test('searchCatalog：名字命中优先于描述命中，且返回条数受限', () => {
  const entries = [
    { name: 'web_fetch_pro', description: 'readable extraction with per-site rules' },
    { name: 'browser_open', description: 'open a URL in the persistent browser page' },
    { name: 'mcp__cua__click', description: 'Click a page element or viewport coordinates' },
    { name: 'read', description: 'unrelated' },
  ]
  const hits = searchCatalog(entries, 'browser page', 5)
  assert.equal(hits[0].name, 'browser_open')
  assert.equal(hits.some(h => h.name === 'read'), false)
  assert.equal(searchCatalog(entries, 'click', 1).length, 1)
  assert.deepEqual(searchCatalog(entries, '   ', 5), [])
  assert.deepEqual(searchCatalog(entries, 'zzz-nothing', 5), [])
})

test('formatSearchResult：回传完整 JSON schema，且报告可加载数', () => {
  const parameters = {
    type: 'object',
    properties: { selector: { type: 'string' }, count: { type: 'integer' } },
    required: ['selector'],
  }
  const { text, omitted } = formatSearchResult({
    query: 'click',
    hits: [{ name: 'mcp__cua__click', description: 'Click a page element', parameters }],
    deferredTotal: 123,
    loadableTotal: 122,
    maxChars: 30000,
    descriptionMaxChars: 600,
  })
  assert.equal(omitted.length, 0)
  assert.match(text, /### mcp__cua__click/)
  assert.ok(text.includes(JSON.stringify(parameters)), '必须逐字包含完整 parameters schema')
  assert.match(text, /tool_load/)
  assert.match(text, /NEXT model step/)
  assert.match(text, /122 are still loadable/)
})

test('formatSearchResult：预算不足时明确列出被省略的工具名', () => {
  const huge = { type: 'object', properties: { blob: { type: 'string', description: 'x'.repeat(3000) } } }
  const { text, omitted } = formatSearchResult({
    query: 'x',
    hits: [
      { name: 'a', description: '', parameters: huge },
      { name: 'b', description: '', parameters: huge },
    ],
    deferredTotal: 2,
    loadableTotal: 2,
    maxChars: 2000,
    descriptionMaxChars: 600,
  })
  assert.deepEqual(omitted, ['a', 'b'])
  assert.match(text, /omitted for budget: a, b/)
  assert.ok(text.length < 2000)
})

test('formatSearchResult：单条命中但预算足够时不省略', () => {
  const { text, omitted } = formatSearchResult({
    query: 'x',
    hits: [{ name: 'a', description: 'd', parameters: { type: 'object', properties: {} } }],
    deferredTotal: 1,
    loadableTotal: 1,
    maxChars: 2000,
    descriptionMaxChars: 600,
  })
  assert.deepEqual(omitted, [])
  assert.match(text, /### a/)
})

test('formatIndex：只列名字，不付 schema 成本', () => {
  const names = Array.from({ length: 200 }, (_, i) => 'mcp__cua__tool_' + i)
  const text = formatIndex(names, 30000)
  assert.match(text, /200 deferred tools are hidden/)
  assert.match(text, /mcp__cua__tool_0/)
  assert.equal(text.includes('parameters'), false)
  const small = formatIndex(names, 2000)
  assert.match(small, /more, raise searchMaxChars/)
  assert.ok(small.length <= 2100, 'small=' + small.length)
})

test('formatLoadResult：报告新启用 + 剩余 + 完整 schema', () => {
  const schemas = new Map([
    ['mcp__cua__click', { name: 'mcp__cua__click', parameters: { type: 'object', properties: { x: { type: 'number' } } } }],
  ])
  const text = formatLoadResult({
    newlyEnabled: ['mcp__cua__click'],
    rejected: [],
    enabledAll: ['mcp__cua__click'],
    remaining: 121,
    schemas,
    maxChars: 40000,
  })
  assert.match(text, /loaded 1 tool\(s\): mcp__cua__click/)
  assert.match(text, /NEXT model step/)
  assert.match(text, /121 deferred tool\(s\) remain masked/)
  assert.ok(text.includes(JSON.stringify(schemas.get('mcp__cua__click').parameters)))
})

test('formatLoadResult：重复 load 时给出 already-enabled 解释', () => {
  const text = formatLoadResult({
    newlyEnabled: [],
    rejected: [{ name: 'mcp__cua__click', reason: 'already-enabled' }],
    enabledAll: ['mcp__cua__click'],
    remaining: 121,
    schemas: new Map(),
    maxChars: 40000,
  })
  assert.match(text, /nothing newly loaded/)
  assert.match(text, /mcp__cua__click \(already-enabled\)/)
})

test('clip / jsonChars 边界', () => {
  assert.equal(clip('abc', 10), 'abc')
  assert.equal(clip('abcdefghij', 5), 'abcde')
  const clipped = clip('x'.repeat(40), 20)
  assert.equal(clipped.length, 20)
  assert.ok(clipped.endsWith(' …[truncated]'))
  assert.equal(clip(null, 10), '')
  assert.equal(jsonChars({ a: 1 }), '{"a":1}'.length)
  assert.equal(jsonChars(undefined), 0)
  const circular = {}
  circular.self = circular
  assert.equal(jsonChars(circular), 0)
})
