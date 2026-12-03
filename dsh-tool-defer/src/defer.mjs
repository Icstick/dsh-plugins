/**
 * dsh-tool-defer —— 纯逻辑层。
 *
 * 这一层不 import 任何宿主 API（cordis / dsh-* 一概不引），因此：
 *   - 插件运行时零依赖，不依赖 profile 的 node_modules 安装状态；
 *   - 全部判定可被 node --test 直接单测。
 *
 * 语义坐标（G 调研结论，2026-09-25）：
 *   - DSH 的 deferLoading 管道已通（core/tools:1292 → system-prompt:558 → agent.ts:271），
 *     但 provider 序列化器直接拒绝（llm-deepseek/src/serialize.ts:87），
 *     且 DeepSeek 线上协议无 defer 字段 ⇒ 服务端延迟不可能，只能客户端隐藏（掩码）。
 *   - 掩码用 ctx.tools.restrict()，按 agent scope 生效、活读（core/tools/src/index.ts:1188-1229）。
 *   - 掩码集合变化会打断 prompt cache 前缀复用（core/tools/README.md:173,206）
 *     ⇒ 本插件的掩码是「静态优先」：一次会话内只在模型显式 tool_load 时收缩。
 *
 * @module dsh-tool-defer/defer
 */

/** 发现工具名（本插件在 agent scope 内注册，永不参与掩码）。 */
export const TOOL_SEARCH_NAME = 'tool_search'
/** 揭示工具名。 */
export const TOOL_LOAD_NAME = 'tool_load'

/**
 * 默认掩码清单（扁平字符串键，支持 `前缀*` 通配）。
 * 分组依据 = G 实测的可延迟组：MCP 两个服务器 + 浏览器扩展 + 网络扩展。
 * 默认**不掩**任何原生核心工具（read / run_code / pwsh / fs / todo …）。
 */
export const DEFAULT_DEFER = ['mcp__*', 'browser_*', 'web_*']

/**
 * 硬保护名单：无论配置怎么写都不会进入 deny。三条各有硬理由：
 *   - `run_code` —— core/tools/src/index.ts:1121 明令 restrict() 不得命名该保留传输，
 *     一旦进入 deny 列表 restrict() 直接抛错（插件随即 fail-open 整体不上掩码）。
 *   - `tool_search` / `tool_load` —— 注册在 agent scope **自己的层**，
 *     而 restrict() 只作用于继承面（index.ts:1214-1219）、且名字必须出现在
 *     restrictableNames 里（index.ts:1124-1128），自己的层不在其中。
 *     把发现工具写进 deny 同样会让 restrict() 抛错，从而把整个掩码废掉。
 */
export const ALWAYS_PROTECT = ['run_code', TOOL_SEARCH_NAME, TOOL_LOAD_NAME]

/** 默认配置。 */
export const DEFAULT_CONFIG = {
  /** 逃生开关：false = 本插件完全不干预（不注册工具、不挂监听、不加掩码）。 */
  enabled: true,
  /** 掩码清单（扁平键；`name` 精确匹配、`prefix*` 前缀通配、`*` 全匹配）。 */
  defer: [...DEFAULT_DEFER],
  /** 保护清单（同通配语法）；命中的名字永不被掩。 */
  protect: [TOOL_SEARCH_NAME, TOOL_LOAD_NAME],
  /** tool_search 默认返回条数上限。 */
  searchMaxResults: 5,
  /** tool_search 返回文本字符上限。 */
  searchMaxChars: 30000,
  /** tool_load 返回文本字符上限。 */
  loadMaxChars: 40000,
  /** 单条工具描述截断长度。 */
  descriptionMaxChars: 600,
}

const INT_LIMITS = {
  searchMaxResults: [1, 20],
  searchMaxChars: [2000, 200000],
  loadMaxChars: [2000, 400000],
  descriptionMaxChars: [80, 4000],
}

function clampInt(value, fallback, range) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const n = Math.trunc(value)
  if (n < range[0]) return range[0]
  if (n > range[1]) return range[1]
  return n
}

function stringList(value, fallback) {
  if (!Array.isArray(value)) return [...fallback]
  const out = []
  for (const item of value) {
    if (typeof item !== 'string') return [...fallback]
    const trimmed = item.trim()
    if (trimmed.length === 0) return [...fallback]
    out.push(trimmed)
  }
  return out
}

/**
 * 归一化外部配置，永不抛错：任何非法字段回落到默认值。
 * @param {unknown} raw 插件 config（可能缺失、可能部分字段）。
 * @returns {typeof DEFAULT_CONFIG} 完整配置。
 */
export function normalizeConfig(raw) {
  const src = raw !== null && typeof raw === 'object' ? raw : {}
  return {
    // 只有显式 false 才关；其它值（含 undefined）一律视为开。
    enabled: src.enabled === false ? false : true,
    defer: stringList(src.defer, DEFAULT_DEFER),
    protect: stringList(src.protect, DEFAULT_CONFIG.protect),
    searchMaxResults: clampInt(src.searchMaxResults, DEFAULT_CONFIG.searchMaxResults, INT_LIMITS.searchMaxResults),
    searchMaxChars: clampInt(src.searchMaxChars, DEFAULT_CONFIG.searchMaxChars, INT_LIMITS.searchMaxChars),
    loadMaxChars: clampInt(src.loadMaxChars, DEFAULT_CONFIG.loadMaxChars, INT_LIMITS.loadMaxChars),
    descriptionMaxChars: clampInt(src.descriptionMaxChars, DEFAULT_CONFIG.descriptionMaxChars, INT_LIMITS.descriptionMaxChars),
  }
}

/**
 * 单键匹配。语法：`*` 全匹配、`前缀*` 前缀匹配、其它精确匹配。
 * @param {string} name 工具名。
 * @param {string} pattern 配置键。
 * @returns {boolean}
 */
export function matchesPattern(name, pattern) {
  if (typeof name !== 'string' || name.length === 0) return false
  if (typeof pattern !== 'string' || pattern.length === 0) return false
  if (pattern === '*') return true
  if (pattern.endsWith('*')) return name.startsWith(pattern.slice(0, -1))
  return name === pattern
}

/**
 * 是否命中清单中任意一条。
 * @param {string} name 工具名。
 * @param {readonly string[]} patterns 配置键列表。
 * @returns {boolean}
 */
export function matchesAny(name, patterns) {
  for (const pattern of patterns) if (matchesPattern(name, pattern)) return true
  return false
}

/**
 * 计算当前视图里应当被掩掉的名字。
 *
 * 只做「名字 → 是否掩」的判定，不看注册层：
 * 调用方必须传入**未上掩码时的完整继承视图**（即先 lift 再读），
 * 否则已掩掉的名字不会出现在输入里，掩码会提前收敛。
 *
 * @param {Iterable<string>} names 可见工具名（完整视图）。
 * @param {{defer: readonly string[], protect: readonly string[]}} config 归一化后的配置。
 * @returns {string[]} 应当 deny 的名字（保持输入顺序，便于掩码字节稳定）。
 */
export function selectDeferred(names, config) {
  const defer = Array.isArray(config?.defer) ? config.defer : DEFAULT_DEFER
  const protect = Array.isArray(config?.protect) ? config.protect : DEFAULT_CONFIG.protect
  const out = []
  for (const name of names) {
    if (typeof name !== 'string' || name.length === 0) continue
    if (ALWAYS_PROTECT.includes(name)) continue
    if (matchesAny(name, protect)) continue
    if (matchesAny(name, defer)) out.push(name)
  }
  return out
}

/**
 * 计算一次 tool_load 的结果。
 *
 * 铁律：**只增不减**。enabled 单调增长，deny 单调收缩；
 * 重复请求、已启用请求、非延迟组请求都不改变任何集合。
 *
 * @param {{requested: readonly unknown[], deferred: readonly string[], enabled: Iterable<string>}} input
 * @returns {{newlyEnabled: string[], rejected: {name: string, reason: string}[], enabledNext: string[], denyNext: string[]}}
 */
export function planReveal(input) {
  const deferred = Array.isArray(input?.deferred) ? input.deferred : []
  const deferredSet = new Set(deferred)
  const enabledNext = new Set(input?.enabled ?? [])
  const newlyEnabled = []
  const rejected = []
  const seen = new Set()
  for (const raw of input?.requested ?? []) {
    const name = typeof raw === 'string' ? raw : String(raw)
    if (seen.has(name)) {
      rejected.push({ name, reason: 'duplicate-in-request' })
      continue
    }
    seen.add(name)
    if (!deferredSet.has(name)) {
      rejected.push({ name, reason: 'not-a-deferred-tool' })
      continue
    }
    if (enabledNext.has(name)) {
      rejected.push({ name, reason: 'already-enabled' })
      continue
    }
    enabledNext.add(name)
    newlyEnabled.push(name)
  }
  const denyNext = deferred.filter(name => !enabledNext.has(name))
  return { newlyEnabled, rejected, enabledNext: [...enabledNext], denyNext }
}

/** 截断长文本（尾部加省略标记，标记本身计入长度）。 */
export function clip(text, maxChars) {
  const value = typeof text === 'string' ? text : String(text ?? '')
  if (value.length <= maxChars) return value
  const marker = ' …[truncated]'
  // 预算比标记还短时不给标记，否则返回值会超过预算。
  if (maxChars <= marker.length) return value.slice(0, Math.max(0, maxChars))
  return value.slice(0, maxChars - marker.length) + marker
}

/**
 * 目录检索。空 query 返回 []（由调用方转成 index 模式）。
 * 打分：名字精确 20 / 名字子串 6 / 描述子串 2；全部词命中 +5。
 * @param {{name: string, description?: string}[]} entries 候选条目。
 * @param {string} query 查询串。
 * @param {number} limit 返回条数上限。
 * @returns {typeof entries} 排序后的命中。
 */
export function searchCatalog(entries, query, limit) {
  const text = typeof query === 'string' ? query.trim().toLowerCase() : ''
  if (text.length === 0) return []
  const terms = [...new Set(text.split(/\s+/u).filter(term => term.length > 0))]
  const scored = []
  for (const entry of entries) {
    const name = String(entry?.name ?? '').toLowerCase()
    const description = String(entry?.description ?? '').toLowerCase()
    let score = 0
    let matched = 0
    for (const term of terms) {
      if (name === term) { score += 20; matched += 1; continue }
      if (name.includes(term)) { score += 6; matched += 1; continue }
      if (description.includes(term)) { score += 2; matched += 1; continue }
    }
    if (matched === 0) continue
    if (matched === terms.length && terms.length > 1) score += 5
    scored.push({ name: entry.name, description: entry.description, parameters: entry.parameters, score })
  }
  scored.sort((a, b) => (b.score - a.score) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return scored.slice(0, Math.max(1, limit))
}

/**
 * index 模式文本：只列名字，不付 schema 成本。
 * @param {string[]} names 全部延迟工具名。
 * @param {number} maxChars 字符预算。
 * @returns {string}
 */
export function formatIndex(names, maxChars) {
  const head = '[tool-defer] '
    + names.length + ' deferred tools are hidden from your context (schema + name + SDK binding).'
    + ' Pass a query to get full schemas, then tool_load(names: [...]) to make them callable.\n'
  const lines = []
  for (const name of names) {
    const next = lines.concat(name).join('\n')
    if (head.length + next.length > maxChars - 40) {
      lines.push('…[+' + (names.length - lines.length) + ' more, raise searchMaxChars or pass a query]')
      break
    }
    lines.push(name)
  }
  return head + lines.join('\n')
}

/**
 * 渲染 tool_search 结果：名字 + 描述 + **完整 JSON schema**。
 *
 * 为什么必须回传完整 schema：PTC 模式下 run_code 的绑定表在程序启动时按
 * registry.schemas(exec.agent) 快照（core/tools/src/ptc.ts:684-692），
 * 「先发现后调用」在同一段程序里不可行；模型只有拿到 schema 才能在第二段程序里写对参数。
 *
 * @param {{query: string, hits: {name: string, description?: string, parameters?: unknown}[], deferredTotal: number, loadableTotal: number, maxChars: number, descriptionMaxChars: number}} options
 * @returns {{text: string, omitted: string[]}}
 */
export function formatSearchResult(options) {
  const hits = Array.isArray(options?.hits) ? options.hits : []
  const head = [
    '[tool-defer] query ' + JSON.stringify(String(options?.query ?? '')) + ' → '
      + hits.length + ' of ' + options.deferredTotal + ' deferred tools.',
    'Deferred tools are hidden (no name, no schema, no SDK binding) — calling one without loading it fails.',
    options.loadableTotal + ' are still loadable. Call tool_load(names: [...]) first:',
    'the reveal lands on your NEXT model step, because the run_code binding table is snapshotted per program.',
    'The parameter schemas below are complete and authoritative.',
  ].join('\n')
  const blocks = []
  const omitted = []
  let used = head.length
  for (const hit of hits) {
    const block = [
      '',
      '### ' + hit.name,
      'description: ' + clip(hit.description ?? '', options.descriptionMaxChars),
      'parameters:',
      JSON.stringify(hit.parameters ?? {}),
    ].join('\n')
    if (used + block.length > options.maxChars - 80) { omitted.push(hit.name); continue }
    used += block.length
    blocks.push(block)
  }
  const tail = omitted.length > 0
    ? '\n\n…[' + omitted.length + ' matching tool(s) omitted for budget: ' + omitted.join(', ')
      + ' — narrow the query or load one at a time]'
    : ''
  return { text: head + blocks.join('') + tail, omitted }
}

/**
 * 渲染 tool_load 结果：新启用的名字 + 完整 schema + 剩余延迟数。
 * @param {{newlyEnabled: string[], rejected: {name: string, reason: string}[], enabledAll: string[], remaining: number, schemas: Map<string, unknown>|Record<string, unknown>, maxChars: number}} options
 * @returns {string}
 */
export function formatLoadResult(options) {
  const newly = Array.isArray(options?.newlyEnabled) ? options.newlyEnabled : []
  const rejected = Array.isArray(options?.rejected) ? options.rejected : []
  const lookup = options?.schemas instanceof Map
    ? (name) => options.schemas.get(name)
    : (name) => options?.schemas?.[name]
  const lines = []
  if (newly.length > 0) {
    lines.push('[tool-defer] loaded ' + newly.length + ' tool(s): ' + newly.join(', '))
    lines.push('They enter your context and SDK bindings on your NEXT model step;'
      + ' do not call them in a program that is already running.')
  } else {
    lines.push('[tool-defer] nothing newly loaded.')
  }
  if (rejected.length > 0) {
    lines.push('Ignored: ' + rejected.map(item => item.name + ' (' + item.reason + ')').join(', ')
      + '. Use tool_search to get exact names.')
  }
  lines.push(options?.remaining + ' deferred tool(s) remain masked; '
    + (options?.enabledAll?.length ?? 0) + ' already revealed this session.')
  const blocks = []
  let used = lines.join('\n').length
  for (const name of newly) {
    const schema = lookup(name)
    const block = '\n### ' + name + '\nparameters:\n' + JSON.stringify(schema?.parameters ?? {})
    if (used + block.length > options.maxChars - 80) {
      lines.push('\n…[schema for ' + name + ' omitted for budget; call tool_search ' + JSON.stringify(name) + ']')
      continue
    }
    used += block.length
    blocks.push(block)
  }
  return lines.join('\n') + blocks.join('')
}

/** JSON 值的 UTF-8/字符成本（掩码收益核算用）。 */
export function jsonChars(value) {
  try {
    const text = JSON.stringify(value)
    return typeof text === 'string' ? text.length : 0
  } catch {
    return 0
  }
}
