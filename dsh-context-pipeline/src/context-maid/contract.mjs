// src/contract.mjs —— B19 R3：契约指纹（官方包形状自检）
//
// 为什么要有这一层：maid 是**继承**官方实现再接管的。官方的类一旦改名/挪走一个方法，
// 我们的覆写会在运行时才炸——而且是炸在某个真实会话的折叠里，不是启动时。
// 2026-09/10 两次静默失效都是这个形状：loader 吞掉 import 异常，全程零告警（B19 的动机）。
//
// 判据：**只钉我们真正依赖的行为**（覆写后要调 super 的方法、以及瘦身入口）。
// 钉多了就等于长期半瘫：官方随便加个方法我们都紧张，那是错的紧张。
//
// 失败语义（fail-degraded，不是 fail-open 也不是 fail-closed）：
//   契约不过 → 拒绝接管那一层（compaction 或 pruner），另一层照常；
//   同时把「缺什么」写成审计与 /context-maid status 的一等公民。
//   不接管 ≠ 静默：降级本身必须可见。

/**
 * maid 覆写并依赖 super 的引擎方法。少一个都可能让对应路径在运行时抛。
 * 依据（src/engine.mjs 里的 super. 调用）：
 *   compactIfNeeded / compactRegion / compactNow / summarize
 */
export const ENGINE_CONTRACT = ['compactIfNeeded', 'compactRegion', 'compactNow', 'summarize']

/** maid 覆写并依赖 super 的瘦身入口（src/slimmer.mjs 的 super.pruneSession）。 */
export const PRUNER_CONTRACT = ['pruneSession']

/**
 * 检查一个类（或其原型）上缺哪些方法。
 * @param {object|Function} target - 类、实例或原型对象
 * @param {string[]} required
 * @returns {{ok: boolean, checked: number, missing: string[]}}
 */
export function checkContract(target, required) {
  const list = Array.isArray(required) ? required : []
  const missing = []
  let proto = target
  if (typeof target === 'function') proto = target.prototype
  if (!proto || (typeof proto !== 'object' && typeof proto !== 'function')) {
    return { ok: false, checked: list.length, missing: list.slice() }
  }
  for (const m of list) {
    if (typeof proto[m] !== 'function') missing.push(m)
  }
  return { ok: missing.length === 0, checked: list.length, missing }
}

/**
 * 一次算清两层的契约（方便日志/状态里一句话说清「哪层降级、缺什么」）。
 * @param {{engine?: object|Function, pruner?: object|Function}} bases
 * @returns {{ok: boolean, layers: Array<{layer: string, ok: boolean, checked: number, missing: string[]}>}}
 */
export function checkMaidContract(bases = {}) {
  const layers = []
  if (bases.engine !== undefined) {
    layers.push({ layer: 'compaction', ...checkContract(bases.engine, ENGINE_CONTRACT) })
  }
  if (bases.pruner !== undefined) {
    layers.push({ layer: 'pruner', ...checkContract(bases.pruner, PRUNER_CONTRACT) })
  }
  return { ok: layers.every((l) => l.ok), layers }
}

/**
 * 由契约结论推出「哪层不注册」。抽成纯函数是为了能单测分支——
 * 装不装配是安全相关的判断，不该只活在 apply 的 if 里。
 * @param {{ok: boolean, layers: Array<{layer: string, ok: boolean, missing: string[]}>}} contract
 * @returns {{engineBlocked: boolean, prunerBlocked: boolean, degraded: Array<object>, summary: string}}
 */
export function planRegistration(contract) {
  const layers = Array.isArray(contract?.layers) ? contract.layers : []
  const degraded = layers.filter((l) => !l.ok)
  return {
    engineBlocked: degraded.some((l) => l.layer === 'compaction'),
    prunerBlocked: degraded.some((l) => l.layer === 'pruner'),
    degraded,
    summary: degraded.length === 0
      ? 'ok'
      : degraded.map((l) => l.layer + ' 缺 ' + (l.missing.join('/') || '—')).join('；'),
  }
}

export default { ENGINE_CONTRACT, PRUNER_CONTRACT, checkContract, checkMaidContract, planRegistration }
