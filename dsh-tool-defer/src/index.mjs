/**
 * dsh-tool-defer —— 客户端「延迟工具加载（掩码式）」。
 *
 * 为什么是掩码而不是 provider 级 defer：
 *   DSH 的 deferLoading 管道是通的（core/tools/src/index.ts:1292 schemaOf →
 *   core/system-prompt/src/index.ts:558 assemble → core/agent-loop/src/agent.ts:271），
 *   但两个 provider 序列化器都显式拒绝（llm-deepseek/src/serialize.ts:87、
 *   llm-pi-ai/src/context.ts:131），且 DeepSeek 线上协议没有 defer 字段
 *   （llm-deepseek/src/wire-types.ts:32）⇒ 服务端延迟在本机不可能。
 *   本插件因此走「客户端隐藏 + 显式发现」：restrict() 把可延迟组从 agent 的
 *   可见集里拿掉，模型用 tool_search 找、tool_load 揭示。
 *
 * 机制（全部用公开 API，不动 \`D:\\deepseek-harness\`）：
 *   1. \`agent/created\` → \`agent.ctx.tools.restrict({ deny })\`（同型先例：
 *      packages/experimental/browser-use-runtime/src/mcp.ts:108-122、
 *      packages/subagent/subagent/src/child-agent.ts:218）。
 *      restrict() 按 agent scope 生效、活读（core/tools/src/index.ts:1188-1229），
 *      下一次 assemble（agent.ts:271）即生效。
 *   2. 本插件把 \`tool_search\` / \`tool_load\` 注册进 **agent scope 自己的层**；
 *      自己层的注册不受掩码影响（index.ts:1214-1219），所以这两个工具永远可见。
 *   3. \`tools/change\` 上重算掩码，规避 restrict() 对未注册名的硬校验
 *      （index.ts:1124-1128）——但只在「新增」方向增长，从不自动揭示。
 *
 * 两条被设计写死的纪律（反方证据）：
 *   · **静态掩码**：掩码集合在一次会话内只在模型显式 tool_load 时收缩。
 *     掩码/定义一变就打断 prompt cache 前缀复用（core/tools/README.md:173,206），
 *     本机实测缓存命中 80.5%（PTC 会话 cacheRead 41,344 / 51,341）。
 *   · **+1 次往返是硬代价**：run_code 的绑定表在程序启动时按
 *     registry.schemas(exec.agent) 快照（core/tools/src/ptc.ts:684-692），
 *     「先发现后调用」在同一段程序里不可行 ⇒ 两个工具都必须回传**完整 JSON schema**。
 *
 * 呈现模式无关：native / ptc / both 都用同一套掩码与同一份清单
 * （DSH 自己在 plan mode 也坚持「工具目录跨模式不变，为了请求缓存稳定」）。
 *
 * fail-open：任何掩码/注册故障只 warn，绝不阻断回合，也绝不留下半个掩码。
 *
 * @module dsh-tool-defer
 */

import {
  DEFAULT_CONFIG,
  TOOL_LOAD_NAME,
  TOOL_SEARCH_NAME,
  formatIndex,
  formatLoadResult,
  formatSearchResult,
  normalizeConfig,
  planReveal,
  searchCatalog,
  selectDeferred,
} from './defer.mjs'

export const name = 'tool-defer'

const LABEL = 'dsh-tool-defer'

/** 工具参数（手写 JSON Schema，避免 import dsh-tools 造成运行时依赖）。 */
const SEARCH_PARAMETERS = {
  type: 'object',
  properties: {
    query: {
      type: 'string',
      description: 'Search terms matched against deferred tool names and descriptions. Empty string lists every deferred tool name (no schemas).',
    },
    limit: {
      type: 'integer',
      description: 'Maximum number of matches to return with full schemas; defaults to the plugin setting.',
    },
  },
  required: ['query'],
}

const LOAD_PARAMETERS = {
  type: 'object',
  properties: {
    names: {
      type: 'array',
      items: { type: 'string' },
      description: 'Exact deferred tool names, as returned by tool_search.',
    },
  },
  required: ['names'],
}

/** 只渲染文本：output.schema 为 string，render 投影为单个 text block。 */
const textOutput = {
  schema: { type: 'string' },
  render(_args, value) {
    return [{ type: 'text', text: typeof value === 'string' ? value : String(value ?? '') }]
  },
}

/**
 * 构造两个发现工具的定义。
 * 抽成独立函数是为了让 measure 脚本量到的定义与真正注册的定义是**同一份**，
 * 而不是两份会走样的复制。
 * @param {{search: (args: any, exec: any) => unknown, load: (args: any, exec: any) => unknown}} handlers
 * @returns {object[]} 两个可注册的工具定义。
 */
export function buildDiscoveryDefinitions(handlers) {
  return [
    {
      name: TOOL_SEARCH_NAME,
      description: 'Search the deferred-tool catalog: tools withheld from your context to save tokens '
        + '(MCP servers, browser and web extensions). Returns each match with its full JSON parameter schema. '
        + 'Deferred tools are absent from your SDK bindings and a call to one will not resolve until you load it. '
        + 'The order is always tool_search then tool_load then call the tool: the reveal lands on your NEXT step, '
        + 'because the run_code binding table is snapshotted per program. '
        + 'Pass an empty query to list every deferred name without paying for schemas.',
      parameters: SEARCH_PARAMETERS,
      output: textOutput,
      isConcurrencySafe: () => true,
      async execute(args, exec) { return handlers.search(args, exec) },
    },
    {
      name: TOOL_LOAD_NAME,
      description: 'Reveal deferred tools by exact name (as returned by tool_search) so they enter your context '
        + 'and the generated SDK bindings. Revealing only ever grows the visible set: a tool once loaded is never '
        + 'hidden again in this session. The change lands on your NEXT model step, so load first and call the tool '
        + 'in the following program. Returns the complete JSON parameter schema of each newly loaded tool.',
      parameters: LOAD_PARAMETERS,
      output: textOutput,
      isConcurrencySafe: () => false,
      async execute(args, exec) { return handlers.load(args, exec) },
    },
  ]
}

/**
 * 挂载到已解析出 tools 服务的上下文。
 * @param {any} ctx 含有 tools 服务的 cordis 上下文。
 * @param {ReturnType<typeof normalizeConfig>} cfg 归一化配置。
 */
function mount(ctx, cfg) {
  const tools = ctx.tools
  /** @type {Map<any, any>} agent → 状态 */
  const states = new Map()
  /** 重入护栏：lift()/restrict() 都会同步 emit 'tools/change'（core/scope/src/store.ts:260,262）。 */
  let syncing = false

  const warn = (message) => {
    try { ctx.logger?.warn?.('[' + LABEL + '] ' + message) } catch { /* 日志故障不得影响主链路 */ }
  }

  const describe = (error) => (error instanceof Error ? error.message : String(error))

  /** 摘下本插件当前施加的掩码（只摘自己那一层，不动别人的 restrict）。 */
  const lift = (state) => {
    const dispose = state.disposeMask
    state.disposeMask = undefined
    if (dispose === undefined) return
    try { dispose() } catch (error) { warn('mask dispose failed: ' + describe(error)) }
  }

  /** 注册发现工具（agent scope 自己的层 → 不受任何掩码影响）。 */
  const registerTools = (agent, state) => {
    const definitions = buildDiscoveryDefinitions({
      search: (args, exec) => {
        const target = exec?.agent ?? agent
        const result = sync(target)
        if (result === undefined) return '[' + LABEL + '] inactive for this agent.'
        const state2 = result.state
        const entries = state2.deferred.map((toolName) => state2.catalog.get(toolName)).filter(Boolean)
        const query = typeof args?.query === 'string' ? args.query : ''
        if (query.trim().length === 0) return formatIndex(state2.deferred, cfg.searchMaxChars)
        const limit = Number.isInteger(args?.limit) && args.limit > 0
          ? Math.min(args.limit, 20)
          : cfg.searchMaxResults
        return formatSearchResult({
          query,
          hits: searchCatalog(entries, query, limit),
          deferredTotal: state2.deferred.length,
          loadableTotal: state2.deferred.filter(n => !state2.enabled.has(n)).length,
          maxChars: cfg.searchMaxChars,
          descriptionMaxChars: cfg.descriptionMaxChars,
        }).text
      },
      load: (args, exec) => {
        const target = exec?.agent ?? agent
        const requested = Array.isArray(args?.names) ? args.names : []
        const result = sync(target, requested)
        if (result === undefined) return '[' + LABEL + '] inactive for this agent.'
        const state2 = result.state
        const plan = result.plan
        return formatLoadResult({
          newlyEnabled: plan?.newlyEnabled ?? [],
          rejected: plan?.rejected ?? [],
          enabledAll: [...state2.enabled],
          remaining: state2.deferred.filter(n => !state2.enabled.has(n)).length,
          schemas: state2.catalog,
          maxChars: cfg.loadMaxChars,
        })
      },
    })
    for (const definition of definitions) {
      try {
        agent.ctx.tools.register(definition)
      } catch (error) {
        warn('failed to register ' + definition.name + ': ' + describe(error))
      }
    }
  }

  /** 建状态（幂等）。 */
  const ensureState = (agent) => {
    if (agent === undefined || agent === null) return undefined
    const existing = states.get(agent)
    if (existing !== undefined) return existing
    if (agent.ctx?.tools === undefined) return undefined
    const state = {
      agent,
      /** 已揭示的名字（单调只增）。 */
      enabled: new Set(),
      /** 上次同步得到的延迟组（保持顺序，掩码字节稳定）。 */
      deferred: [],
      /** 当前 deny 列表。 */
      deny: [],
      /** 未上掩码时的完整视图：name → schema。 */
      catalog: new Map(),
      disposeMask: undefined,
    }
    states.set(agent, state)
    try {
      agent.ctx.effect(() => () => {
        states.delete(agent)
        lift(state)
      }, LABEL + '.mask')
    } catch (error) {
      warn('failed to install agent effect: ' + describe(error))
    }
    registerTools(agent, state)
    return state
  }

  /**
   * 同步一个 agent 的掩码。**必须同步执行**（内部不许 await）：
   * 先 lift 再读全量视图，中间不留任何可观测窗口。
   * @param {any} agent 目标 agent。
   * @param {readonly unknown[]|undefined} requested tool_load 的请求名单。
   * @returns {{state: any, plan: any}|undefined}
   */
  const sync = (agent, requested) => {
    // 重入：register()/lift()/restrict() 都会同步 emit 'tools/change'，
    // 护栏必须在 ensureState() 之前亮起，否则注册发现工具那次 emit 会立刻
    // 递归回来把掩码算两遍。
    if (syncing) {
      const current = states.get(agent)
      return current === undefined ? undefined : { state: current, plan: current.lastPlan }
    }
    syncing = true
    try {
      const state = ensureState(agent)
      if (state === undefined) return undefined
      lift(state)
      let schemas = []
      try {
        schemas = tools.schemas(agent) ?? []
      } catch (error) {
        warn('tool view read failed: ' + describe(error))
        return { state, plan: state.lastPlan }
      }
      const catalog = new Map()
      for (const schema of schemas) if (schema?.name) catalog.set(schema.name, schema)
      state.catalog = catalog
      state.deferred = selectDeferred(catalog.keys(), { defer: cfg.defer, protect: cfg.protect })
      let plan = state.lastPlan
      if (requested !== undefined) {
        plan = planReveal({ requested, deferred: state.deferred, enabled: state.enabled })
        state.enabled = new Set(plan.enabledNext)
        state.lastPlan = plan
      }
      const deny = state.deferred.filter(toolName => !state.enabled.has(toolName))
      state.deny = deny
      if (deny.length > 0) {
        try {
          state.disposeMask = agent.ctx.tools.restrict({ deny })
        } catch (error) {
          // 失败即整体退让：宁可全部可见，也不留下半个掩码。
          state.disposeMask = undefined
          warn('restrict() refused, leaving tools unmasked: ' + describe(error))
        }
      }
      return { state, plan }
    } finally {
      syncing = false
    }
  }

  ctx.on('agent/created', (payload) => {
    try { sync(payload?.agent) } catch (error) { warn('agent/created sync failed: ' + describe(error)) }
  })

  ctx.on('tools/change', () => {
    if (syncing) return
    try {
      for (const agent of [...states.keys()]) sync(agent)
    } catch (error) {
      warn('tools/change resync failed: ' + describe(error))
    }
  })
}

/**
 * 插件入口。
 * @param {any} ctx cordis 上下文。
 * @param {unknown} config 插件配置。
 */
export function apply(ctx, config = {}) {
  const cfg = normalizeConfig(config)
  if (!cfg.enabled) {
    try { ctx.logger?.info?.('[' + LABEL + '] disabled by config (enabled: false) — no masking, no tools registered') } catch { /* ignore */ }
    return
  }
  try {
    ctx.inject(['tools'], (toolsCtx) => {
      try {
        mount(toolsCtx, cfg)
      } catch (error) {
        try { toolsCtx.logger?.warn?.('[' + LABEL + '] mount failed: ' + (error instanceof Error ? error.message : String(error))) } catch { /* ignore */ }
      }
    })
  } catch (error) {
    try { ctx.logger?.warn?.('[' + LABEL + '] inject failed: ' + (error instanceof Error ? error.message : String(error))) } catch { /* ignore */ }
  }
}

export { DEFAULT_CONFIG, TOOL_LOAD_NAME, TOOL_SEARCH_NAME, normalizeConfig }
