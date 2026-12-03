// src/pointer-lint.mjs — MAID-B20 M2 后半：机械索引的指针 lint（纯函数、零依赖）
//
// 为什么需要：索引里现在只有「有哪些东西」，M2 要给每条指针加类型与可信度标记。
// 一个半截路径（"D:/DSH_workspace/my-plugins/dsh-context-maid/node_modules/…"）比没有更糟——
// 模型会照着一个取不回来的地址去读。所以写盘前先过一遍 lint：**结构上不可能的丢掉，
// 结构上可能但无法核实的保留并标记**。
//
// 明确不做的事（诚实边界）：
//   · 不 stat 路径判断"文件在不在"。折叠区间常常来自别的机器（B/W/C），
//     本机 stat 不到不等于指针坏——那会把正确指针误杀。要开只能显式开 lintStat。
//   · 不查 git 对象是否真实存在（同上：可能是别的仓库/别的机器）。
//   · 不判定"这个路径有没有用"——那是语义判断，不是 lint。
//
// 判据：**lint 只拦结构错误，不拦内容错误**；拦不动的记进 stats.unverified，不装成 ok。

/** 截断标记：这些字符出现就说明抽取物是半截的 */
const TRUNC_RE = /[\u2026]|\.{3,}$/
/** 文件指针的合法形态：非空、无空白、有分隔符或扩展名、长度合理 */
function fileIssue(p) {
  if (typeof p !== 'string') return 'not-string'
  const s = p.trim()
  if (s.length < 3) return 'too-short'
  if (s.length > 300) return 'too-long'
  if (/\s/.test(s)) return 'whitespace'
  if (TRUNC_RE.test(s)) return 'truncated'
  if (!/[\w-]\.\w+$/.test(s) && !s.includes('/')) return 'not-a-path'
  return null
}

function urlIssue(u) {
  try {
    const parsed = new URL(String(u))
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'bad-protocol'
    if (!parsed.hostname) return 'no-host'
    return null
  } catch {
    return 'unparsable'
  }
}

function idIssue(id) {
  const s = String(id ?? '')
  if (/^ev_[0-9a-f]{8,}$/.test(s)) return null
  if (/^session-[0-9a-f][0-9a-f-]{6,}$/.test(s)) return null
  if (/^arxiv:\d{4}\.\d{4,5}$/i.test(s)) return null
  if (/^#\d{2,6}$/.test(s)) return null
  return 'unknown-shape'
}

function commandIssue(c) {
  const s = String(c ?? '').trim()
  if (s.length < 3) return 'too-short'
  if (s.length > 220) return 'too-long'
  if ([...s].some((ch) => ch.codePointAt(0) < 32)) return 'control-char'
  return null
}

/**
 * 对 extractIndex 的产物做结构 lint。
 *
 * @param {{files: Array<[string, any]>, urls: string[], ids: string[], commands: string[]}} index
 * @param {{stat?: boolean, exists?: (p: string) => boolean}} [opts]
 *   stat=true 时对**绝对路径**额外做存在性检查（默认关：跨机折叠会误杀）
 * @returns {{index: object, stats: {checked:number, dropped:number, unverified:number}, issues: Array<{kind:string, value:string, reason:string}>}}
 */
export function lintIndex(index, opts = {}) {
  const issues = []
  let checked = 0
  let dropped = 0
  let unverified = 0
  const files = []
  const urls = []
  const ids = []
  const commands = []

  for (const entry of Array.isArray(index?.files) ? index.files : []) {
    const [p] = Array.isArray(entry) ? entry : [entry, {}]
    checked += 1
    const reason = fileIssue(p)
    if (reason) { dropped += 1; issues.push({ kind: 'file', value: String(p).slice(0, 120), reason }); continue }
    // 可选的存在性检查：只对绝对路径，且只标记不丢弃
    if (opts.stat === true && typeof opts.exists === 'function' && /^[A-Za-z]:[\\/]|^\//.test(p)) {
      try {
        if (!opts.exists(p)) unverified += 1
      } catch { unverified += 1 }
    }
    files.push(entry)
  }

  for (const u of Array.isArray(index?.urls) ? index.urls : []) {
    checked += 1
    const reason = urlIssue(u)
    if (reason) { dropped += 1; issues.push({ kind: 'url', value: String(u).slice(0, 120), reason }); continue }
    urls.push(u)
  }

  for (const id of Array.isArray(index?.ids) ? index.ids : []) {
    checked += 1
    const reason = idIssue(id)
    if (reason) { dropped += 1; issues.push({ kind: 'id', value: String(id).slice(0, 60), reason }); continue }
    ids.push(id)
  }

  for (const c of Array.isArray(index?.commands) ? index.commands : []) {
    checked += 1
    const reason = commandIssue(c)
    if (reason) { dropped += 1; issues.push({ kind: 'command', value: String(c).slice(0, 120), reason }); continue }
    commands.push(c)
  }

  return {
    index: { ...index, files, urls, ids, commands },
    stats: { checked, dropped, unverified },
    issues,
  }
}

/** 指针区间自检：seq 必须是整数且 start <= end；不过就降级成「只指会话」。 */
export function lintRegion(region) {
  if (!region || typeof region !== 'object') return null
  const start = Number(region.start)
  const end = Number(region.end)
  if (!Number.isInteger(start) || !Number.isInteger(end)) return null
  if (start < 0 || end < start) return null
  return { sessionId: region.sessionId ?? null, start, end }
}

export default { lintIndex, lintRegion }
