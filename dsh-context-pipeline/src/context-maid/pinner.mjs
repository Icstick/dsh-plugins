import { createHash, randomUUID } from 'node:crypto'
import { resolveService } from './resolve-service.mjs'

// src/pinner.mjs — 钉扎段：收集「必须保留」事实，注入摘要指令（软保护，M3）。
//
// spike 结论（2026-09-03）：官方压缩从头部压连续段，中段 PIN 无法硬性排除
// （会破坏连续范围与事务语义）。M3 v1 采用软保护：
//   - summarize 前把 PIN 事实作为一条 plugin user message 注入被压区域重放，
//     摘要模型看到「必须保留事实」清单 → checkpoint 覆盖其语义
//   - PIN 来源：ACP 高 authority observation（可选服务）/ work_state goal（可选）/
//     用户显式 pin.extra 清单
// 硬保护（压缩范围排除 PIN 段）留作已知限制与未来工作。


/** WC scopeIdForCwd 同语义派生（2026-09-07 P0-1：对齐 sha256(cwd 小写) 前 12 位，勿 import WC 内部） */
export function scopeIdForCwd(cwd) {
  if (!cwd || typeof cwd !== 'string') return 'user-global'
  return 'ws:' + createHash('sha256').update(cwd.toLowerCase(), 'utf8').digest('hex').slice(0, 12)
}

/** PIN 权威白名单（2026-09-07 P0-1：本地二次防御，服务端 authorities 过滤之外的兜底） */
const PIN_AUTHORITIES = new Set(['user_explicit', 'user_correction', 'system_policy'])

/** 收集 PIN 事实文本（确定性；服务缺失自动跳过，不制造硬依赖）。 */
export async function collectPinnedFacts(ctx, opts = {}) {
  const facts = []
  const seen = new Set()
  // 2026-11-13：诊断出口。传 opts.diag 时把「每条来源解析到没有 / 命中几条 / 为什么是 0」
  // 写回该对象——折叠后约束校验据此落审计，不再静默跳过。
  const diag = opts.diag && typeof opts.diag === 'object' ? opts.diag : {}

  const push = (text) => {
    const t = String(text ?? '').trim()
    if (t && !seen.has(t)) { seen.add(t); facts.push(t) }
  }

  // 1) ACP 高 authority observation（user_explicit / user_correction / system_policy）
  // P0-1（2026-09-07 审计）：旧实现调 acp.query——ACP 0.2.0 无此方法，typeof 守卫静默跳过，
  // PIN 高权威源从未生效（golden CM5 用 mock acp.query 掩盖）。正解 = acp.queryObservations。
  // P0-2（2026-11-13 实测）：光有 get 不够。真实折叠 #534 里 get 解析不到 acp，
  // 账本中 1091 条 pin-eligible observation 一条没进 PIN，且全程无日志。改两路兜底。
  const acpDiag = (diag.acp = { via: null })
  try {
    const r = resolveService(ctx, 'acp', (svc) => typeof svc.queryObservations === 'function')
    acpDiag.via = r.via
    if (!r.svc) acpDiag.tried = r.tried
    else {
      const hits = await r.svc.queryObservations({
        scopeId: opts.scopeId ?? 'user-global',
        state: 'active',
        authorities: ['user_explicit', 'user_correction', 'system_policy'],
        limit: 15,
      })
      const items = Array.isArray(hits?.items) ? hits.items : []
      acpDiag.items = items.length
      const before = facts.length
      for (const h of items) {
        const authority = h?.authority ?? ''
        if (!PIN_AUTHORITIES.has(authority)) continue
        const content = String(h?.text ?? '').trim()
        if (content && content.length <= 500) push('[ACP ' + authority + '] ' + content)
      }
      acpDiag.kept = facts.length - before
    }
  } catch (err) { acpDiag.error = err instanceof Error ? err.message : String(err) }

  // 2) work-continuity 当前 goal（可选服务 ctx.work）
  const workDiag = (diag.work = { via: null })
  try {
    const cwd = opts.cwd ?? ''
    const r = resolveService(ctx, 'work', (svc) => typeof svc.get === 'function')
    workDiag.via = r.via
    if (!r.svc) workDiag.tried = r.tried
    else if (!cwd) workDiag.note = 'no-cwd'
    else {
      // P0-1（2026-09-07）：scopeId = ws:+sha256(cwd) 前 12 位（原始 cwd 永不命中）
      const st = r.svc.get(scopeIdForCwd(cwd))
      workDiag.hasGoal = !!(st && typeof st.goal === 'string' && st.goal.trim())
      if (workDiag.hasGoal) push('[goal] ' + st.goal.trim())
    }
  } catch (err) { workDiag.error = err instanceof Error ? err.message : String(err) }

  // 3) 用户显式钉扎清单
  const extra = Array.isArray(opts.extra) ? opts.extra : []
  diag.extra = extra.length
  for (const e of extra) push('[user-pinned] ' + e)

  diag.total = facts.length
  return facts
}

/**
 * 把 PIN 收集诊断渲染成一行（写进审计 summary）。
 * 为什么要它：「为什么一条都没发出去」必须在审计表里可读——服务没解析到、
 * 解析到但 0 条、有数据但被 authority/长度过滤掉，是三种不同的病。
 * @param {object} diag - collectPinnedFacts 写入的诊断对象
 * @returns {string}
 */
export function describePinDiag(diag) {
  if (!diag || typeof diag !== 'object') return '无诊断'
  const one = (label, d) => {
    if (!d) return label + ':未尝试'
    if (d.error) return label + ':出错(' + d.error + ')'
    if (!d.via) return label + ':未解析[' + (Array.isArray(d.tried) ? d.tried.join(' | ') : '?') + ']'
    let s = label + '[' + d.via + ']'
    if (d.note) s += ' 跳过(' + d.note + ')'
    if (typeof d.items === 'number') s += ' 命中' + d.items
    if (typeof d.kept === 'number') s += ' 入列' + d.kept
    if (typeof d.hasGoal === 'boolean') s += d.hasGoal ? ' 有goal' : ' 无goal'
    return s
  }
  const parts = [one('acp', diag.acp), one('work', diag.work)]
  if (typeof diag.extra === 'number') parts.push('extra=' + diag.extra)
  if (typeof diag.total === 'number') parts.push('合计=' + diag.total)
  return parts.join(' · ')
}

/** PIN 指令预算（B10，2026-09-08 拍板：≤600 token ≈ 1800 字符 @3 chars/token）。
 *  超出按收集顺序截断（收集顺序已按 authority 优先级稳定排序：
 *  user_explicit/correction > system_policy > goal > extra），整条丢弃保语义完整，
 *  追加 [+N more] 计数标注。 */
export const PIN_BUDGET_CHARS = 1800

/**
 * 渲染成给摘要模型的 PIN 指令段（插在被压区域与官方压缩指令之间）。
 *
 * 2026-09-25（折叠后约束校验）：除了 text，还必须外露 kept/omitted 这两个**注入记账**数。
 * 旧实现只返回 text，预算截断信息在调用侧不可见——于是被截断（从未发给模型）的事实
 * 也被拿去抽锚点、算进 missed，**我们自己的截断被记成了模型犯错**，命中率被系统性低估。
 * @param {string[]} facts
 * @param {number} [budget]
 * @returns {{text: string, kept: number, omitted: number, budget: number}}
 */
export function planPinInstruction(facts, budget = PIN_BUDGET_CHARS) {
  const list = Array.isArray(facts) ? facts : []
  if (list.length === 0) return { text: '', kept: 0, omitted: 0, budget }
  const keptLines = []
  let total = 0
  for (const f of list) {
    const item = '- ' + f
    if (total + item.length > budget) break
    keptLines.push(item)
    total += item.length
  }
  const omitted = list.length - keptLines.length
  const lines = omitted > 0
    ? keptLines.concat(['- [+' + omitted + ' more facts omitted — PIN 预算 ' + budget + ' chars]'])
    : keptLines
  const text = [
    '',
    '[context-maid pin] The following facts are pinned by the user or carry high authority. '
      + 'They MUST be reflected in the checkpoint summary (preserve their meaning and key details):',
    ...lines,
  ].join(String.fromCharCode(10))
  return { text, kept: keptLines.length, omitted, budget }
}

/** 渲染成 PIN 指令段（planPinInstruction 的薄封装；保留原签名与返回文本）。 */
export function buildPinInstruction(facts, budget = PIN_BUDGET_CHARS) {
  return planPinInstruction(facts, budget).text
}

/** 构造 PIN 注入消息；生产者归属保留，且不声明未定义的 form。 */
export function pinPluginMessage(text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'plugin:dsh-context-maid' },
  }
}

export default { collectPinnedFacts, describePinDiag, planPinInstruction, buildPinInstruction, pinPluginMessage }
