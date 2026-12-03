/**
 * 纯函数层：把「现在」与「work_state」拼成一小块状态文本。零依赖、可单测。
 * 规矩：块头必须写明这是 harness 记的，不是她说的（否则会被当成她的话）。
 * @module dsh-persona-state/state
 */

const WEEK = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"]

/** 一天里的时段（她要的是"现在大概什么时候"，不是精确到秒）。 */
export function periodOf(d) {
  const h = d.getHours()
  if (h < 5) return "深夜"
  if (h < 11) return "上午"
  if (h < 13) return "中午"
  if (h < 18) return "下午"
  if (h < 23) return "晚上"
  return "深夜"
}

/** 本地时间戳：2026-09-27 13:33 周六 下午 */
export function localStamp(d) {
  const p = (n) => String(n).padStart(2, "0")
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate())
    + " " + p(d.getHours()) + ":" + p(d.getMinutes())
    + " " + WEEK[d.getDay()] + " " + periodOf(d)
}

/**
 * 组装状态块。work 为 null / {ok:false} 时只出时间，并标注读不到——不编。
 * @param {{now?: Date, work?: object|null, maxChars?: number, header?: string}} input
 * @returns {string} 状态块（可能为空串）
 */
export function buildStateText(input = {}) {
  const now = input.now instanceof Date ? input.now : new Date()
  const maxChars = Number.isFinite(input.maxChars) ? input.maxChars : 400
  const header = typeof input.header === "string" && input.header ? input.header : "运行状态（harness 记的，不是她说的）"
  const work = input.work
  const lines = [header]
  lines.push("· 现在：" + localStamp(now))
  if (work && work.ok) {
    const bits = []
    if (work.status) bits.push("状态 " + work.status)
    if (work.focus) bits.push("焦点「" + work.focus + "」")
    if (work.nextCount > 0) bits.push("未完成 " + work.nextCount + " 条")
    if (work.unresolvedCount > 0) bits.push("未决 " + work.unresolvedCount + " 条")
    if (bits.length) lines.push("· 进度：" + bits.join("｜"))
    if (work.nextTop) lines.push("· 待办首条：" + work.nextTop)
  } else {
    lines.push("· 进度：读不到 work_state（未接或未装）")
  }
  let out = lines.join("\n")
  if (out.length > maxChars) out = out.slice(0, Math.max(0, maxChars - 1)) + "…"
  return out
}

/** 把 work_state 的一行原始数据归一成上面要的形状。容错：字段非 JSON 就原样当字符串。 */
export function normalizeWorkRow(row) {
  if (!row) return { ok: false }
  const parseList = (v) => {
    if (v === null || v === undefined || v === "") return []
    if (Array.isArray(v)) return v
    try { const a = JSON.parse(v); return Array.isArray(a) ? a : [a] } catch { return [String(v)] }
  }
  const next = parseList(row.next_steps)
  const unresolved = parseList(row.unresolved)
  const textOf = (x) => {
    if (x === null || x === undefined) return ""
    if (typeof x === "string") return x
    return String(x.text ?? x.content ?? x.title ?? x.deliverable ?? "")
  }
  return {
    ok: true,
    status: row.status ? String(row.status) : "",
    focus: row.focus ? String(row.focus).slice(0, 40).replace(/[；;]\s*$/, "") : "",
    nextCount: next.length,
    unresolvedCount: unresolved.length,
    nextTop: textOf(next[0]).slice(0, 80),
  }
}

/** 只保留"有内容"的块；空串 / 纯空白返回 ""，让调用方直接跳过。 */
export function orEmpty(text) {
  return typeof text === "string" && text.trim() !== "" ? text : ""
}