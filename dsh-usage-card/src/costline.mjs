/**
 * dsh-usage-card / 开销行（O1）—— 让模型看得见自己的开销。
 *
 * 为什么要有这一行：此前「这一步花了多少、上下文多满」只有侧栏卡片（给人看）和会话日志
 * （要手工解）里有。模型自己看不到，于是每一步的开销对它是不可观测的。数据本来就在本插件
 * 手里，缺的只是「把它送进模型视野」这一步。
 *
 * 注入机制（与 dsh-persona-state 同一条接缝，可用性已在本机实测）：
 *   ctx.systemPrompt.context({ name, order, text })
 * 其中 text 是 provider 函数，**每次组装重新求值**；结果是 loop 拥有的运行时快照（user 角色），
 * 也就是每步开头那段 Current runtime context。那一块里的「运行状态（harness 记的…）」
 * 就是同一个机制渲染出来的 —— 所以这不是新开一条路，是往既有快照里加一行。
 *
 * 三条铁律（与本插件其余部分同源）：
 *   1. fail-open：任何一处取不到都只降级 —— 整行不出现，或显式写「(取不到)」，绝不抛、绝不阻断回合；
 *   2. 零额外 API 调用：只读投影 / 账本 / 价表，一个网络请求都不发；
 *   3. 不撒谎：「还没有用量」与「读不到」是两回事 —— 前者不出声，后者写「(取不到)」。
 *
 * 口径（写死在注释里，避免以后被误读）：
 *   - 本会话累计：buildPayload 的 cost.totalUsd，与侧栏卡片同源，含按轮账本；
 *   - 上一步 cacheRead：**上一步**（最近一次已完成的请求）的缓存读取量，不是「本步」——
 *     本步的请求还没发出去，谁也不可能知道它要读多少缓存。取法 = 投影里的累计 cacheRead
 *     在两次组装之间的差，自愈、不依赖事件监听（插件后装也能立刻有数）；
 *   - 上下文：归因 / contextBreakdown 的 token 总量；配了 window 就换算成占窗口的百分比。
 *
 * @module dsh-usage-card/costline
 */

/** 行首标记：快照里一眼能认出来，也便于 grep。 */
export const COST_TAG = '[cost]'

/** 组件分隔符（全角竖线，与快照其余块的排版一致）。 */
export const SEP = ' ｜ '

/** 取不到时写的字面量（与数字 0 严格区分）。 */
export const UNAVAILABLE = '(取不到)'

/**
 * 金额格式化：两位小数；不足一分时才多给一位，再小就写「小于 0.001」。
 * 三条都比「四舍五入到 0.00」强 —— 那会把有效信息抹成零，读者会当成真的没花钱。
 * @param value - USD 金额
 * @returns 文本，或 null（不是有限数）
 */
export function fmtUsd(value) {
  if (!Number.isFinite(value)) return null
  if (value === 0) return '0.00'
  const two = value.toFixed(2)
  if (two !== '0.00') return two
  const three = value.toFixed(3)
  return three === '0.000' ? '<0.001' : three
}

/**
 * token 数缩写：小于 1000 直接给原数；小于 10k 给一位小数（9.5k）；其余取整（148k）。
 * @param n - token 数
 * @returns 文本，或 null（不是有限数 / 负数）
 */
export function fmtTokens(n) {
  if (!Number.isFinite(n) || n < 0) return null
  if (n < 1000) return String(Math.round(n))
  const k = n / 1000
  if (k < 10) return k.toFixed(1).replace(/\.0$/, '') + 'k'
  return Math.round(k) + 'k'
}

/**
 * 上下文一格：给了窗口就换算百分比，没给就照实给 token 数。
 *
 * 窗口从哪来（按优先级）：
 *   1. facts.window —— **实测**，来自 contextPressure 投影的 contextWindow，与同一投影的
 *      pressureTokens/projectedTokens 同口径（都是 provider 报的数），换算出的百分比才有意义；
 *   2. 配置 costLineWindow —— 人工指定，单位是**你正在看的那个数的单位**；
 *   3. 都没有 → 0 = 未知，照实给 token 数，**不猜**。
 *
 * 为什么不允许「估算分子 + 实测分母」混搭：本机 README 记着 provider/计量 ≈ 1.28，
 * 混搭会得到一个低报约 22% 的百分比。分子分母必须同口径 —— 这一条由 readCostFacts 保证。
 * @param tokens - 当前上下文的 token 数
 * @param window - 上下文窗口 token 数（0 / 非有限 = 未知）
 * @returns 文本，或 null
 */
export function fmtContext(tokens, window = 0) {
  const text = fmtTokens(tokens)
  if (text === null) return null
  if (Number.isFinite(window) && window > 0) return Math.round((tokens / window) * 100) + '%'
  return text
}

/**
 * 把事实拼成一行。缺哪段就不写哪段；全都没有时返回空串（整行不出现）。
 * @param facts - { usd, usdUnavailable, unpriced, stepCacheRead, contextTokens, hardFail }
 * @param options - { window } 上下文窗口（0 = 未知）
 * @returns 一行文本；空串 = 不加任何东西
 */
export function formatCostLine(facts, { window = 0 } = {}) {
  if (facts == null || typeof facts !== 'object') return ''
  const parts = []

  const usd = fmtUsd(facts.usd)
  if (usd !== null) parts.push('本会话累计 ' + usd + ' USD' + (facts.unpriced === true ? '（部分未定价）' : ''))
  else if (facts.usdUnavailable === true) parts.push('本会话累计 ' + UNAVAILABLE)

  const step = fmtTokens(facts.stepCacheRead)
  if (step !== null && facts.stepCacheRead > 0) parts.push('上一步 cacheRead ' + step)

  const context = fmtContext(facts.contextTokens, window)
  if (context !== null) parts.push('上下文 ' + context)

  if (parts.length === 0) return facts.hardFail === true ? COST_TAG + ' ' + UNAVAILABLE : ''
  return COST_TAG + ' ' + parts.join(SEP)
}

/**
 * 「上一步」增量跟踪器：按会话记累计 cacheRead 的基线，两次组装之差就是上一步读了多少缓存。
 *
 * 三条边界都是实打实会遇到的，不是防御性编程：
 *   - 第一次见到某会话 → 没有基线，返回 null（不拿累计值冒充「上一步」）；
 *   - 同一步里 provider 被求值两次（重试 / 多段组装）→ 沿用上次的结论，不把增量算成 0；
 *   - 投影回退或会话重置（增量为负）→ 认作「不知道」，重置基线，绝不写负数。
 *
 * @param options - { max } 最多记多少个会话（超出按插入顺序丢最旧的）
 */
export function createStepDelta({ max = 200 } = {}) {
  const seen = new Map()
  const remember = (id, entry) => {
    if (!seen.has(id) && seen.size >= max) {
      const oldest = seen.keys().next().value
      if (oldest !== undefined) seen.delete(oldest)
    }
    seen.set(id, entry)
  }
  return {
    /**
     * @param sessionId - 会话 id
     * @param cumulative - 该会话的累计 cacheRead token 数
     * @returns 增量（非负整数）或 null（不知道）
     */
    note(sessionId, cumulative) {
      if (typeof sessionId !== 'string' || sessionId === '') return null
      if (!Number.isFinite(cumulative) || cumulative < 0) return null
      const prev = seen.get(sessionId)
      if (prev === undefined) { remember(sessionId, { base: cumulative, delta: null }); return null }
      if (cumulative === prev.base) return prev.delta
      const delta = cumulative - prev.base
      if (delta < 0) { remember(sessionId, { base: cumulative, delta: null }); return null }
      remember(sessionId, { base: cumulative, delta })
      return delta
    },
    /** 当前记住的会话数（测试与观测用）。 */
    size: () => seen.size,
  }
}

/** 从会话对象上取 id（agent.session 与裸 session 两种形态都见过）。 */
export function sessionIdOf(session) {
  const id = session?.header?.id ?? session?.id
  return typeof id === 'string' ? id : ''
}

/**
 * 从组装上下文里取「本次组装属于哪个会话」。
 *
 * dsh-system-prompt 的类型说明：AssembleContext 由 dsh-agent 合并声明 agent?: Agent，
 * 且「绝不能在没有 scope 时设置」—— 所以 provider **必须容忍字段缺席**（裸 assemble() 就是空上下文）。
 * 这里只做读取，任何异形输入都返回 null（= 这一行不出现），不抛。
 * @param assembleContext - 组装上下文
 * @returns 会话对象或 null
 */
export function sessionOf(assembleContext) {
  try {
    const agent = assembleContext?.agent
    const direct = agent?.session
    if (direct != null && sessionIdOf(direct) !== '') return direct
  } catch { /* 代理对象上取属性可能抛 —— 当作取不到 */ }
  return null
}

/**
 * 解析这次求值该用哪个窗口：实测（facts.window）优先，其次配置。
 * window 允许传函数（每次求值重读配置），也允许传数（注册时定死）。
 * @returns 窗口 token 数；0 = 未知
 */
export function resolveWindow(facts, window) {
  const measured = Number(facts?.window)
  if (Number.isFinite(measured) && measured > 0) return measured
  const configured = typeof window === 'function' ? window(facts) : window
  const value = Number(configured)
  return Number.isFinite(value) && value > 0 ? value : 0
}

/** 错误信息压成一行（不给宿主塞栈）。 */
function describe(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 降级日志：宿主没有 logger 也不能因此抛。 */
function warn(log, message) {
  if (typeof log !== 'function') return
  try { log(message) } catch { /* 日志不可用就只当无事发生 */ }
}

/**
 * 造一个开销行 provider。
 *
 * @param options.readFacts - (session) => 事实对象 | null。返回 null = 还没有用量（不出声）；
 *                            返回 { hardFail: true } = 读不到（写「(取不到)」）；可以抛，会被兜住。
 * @param options.window - 上下文窗口 token 数（0 = 未知）
 * @param options.log - (message) => void 降级日志
 * @param options.trace - (line) => void 飞行记录（内容变化时才会被调）
 * @returns (assembleContext) => string —— **永不抛**，最坏返回空串
 */
export function createCostLine({ readFacts, window = 0, log, trace } = {}) {
  const delta = createStepDelta()

  const render = (assembleContext) => {
    try {
      const session = sessionOf(assembleContext)
      if (session == null) return ''
      let facts
      try {
        facts = typeof readFacts === 'function' ? readFacts(session) : null
      } catch (error) {
        warn(log, 'readFacts degraded: ' + describe(error))
        facts = { hardFail: true }
      }
      if (facts == null) return ''
      if (facts.hardFail === true) return COST_TAG + ' ' + UNAVAILABLE
      const step = delta.note(sessionIdOf(session), facts.cacheReadTotal)
      const line = formatCostLine({ ...facts, stepCacheRead: step }, { window: resolveWindow(facts, window) })
      if (line !== '') { try { trace?.(line) } catch { /* 记录失败不影响回合 */ } }
      return line
    } catch (error) {
      // 最外层兜底：provider 抛出去会污染整次组装，代价远大于少一行。
      warn(log, 'cost line degraded: ' + describe(error))
      return ''
    }
  }

  render.stepDelta = delta
  return render
}
