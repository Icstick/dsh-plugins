// 自包含自测（2026-10-25）：不依赖 DSH，不起真 ctx。
//
// 目的：证明这个包在**没有 @deepseek-ai/dsh-tools、没有 @deepseek-ai/dsh-llm** 的情况下
// 依然能装载、能注册工具，并且 ctx.tools.register() 收到的东西与真装 defineTool 结构等价
// （name / description / parameters 已是 JSON Schema / output.schema / execute / render）。
//
// 背景（wv-20261025-002）：DSH 的 loader 加载**子路径 entry**（如 dsh-knowledge/weaver）时，
// entry 模块里的 `import '@deepseek-ai/*'` 解析不到，且**静默不挂载**——不报错、不提示，
// 只是那个功能没了。所以这一层必须自带实现，并由本测试守住。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const PKG_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))

/** 只记事的假 ctx：正好提供两条 entry 真实用到的那几个口子。 */
function fakeCtx () {
  const registered = []
  const sections = []
  const listeners = []
  return {
    tools: {
      register (definition) {
        registered.push(definition)
        return () => {}
      },
    },
    systemPrompt: {
      section (section) {
        sections.push(section)
      },
    },
    get: () => undefined,
    on (event, handler) {
      listeners.push({ event, handler })
      return () => {}
    },
    inject: () => {},
    logger: { warn () {}, info () {}, error () {} },
    // 测试自己要看的账本
    _registered: registered,
    _sections: sections,
    _listeners: listeners,
  }
}

/** 一个 schema 的顶层是不是 JSON Schema 形状（不是 dsh 的 author spec DSL）。 */
function assertJsonSchemaShaped (schema, label) {
  assert.equal(typeof schema, 'object', label + ' 必须是对象')
  assert.equal(schema.type, 'object', label + '.type 必须是 object')
  assert.equal(typeof schema.properties, 'object', label + '.properties 必须是对象')
  for (const [key, node] of Object.entries(schema.properties)) {
    assert.equal(typeof node.type, 'string', label + '.properties.' + key + '.type 必须是 JSON Schema 的类型字符串')
    assert.equal(Object.hasOwn(node, 'required'), false,
      label + '.properties.' + key + ' 不该带 required:true —— 那是作者 DSL，JSON Schema 用根上的 required 数组')
  }
  if (Object.hasOwn(schema, 'required')) {
    assert.ok(Array.isArray(schema.required), label + '.required 必须是数组')
    for (const key of schema.required) {
      assert.ok(Object.hasOwn(schema.properties, key), label + '.required 里的 ' + key + ' 必须是已声明的属性')
    }
  }
}

async function loadWeaver () {
  const mod = await import(pathToFileURL(join(PKG_ROOT, 'src', 'weaver', 'index.mjs')).href)
  const ctx = fakeCtx()
  // 库根指到空临时目录：读不到库就退化成「不带数字」的措辞，测试不碰真 weaver-kb。
  const emptyDbRoot = mkdtempSync(join(tmpdir(), 'dsh-knowledge-selftest-'))
  mod.apply(ctx, { ...mod.Config({}), dbRoot: emptyDbRoot })
  return { mod, ctx }
}

async function loadRecall () {
  const mod = await import(pathToFileURL(join(PKG_ROOT, 'src', 'recall', 'index.mjs')).href)
  const ctx = fakeCtx()
  mod.apply(ctx, mod.Config({ enabled: false }))
  return { mod, ctx }
}

test('weaver entry：假 ctx 里注册出 weaver_search + weaver_read', async () => {
  const { ctx } = await loadWeaver()
  const names = ctx._registered.map((definition) => definition.name)
  assert.deepEqual(names, ['weaver_search', 'weaver_read'])
})

test('recall entry：假 ctx 里能装载，挂上 agent/pre-step 且不注册工具', async () => {
  const { mod, ctx } = await loadRecall()
  assert.equal(mod.name, 'knowledge-recall')
  assert.deepEqual(ctx._registered, [], 'recall 是注入型插件，不该注册工具')
  assert.ok(ctx._listeners.some((entry) => entry.event === 'agent/pre-step'), '应挂上 agent/pre-step')
})

test('weaver 两个工具的 parameters 是 JSON Schema 形状', async () => {
  const { ctx } = await loadWeaver()
  for (const definition of ctx._registered) {
    assertJsonSchemaShaped(definition.parameters, definition.name + '.parameters')
  }
  const search = ctx._registered.find((definition) => definition.name === 'weaver_search')
  const read = ctx._registered.find((definition) => definition.name === 'weaver_read')
  // 工具名、必填项、参数名一个都不许变（模型侧的契约）。
  assert.deepEqual(Object.keys(search.parameters.properties).sort(),
    ['category', 'game', 'include_body', 'libraries', 'limit', 'node_type', 'query'])
  assert.deepEqual(search.parameters.required, ['query'])
  assert.deepEqual(Object.keys(read.parameters.properties).sort(), ['full', 'id', 'library'])
  assert.deepEqual(read.parameters.required, ['library', 'id'], 'required 保声明顺序（library 在前）')
})

test('weaver 两个工具的 output 契约不变（schema + render）', async () => {
  const { ctx } = await loadWeaver()
  const validArgs = {
    weaver_search: { query: 'x' },
    weaver_read: { library: 'lore', id: 'x' },
  }
  for (const definition of ctx._registered) {
    assert.deepEqual(definition.output.schema, {
      type: 'object',
      additionalProperties: false,
      properties: { text: { type: 'string' } },
      required: ['text'],
    })
    assert.deepEqual(definition.output.render({}, { text: 'hello' }), [{ type: 'text', text: 'hello' }])
    assert.equal(typeof definition.execute, 'function')
    assert.equal(typeof definition.isConcurrencySafe, 'function')
    assert.equal(definition.isConcurrencySafe(validArgs[definition.name]), true, definition.name + ' 合法参数应可并流')
    assert.equal(definition.isConcurrencySafe({}), false, '参数非法时并流分类必须保守为 false')
  }
})

test('参数校验由包内 defineTool 负责：缺 query 直接抛 ToolArgsError，不碰数据库', async () => {
  const { ctx } = await loadWeaver()
  const search = ctx._registered.find((definition) => definition.name === 'weaver_search')
  await assert.rejects(() => search.execute({}, {}), (error) => {
    assert.equal(error.name, 'ToolArgsError')
    assert.equal(error.code, 'INVALID_ARGS')
    assert.match(error.message, /missing required property "query"/)
    return true
  })
  // 未声明的参数按 additionalProperties 语义——隐式根对象是开放的，允许透传但校验其类型
  await assert.rejects(() => search.execute({ query: 'x', limit: 'many' }, {}), /must be a finite number/)
})

test('Config 字段名与默认值原样保留（schemastery 仍是 Config 契约）', async () => {
  const { Config: weaverConfig } = await import(pathToFileURL(join(PKG_ROOT, 'src', 'weaver', 'index.mjs')).href)
  assert.deepEqual(weaverConfig({}), { dbRoot: '', maxLimit: 50, defaultLimit: 8, staleHintDays: 90 })

  const { Config: recallConfig } = await import(pathToFileURL(join(PKG_ROOT, 'src', 'recall', 'index.mjs')).href)
  const defaults = recallConfig({})
  assert.deepEqual(Object.keys(defaults).sort(), [
    'aliases', 'dbDir', 'enabled', 'libs', 'loose', 'maxHits', 'maxTokensPerTurn',
    'minScore', 'openingScan', 'recallHotness', 'semantic',
    'semanticEndpoint', 'semanticFallbackBelow', 'semanticMinScore', 'semanticTimeoutMs',
    'subagentBudgetFactor',
  ].sort())
  assert.equal(defaults.enabled, true)
  assert.equal(defaults.maxTokensPerTurn, 400)
  assert.equal(defaults.minScore, 4)
  assert.equal(defaults.maxHits, 4)
  assert.equal(defaults.semantic, false)
  assert.equal(defaults.semanticTimeoutMs, 400)
  assert.equal(defaults.recallHotness, false)
})

test('源码里只剩 schemastery 一处外部符号（它靠包内 node_modules 链接解析）', async () => {
  const files = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry)
      if (statSync(path).isDirectory()) walk(path)
      else if (entry.endsWith('.mjs')) files.push(path)
    }
  }
  walk(join(PKG_ROOT, 'src'))

  const bare = new Set()
  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(/^\s*(?:import|export)\b[^\n]*?from\s+['"]([^'".][^'"]*)['"]/gm)) {
      const specifier = match[1]
      if (specifier.startsWith('node:')) continue
      if (specifier.startsWith('.')) continue
      bare.add(specifier)
    }
  }
  assert.deepEqual([...bare], ['@deepseek-ai/schemastery'],
    '除了 schemastery（包内链接解析），源码不得再依赖任何外部包')
})
