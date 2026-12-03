// src/resolve-service.mjs — 可选服务的两路解析（2026-11-13 实证修复）
//
// 为什么需要这份东西：cordis 里 ctx.get(name) 与 ctx[name] 两条路**并不等价**。
// 2026-11-13 实测（A 机，真实折叠 #534）：
//   - archiver 走「get → property」两路兜底 → 归档成功（ACP 里拿到 ev_fa2756…）
//   - pinner 只走 get → 一条 PIN 事实都没收到
// 而账本里 user-global 有 1091 条 pin-eligible observation（914 user_explicit
// + 177 user_correction）。结果是折叠后的「不可丢约束校验」整条链路静默跳过：
// 六周以来第一次出现「有 fold、没有 pin」，而且没有任何日志。
//
// 纪律：解析失败不许吞。返回 tried 明细，调用方把它写进审计行——
// 「没发出去」和「模型丢了」是两种完全不同的故障，混在一起就永远修不好。

const errMsg = (err) => (err instanceof Error ? err.message : String(err))

/**
 * 解析一个可选服务：先 ctx.get(name)，再 ctx[name]。
 * @param {object} ctx - cordis Context
 * @param {string} name - 服务名（'acp' / 'work' / 'toolResultPruner' …）
 * @param {(svc: any) => boolean} [probe] - 形态判据；不满足视为未解析（防止拿到同名但形状不对的对象）
 * @returns {{svc: any, via: ('get'|'property'|null), tried: string[]}}
 */
export function resolveService(ctx, name, probe = null) {
  const tried = []
  if (!ctx) return { svc: undefined, via: null, tried: ['no-ctx'] }
  const accept = (s) => (s && (typeof probe !== 'function' || probe(s)) ? s : undefined)

  try {
    const raw = typeof ctx.get === 'function' ? ctx.get(name) : undefined
    const ok = accept(raw)
    if (ok) return { svc: ok, via: 'get', tried }
    tried.push('get:' + (raw ? 'shape' : 'absent'))
  } catch (err) { tried.push('get:' + errMsg(err)) }

  try {
    const raw = ctx[name]
    const ok = accept(raw)
    if (ok) return { svc: ok, via: 'property', tried }
    tried.push('property:' + (raw ? 'shape' : 'absent'))
  } catch (err) { tried.push('property:' + errMsg(err)) }

  return { svc: undefined, via: null, tried }
}

export default { resolveService }
