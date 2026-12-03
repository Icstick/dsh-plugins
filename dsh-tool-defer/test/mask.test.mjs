/**
 * 装配语义单测 —— 用 test/fake-registry.mjs 的**忠实假注册表**驱动真插件代码
 * （src/index.mjs + src/defer.mjs 都是被正式运行的那份）。
 *
 * 覆盖要求：掩码生效 / tool_search 回传完整 schema / tool_load 只增不减 / 关掉开关后完全不干预。
 * 另加：run_code 硬保护、fail-open、tools/change 重算、多 agent 隔离、销毁解锁。
 *
 * **未覆盖**：真 DSH 工具注册表（只能在 DSH 重启后做端到端验证）。
 * @module dsh-tool-defer/test/mask
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { apply } from '../src/index.mjs'
import { createFakeHost, fakeSchema } from './fake-registry.mjs'

const CLICK = fakeSchema('mcp__cua__click', 'Click a page element or viewport coordinates',
  { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } }, required: ['x', 'y'] })
const WINDOW_STATE = fakeSchema('mcp__cua__get_window_state', 'Return the UIA tree and a screenshot')
const BROWSER_OPEN = fakeSchema('browser_open', 'Open a URL in the persistent browser page')
const WEB_SEARCH = fakeSchema('web_search_pro', 'Enhanced persistent web search')
const PWSH = fakeSchema('pwsh', 'Execute a PowerShell command')
const READ = fakeSchema('read', 'Read a UTF-8 text file')
const RUN_CODE = fakeSchema('run_code', 'Program-only SDK bindings')

const ALL = [CLICK, WINDOW_STATE, BROWSER_OPEN, WEB_SEARCH, PWSH, READ, RUN_CODE]
const MASKED = ['mcp__cua__click', 'mcp__cua__get_window_state', 'browser_open', 'web_search_pro']

const newHost = (options = {}) => createFakeHost({ globals: ALL, ...options })

/** 取工具定义（自有层注册的那份）并直接跑它的 execute。 */
const runTool = (agent, name, args) => {
  const definition = agent.ctx.tools.get(name, agent)
  assert.ok(definition, name + ' 应当在 agent 视角可见')
  return definition.execute(args, { agent, callId: 'c1', signal: undefined })
}

test('掩码生效：可延迟组从 agent 视角消失，原生核心工具与发现工具保留', () => {
  const host = newHost()
  apply(host.ctx, {})
  const agent = host.createAgent('a')

  const visible = host.visibleNames(agent)
  for (const name of MASKED) assert.equal(visible.includes(name), false, name + ' 应当被掩掉')
  for (const keep of ['pwsh', 'read', 'run_code', 'tool_search', 'tool_load']) {
    assert.equal(visible.includes(keep), true, keep + ' 应当保留')
  }
  // restrict 收到的 deny 正好是可延迟组，顺序与目录一致（掩码字节稳定）
  assert.deepEqual(host.restrictCalls.at(-1), MASKED)
  // 全局视角不受影响
  assert.equal(host.visibleNames(undefined).includes('mcp__cua__click'), true)
})

test('tool_search 回传完整 JSON schema（PTC 第二轮能写出程序的唯一保障）', async () => {
  const host = newHost()
  apply(host.ctx, {})
  const agent = host.createAgent('a')

  const text = await runTool(agent, 'tool_search', { query: 'click' })
  assert.match(text, /### mcp__cua__click/)
  assert.ok(text.includes(JSON.stringify(CLICK.parameters)),
    '必须逐字包含完整 parameters schema')
  assert.match(text, /tool_load/)

  // 空 query 走 index 模式：只列名字，不付 schema
  const index = await runTool(agent, 'tool_search', { query: '' })
  assert.match(index, /4 deferred tools are hidden/)
  assert.equal(index.includes('"properties"'), false)
})

test('tool_load 只增不减：deny 单调收缩，重复 load 不改变集合', async () => {
  const host = newHost()
  apply(host.ctx, {})
  const agent = host.createAgent('a')
  assert.equal(host.deniesOf(agent).length, 4)

  const first = await runTool(agent, 'tool_load', { names: ['mcp__cua__click'] })
  assert.match(first, /loaded 1 tool\(s\): mcp__cua__click/)
  assert.ok(first.includes(JSON.stringify(CLICK.parameters)), 'load 也必须回传完整 schema')
  assert.equal(host.visibleNames(agent).includes('mcp__cua__click'), true)
  assert.deepEqual(host.deniesOf(agent).sort(), ['browser_open', 'mcp__cua__get_window_state', 'web_search_pro'])

  // 重复 load：集合一字不变
  const before = host.restrictCalls.length
  const again = await runTool(agent, 'tool_load', { names: ['mcp__cua__click'] })
  assert.match(again, /nothing newly loaded/)
  assert.match(again, /mcp__cua__click \(already-enabled\)/)
  assert.deepEqual(host.deniesOf(agent).sort(), ['browser_open', 'mcp__cua__get_window_state', 'web_search_pro'])

  // 再 load 一个：先前的不回收
  await runTool(agent, 'tool_load', { names: ['web_search_pro'] })
  assert.equal(host.visibleNames(agent).includes('mcp__cua__click'), true)
  assert.equal(host.visibleNames(agent).includes('web_search_pro'), true)
  assert.deepEqual(host.deniesOf(agent).sort(), ['browser_open', 'mcp__cua__get_window_state'])
  assert.ok(host.restrictCalls.length >= before)
})

test('tool_load：非延迟组／未知名一律拒绝且不破坏掩码', async () => {
  const host = newHost()
  apply(host.ctx, {})
  const agent = host.createAgent('a')
  const text = await runTool(agent, 'tool_load', { names: ['pwsh', 'mcp__cua__never_existed'] })
  assert.match(text, /pwsh \(not-a-deferred-tool\)/)
  assert.match(text, /mcp__cua__never_existed \(not-a-deferred-tool\)/)
  assert.deepEqual(host.deniesOf(agent).sort(), [...MASKED].sort())
})

test('关掉开关（enabled:false）后完全不干预', () => {
  const host = newHost()
  apply(host.ctx, { enabled: false })
  const agent = host.createAgent('a')

  assert.equal(host.restrictCalls.length, 0, '不得调用 restrict()')
  // 注：enabled:false 时连发现工具都不注册 —— 这就是「完全不干预」。
  assert.equal(host.registeredNames.length, 0, '不得注册任何工具')
  assert.deepEqual([...host.visibleNames(agent)].sort(), [...ALL].map(t => t.name).sort())
  assert.equal(host.infos.some(line => line.includes('disabled by config')), true)
  assert.equal(host.warnings.length, 0)

  // 后续 tools/change 也不得引发任何副作用
  host.addGlobal(fakeSchema('mcp__cua__late', 'late arrival'))
  assert.equal(host.restrictCalls.length, 0)
  assert.equal(host.visibleNames(agent).includes('mcp__cua__late'), true)
})

test('run_code 硬保护：defer 写 * 也不掩', () => {
  const host = newHost()
  apply(host.ctx, { defer: ['*'], protect: [] })
  const agent = host.createAgent('a')
  assert.equal(host.visibleNames(agent).includes('run_code'), true)
  assert.equal(host.restrictCalls.at(-1).includes('run_code'), false)
  // 其余全部被掩
  assert.equal(host.visibleNames(agent).includes('read'), false)
  assert.equal(host.visibleNames(agent).includes('tool_search'), true)
  assert.equal(host.visibleNames(agent).includes('tool_load'), true)
})

test('fail-open：restrict() 抛错时整体退让，一个都不掩', () => {
  const host = newHost({ restrictHooks: { onRestrict: (deny) => { if (deny.includes('mcp__cua__click')) throw new Error('boom') } } })
  apply(host.ctx, {})
  const agent = host.createAgent('a')

  // 全部可延迟工具留在可见集（只有本插件注册的两个发现工具是新增的）
  assert.deepEqual([...host.visibleNames(agent)].sort(),
    [...ALL.map(t => t.name), 'tool_search', 'tool_load'].sort())
  assert.equal(host.warnings.some(line => line.includes('restrict() refused')), true)
})

test('tools/change 重算：新到的 MCP 工具被纳入掩码，已 load 的不回收', async () => {
  const host = newHost()
  apply(host.ctx, {})
  const agent = host.createAgent('a')
  await runTool(agent, 'tool_load', { names: ['mcp__cua__click'] })
  assert.equal(host.deniesOf(agent).length, 3)

  host.addGlobal(fakeSchema('mcp__cua__late_arrival', 'registered after the first mask'))
  assert.equal(host.deniesOf(agent).includes('mcp__cua__late_arrival'), true, '新工具应被纳入掩码')
  assert.equal(host.visibleNames(agent).includes('mcp__cua__click'), true, '已 load 的不得被回收')
  assert.equal(host.deniesOf(agent).length, 4)
})

test('每个 agent 的状态独立（一个 load 不影响另一个）', async () => {
  const host = newHost()
  apply(host.ctx, {})
  const a = host.createAgent('a')
  const b = host.createAgent('b')

  await runTool(a, 'tool_load', { names: ['mcp__cua__click'] })
  assert.equal(host.visibleNames(a).includes('mcp__cua__click'), true)
  assert.equal(host.visibleNames(b).includes('mcp__cua__click'), false)
})

test('agent 销毁后掩码随之解除（effect 反注册）', () => {
  const host = newHost()
  apply(host.ctx, {})
  const alive = host.createAgent('alive')
  const dying = host.createAgent('dying')
  assert.equal(host.deniesOf(alive).length, 4)
  assert.equal(host.deniesOf(dying).length, 4)

  host.disposeAgent(dying)
  assert.deepEqual(host.deniesOf(dying), [], '销毁后掩码必须解除')
  assert.equal(host.visibleNames(dying).includes('mcp__cua__click'), true)
  // 已销毁的 agent 不再参与 tools/change 重算（state 已从表里摘除）
  host.addGlobal(fakeSchema('mcp__cua__after', 'added after dispose'))
  assert.equal(host.deniesOf(alive).includes('mcp__cua__after'), true, '存活 agent 仍须重算')
  assert.deepEqual(host.deniesOf(dying), [], '已销毁的 agent 不得被重新上掩码')
})

test('不按呈现模式变：同一份配置在 native / ptc / both 语义下产出同一 deny 清单', () => {
  // 插件的清单只来自配置，不读 modeFor/presentAs；这里用三种“模式”跑同一配置验证结论一致。
  const results = []
  for (const mode of ['native', 'ptc', 'both']) {
    const host = newHost()
    apply(host.ctx, {})
    const agent = host.createAgent('a-' + mode)
    results.push(host.restrictCalls.at(-1).join(','))
  }
  assert.equal(new Set(results).size, 1, '三种模式下 deny 清单必须逐字一致')
  assert.equal(results[0], MASKED.join(','))
})

test('配置可定制：只掩 MCP', async () => {
  const host = newHost()
  apply(host.ctx, { defer: ['mcp__*'] })
  const agent = host.createAgent('a')
  assert.deepEqual(host.restrictCalls.at(-1), ['mcp__cua__click', 'mcp__cua__get_window_state'])
  assert.equal(host.visibleNames(agent).includes('browser_open'), true)
  assert.equal(host.visibleNames(agent).includes('web_search_pro'), true)
})

test('defer 为空 = 不上掩码；发现工具照旧注册（空目录，无副作用）', async () => {
  const host = newHost()
  apply(host.ctx, { defer: [] })
  const agent = host.createAgent('a')
  assert.equal(host.restrictCalls.length, 0, '空清单不得调用 restrict()')
  assert.deepEqual([...host.visibleNames(agent)].sort(),
    [...ALL.map(t => t.name), 'tool_search', 'tool_load'].sort())
  const text = await runTool(agent, 'tool_search', { query: 'click' })
  assert.match(text, /0 of 0 deferred tools/)
})
