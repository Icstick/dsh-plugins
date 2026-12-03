// src/deref.mjs — MAID-B20 M2 剩余：回取指针的 deref 记账（纯函数、零依赖）
//
// 为什么需要：折叠时我们往摘要里写「区间指针」（{sessionId,start,end}），
// 但从来没有测过模型有没有真的顺着它回取。Manus 的 restorable 原则说得很直白：
// **从没被解引用过的指针是装饰，不是承诺。**
//
// 观测点（2026-11-16 取证，非推测）：
//   · 官方事件模型里没有 'tool/call' 事件。工具调用嵌在 assistant/message 的
//     content blocks 里（block.type === 'tool-call'，字段 {id,name,arguments}，
//     arguments 是 JSON 字符串）——见 sweeper.mjs 开头同一处取证。
//   · 会话回读只有两条路：session_event_read（按 seq 读）与 session_event_search
//     （按词 + seq 区间搜）。所以「模型回取指针」= 一次针对该区间的这类调用。
//
// 口径纪律（这三条决定了这个指标有没有用）：
//   · 只认能定位到区间的调用。session_search / session_trace 跨会话按词搜，
//     命中同一句话的另一个副本也是可能的——记成 deref 就是假阳性，不记。
//   · 无边界的 session_event_search（不给 seq_from/seq_to）单列为
//     'search-unbounded'，**不并入主计数**：它覆盖全会话，证明力弱。
//   · 指针没区间（compactNow 的降级槽位 start/end 为 null）时一律不匹配，
//     不把「只指会话」的指针算成被回取过。
//   · 判不出来就返回 null，不猜。

/** 能定位到折叠区间的回取工具（归一化后的名字） */
export const DEREF_TOOLS = ['session_event_read', 'session_event_search']

const DEREF_TOOL_SET = new Set(DEREF_TOOLS)

/**
 * 工具名归一化：去掉命名空间前缀（`tools.session_event_read` / `mcp__x__y`）。
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeToolName(raw) {
  const s = String(raw ?? '').trim()
  if (!s) return ''
  const parts = s.split(/__|\./)
  const last = parts[parts.length - 1] ?? ''
  return last.trim()
}

/**
 * 解析 tool-call 的参数（真实形状是 JSON 字符串，测试里也允许直接给对象）。
 * @param {unknown} raw
 * @returns {Record<string, any>}
 */
export function parseToolArgs(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw
  if (typeof raw !== 'string' || !raw.trim()) return {}
  try {
    const v = JSON.parse(raw)
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch { return {} }
}

/**
 * 从审计行的 range（"start:end"）还原指针。不可解析或区间非法时返回 null。
 * @param {unknown} range
 * @param {string} [sessionId]
 * @returns {{sessionId: string, start: number, end: number}|null}
 */
export function pointerFromRange(range, sessionId = '') {
  const m = /^(\d+):(\d+)$/.exec(String(range ?? '').trim())
  if (!m) return null
  const start = Number(m[1])
  const end = Number(m[2])
  if (!Number.isInteger(start) || !Number.isInteger(end)) return null
  if (start < 0 || end < start) return null
  return { sessionId: String(sessionId ?? ''), start, end }
}

/**
 * 从审计行里抽折叠指针。只认 op=fold 且 range 可解析的行。
 * @param {Array<object>} rows
 * @param {string} [sessionId] - 给了就只取该会话
 * @returns {Array<{sessionId: string, start: number, end: number}>}
 */
export function pointersFromFoldRows(rows, sessionId = '') {
  const out = []
  const seen = new Set()
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || String(r.op ?? '') !== 'fold') continue
    const sid = String(r.sessionId ?? r.session_id ?? sessionId ?? '')
    if (sessionId && sid !== String(sessionId)) continue
    const p = pointerFromRange(r.range, sid)
    if (!p) continue
    const key = p.sessionId + ':' + p.start + ':' + p.end
    if (seen.has(key)) continue
    seen.add(key)
    out.push(p)
  }
  return out
}

/** 从一条事件里取全部 tool-call block（不改动原事件） */
export function collectToolCalls(event) {
  const blocks = event?.data?.message?.content
  if (!Array.isArray(blocks)) return []
  return blocks.filter((b) => b && typeof b === 'object' && b.type === 'tool-call')
}

function seqInRange(pointer, seq) {
  const n = Number(seq)
  if (!Number.isInteger(n)) return false
  return n >= pointer.start && n <= pointer.end
}

function rangeOverlap(pointer, from, to) {
  const f = Number.isInteger(Number(from)) && from !== null && from !== '' ? Number(from) : null
  const t = Number.isInteger(Number(to)) && to !== null && to !== '' ? Number(to) : null
  if (f === null && t === null) return 'unbounded'
  if (f !== null && t !== null) return f <= pointer.end && t >= pointer.start
  if (f !== null) return f <= pointer.end
  return t >= pointer.start
}

/**
 * 判断一次 tool-call 是否回取了给定指针。
 *
 * @param {{name?: string, toolName?: string, arguments?: unknown, args?: unknown}} call
 * @param {{sessionId?: string, start: number, end: number}|null|undefined} pointer
 * @returns {{kind: 'read'|'search'|'search-unbounded', seq?: number, from?: number|null, to?: number|null}|null}
 */
export function matchDerefCall(call, pointer) {
  if (!pointer || typeof pointer !== 'object') return null
  if (!Number.isInteger(pointer.start) || !Number.isInteger(pointer.end)) return null
  const name = normalizeToolName(call?.name ?? call?.toolName)
  if (!DEREF_TOOL_SET.has(name)) return null
  const args = parseToolArgs(call?.arguments ?? call?.args)

  if (name === 'session_event_read') {
    const seq = args.seq ?? args.event_seq ?? args.eventSeq
    return seqInRange(pointer, seq) ? { kind: 'read', seq: Number(seq) } : null
  }

  const from = args.seq_from ?? args.seqFrom ?? null
  const to = args.seq_to ?? args.seqTo ?? null
  const overlap = rangeOverlap(pointer, from, to)
  if (overlap === null) return null
  if (overlap === 'unbounded') return { kind: 'search-unbounded', from: null, to: null }
  return overlap ? { kind: 'search', from: from === null || from === '' ? null : Number(from), to: to === null || to === '' ? null : Number(to) } : null
}

/**
 * 在一批 tool-call 里找第一个命中任一指针的调用。
 * @param {Array<object>} calls
 * @param {Array<{sessionId?: string, start: number, end: number}>} pointers
 * @returns {{pointer: object, hit: object, tool: string}|null}
 */
export function matchAnyDeref(calls, pointers) {
  const list = Array.isArray(calls) ? calls : []
  const ptrs = Array.isArray(pointers) ? pointers : []
  for (const call of list) {
    for (const pointer of ptrs) {
      const hit = matchDerefCall(call, pointer)
      if (hit) return { pointer, hit, tool: normalizeToolName(call?.name ?? call?.toolName) }
    }
  }
  return null
}

/** 指针的身份键（审计去重与 status 汇总共用） */
export function pointerKey(pointer) {
  if (!pointer || typeof pointer !== 'object') return ''
  return String(pointer.sessionId ?? '') + ':' + pointer.start + ':' + pointer.end
}

/**
 * 汇总「指针有没有被回取」——给 /context-maid status 用。
 *
 * 分母是**审计窗口里出现过的折叠指针**（按 sessionId:start:end 去重），
 * 分子是**至少被回取过一次**的那些。不是按次数算：同一个区间被读三次，
 * 只证明它有用，不证明另外两个也有用。
 *
 * @param {Array<object>} rows - audit.recent(N) 的行
 * @returns {{pointers: number, derefed: number, never: string[], derefRows: number, byKind: Record<string, number>}}
 */
export function summarizeDerefHistory(rows) {
  const list = Array.isArray(rows) ? rows : []
  const pointers = new Map()
  const hitKeys = new Set()
  const byKind = { read: 0, search: 0, 'search-unbounded': 0 }
  let derefRows = 0

  for (const r of list) {
    if (!r) continue
    if (r.op === 'fold') {
      const p = pointerFromRange(r.range, String(r.sessionId ?? ''))
      if (p) pointers.set(pointerKey(p), p)
      continue
    }
    if (r.op !== 'deref') continue
    derefRows += 1
    const p = pointerFromRange(r.range, String(r.sessionId ?? ''))
    if (p) hitKeys.add(pointerKey(p))
    let d = null
    try { d = JSON.parse(String(r.detail ?? '')) } catch { d = null }
    const kind = d?.hit?.kind
    if (typeof kind === 'string' && kind in byKind) byKind[kind] += 1
  }

  const never = [...pointers.keys()].filter((k) => !hitKeys.has(k))
  return {
    pointers: pointers.size,
    derefed: pointers.size - never.length,
    never,
    derefRows,
    byKind,
  }
}

/**
 * 装配 deref 记账：监听 assistant/message 里的 tool-call，命中折叠区间就写 op=deref。
 *
 * 只留痕，不改任何行为——「审计 first」的老纪律：记账失败不许阻断会话。
 *
 * @param {object} ctx - cordis ctx
 * @param {{enabled?: boolean, audit?: {append?: Function, recentFolds?: Function}, cacheTtlMs?: number}} [opts]
 */
export function registerDerefTracker(ctx, opts = {}) {
  const enabled = opts.enabled !== false
  const ttl = Number.isFinite(opts.cacheTtlMs) ? Number(opts.cacheTtlMs) : 60000
  const cache = new Map()
  // 两种接法都认：顶层 recentFolds(sid)，或直接给 audit（它有 recentFolds）。
  // 只认一种的话，接错的那一方会静默取不到指针、deref 恒为 0 —— 那是 MAID-B16
  // 的「看起来接上了其实没接上」同款坑，宁可多认一种。
  const recentFoldsOf = typeof opts.recentFolds === 'function'
    ? opts.recentFolds
    : (typeof opts.audit?.recentFolds === 'function' ? (sid) => opts.audit.recentFolds(sid, 10) : null)

  const pointersFor = (sid) => {
    const now = Date.now()
    const hit = cache.get(sid)
    if (hit && now - hit.at < ttl) return hit.pointers
    let rows = []
    try { rows = recentFoldsOf ? recentFoldsOf(sid) : [] } catch { rows = [] }
    const pointers = pointersFromFoldRows(rows, sid)
    cache.set(sid, { at: now, pointers })
    if (cache.size > 64) cache.delete(cache.keys().next().value)
    return pointers
  }

  ctx.on('session/event', (session, event) => {
    try {
      if (!enabled) return
      if (!event || event.type !== 'assistant/message') return
      const calls = collectToolCalls(event)
      if (!calls.length) return
      const sid = String(session?.id ?? '')
      if (!sid) return
      const pointers = pointersFor(sid)
      if (!pointers.length) return
      const m = matchAnyDeref(calls, pointers)
      if (!m) return
      opts.audit?.append?.({
        op: 'deref',
        sessionId: sid,
        range: m.pointer.start + ':' + m.pointer.end,
        unit: 'count',
        producer: 'dsh-context-maid',
        summary: '回取指针 ' + pointerKey(m.pointer) + '（' + m.hit.kind + '）via ' + m.tool,
        detail: JSON.stringify({
          pointer: { sessionId: m.pointer.sessionId, start: m.pointer.start, end: m.pointer.end },
          hit: m.hit,
          tool: m.tool,
        }),
      })
    } catch { /* 记账失败不阻断会话 */ }
  })
}

export default { DEREF_TOOLS, normalizeToolName, parseToolArgs, pointerFromRange, pointersFromFoldRows, collectToolCalls, matchDerefCall, matchAnyDeref, pointerKey, registerDerefTracker }
