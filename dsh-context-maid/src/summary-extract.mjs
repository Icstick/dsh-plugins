// src/summary-extract.mjs —— B20 M4 抽取：把官方 8 段摘要机械映射成工件字段
//
// 为什么这一步值得做：M3 的工件里 intent / decisions / open / next 全是「未记录」，
// 但那不是拿不到——官方摘要本来就是 8 段模板（Primary Request and Intent / Errors and Fixes /
// Pending Jobs / Next Step / Critical Context…），段落本身就是结构。缺的是「去取」。
//
// 纪律（三条）：
//   1. 只搬运，不改写：不总结、不扩写、不补哪一段没说的东西。抽不到的段留空，由 lint 的
//      warning 说话（不要在这里编一句像样的话）。
//   2. 证据标注要诚实：source 一律写「摘要#<段名>」——它指的是「这句话出自摘要的哪一段」，
//      不等于它在会话 seq 里有原文。两者混了，以后回溯会把摘要的话当成用户原话。
//   3. fail-open：解析失败返回空对象，绝不抛——它在折叠路径上。

/** 官方 8 段模板 + 常见中英变体（按顺序匹配，取第一个命中的） */
const SECTION_MAP = [
  { field: 'intent', names: ['Primary Request and Intent', 'Primary Request', '主要请求与意图', '用户请求与意图', '用户意图'] },
  // 2026-11-14 真实折叠抓到的错位：「Errors and Fixes」被当成 decisions，
  // 结果工件的「决策」段塞了 9 条 bug 修复记录，读的人会以为那是做过的决定。
  // 坑和决策是两种东西——分开，坑单独成段（它本来就是官方模板的固定段，不抽就是浪费）。
  { field: 'pitfalls', names: ['Errors and Fixes', 'Errors & Fixes', '错误与修复', '踩坑与修复', '踩过的坑'] },
  { field: 'decisions', names: ['Key Decisions', 'Important Decisions', '关键决策', '重要决策'] },
  { field: 'artifacts', names: ['Files and Code', '文件与代码', '文件与产物'] },
  { field: 'open', names: ['Pending Jobs', 'Pending Tasks', 'Pending Work', '待办', '未完成任务', '待处理任务'] },
  { field: 'next', names: ['Next Step', 'Next Steps', '下一步', '接下来的步骤'] },
  { field: 'constraints', names: ['Critical Context', 'Critical Constraints', '关键上下文', '关键约束', '重要上下文'] },
]

const LIST_ITEM = /^\s{0,2}(?:[-*+]|\d+[.、)])\s+(.+)$/

/** 已知段名（小写）——裸标题只认这些：否则「正在写 lint」这种短句会被当成标题，整段错位 */
const KNOWN = new Set([
  ...SECTION_MAP.flatMap((s) => s.names.map((n) => n.toLowerCase())),
  'key technical concepts', 'files and code', 'current work',
  '索引（机械抽取，非模型生成）',
])

/**
 * 判定一行是不是段标题。三种形态：
 *   1. markdown 标题：## 1. Primary Request and Intent
 *   2. 粗体标题：**Primary Request**
 *   3. 裸段名：Next Step（只认 KNOWN 里的，避免把正文短句当标题）
 * @returns {string|null} 去掉序号与装饰的段名
 */
function headingOf(line) {
  const t = String(line || '').trim()
  if (!t || t.length > 80) return null
  const md = /^#{1,4}\s*(.*)$/.exec(t)
  if (md) {
    const h = md[1].replace(/^\d+[a-z]?[.、)]\s*/i, '').replace(/\*\*/g, '').replace(/[:：]\s*$/, '').trim()
    return h || null
  }
  const bold = /^\*\*(.{2,80})\*\*[:：]?$/.exec(t)
  if (bold) return bold[1].replace(/^\d+[a-z]?[.、)]\s*/i, '').trim()
  const bare = t.replace(/[:：]\s*$/, '')
  return KNOWN.has(bare.toLowerCase()) ? bare : null
}

function normalize(s) {
  return String(s || '').replace(/\r\n?/g, '\n').replace(/[\t\u00a0]/g, ' ').trim()
}

function clip(s, n) {
  const t = normalize(s)
  return t.length > n ? t.slice(0, n) : t
}

/** 把文本切成 {heading, body} 段 */
function splitSections(text) {
  const lines = normalize(text).split('\n')
  const out = []
  let cur = null
  for (const line of lines) {
    const h = headingOf(line)
    if (h) {
      if (cur) out.push(cur)
      cur = { heading: h, body: [] }
      continue
    }
    if (cur) cur.body.push(line)
  }
  if (cur) out.push(cur)
  return out
}

/** 段内条目：列表项逐条；否则按空行切块；再不行整段一条 */
function itemsOf(body) {
  const text = body.join('\n').trim()
  if (!text) return []
  const list = []
  for (const line of body) {
    const m = LIST_ITEM.exec(line)
    if (m) list.push(m[1].trim())
  }
  if (list.length) return list.filter(Boolean)
  const blocks = text.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean)
  return blocks.length ? blocks : [text]
}

/** sha256/md5 这类内容指纹：是标识，不是能打开的文件 */
const HEX_ONLY = /^[0-9a-f]{32,}$/i

/** 段内一条产物行 → 指针。优先取反引号里的路径，没有就整行当 ref。 */
function artifactOf(line, source) {
  const t = String(line || '').trim()
  if (!t) return null
  const m = /`([^`]+)`/.exec(t)
  const raw = (m ? m[1] : t).trim().replace(/[，,;；:：]+$/, '')
  if (!raw) return null
  // 2026-11-14 真实折叠：Files and Code 段里的 sha256 被当成文件指针写进工件，「产物」
  // 里于是躺着三条 64 位十六进制——点不开、也没法回取，是噪声不是产物。
  if (HEX_ONLY.test(raw)) return null
  const kind = /^https?:\/\//i.test(raw) ? 'url' : 'file'
  return { kind, ref: clip(raw, 300), purpose: source }
}

/**
 * 从摘要正文抽取字段。找不到的段不编，返回 null / 空数组。
 *
 * @param {string} text 摘要正文（可含机械索引段——索引段不是官方 8 段，匹配不到就被忽略）
 * @param {{maxDecisions?:number, maxOpen?:number, maxConstraints?:number, maxChars?:number}} [opts]
 * @returns {{
 *   intent:string|null, next:string|null,
 *   decisions:Array<{what:string,why:string,source:string}>,
 *   open:Array<{question:string,blocking:boolean}>,
 *   constraints:Array<{text:string,authority:string}>,
 *   sections:{found:string[], missing:string[]}
 * }}
 */
export function extractFromSummary(text, opts = {}) {
  const empty = { intent: null, next: null, pitfalls: [], decisions: [], open: [], artifacts: [], constraints: [], sections: { found: [], missing: [] } }
  try {
    const t = normalize(text)
    if (!t) return empty
    const maxD = Number.isFinite(opts.maxDecisions) ? opts.maxDecisions : 12
    const maxO = Number.isFinite(opts.maxOpen) ? opts.maxOpen : 12
    const maxC = Number.isFinite(opts.maxConstraints) ? opts.maxConstraints : 12
    const maxA = Number.isFinite(opts.maxArtifacts) ? opts.maxArtifacts : 20
    const maxChars = Number.isFinite(opts.maxChars) ? opts.maxChars : 800

    const secs = splitSections(t)
    const pick = (names) => {
      for (const name of names) {
        const hit = secs.find((s) => s.heading.toLowerCase() === name.toLowerCase()
          || s.heading.toLowerCase().startsWith(name.toLowerCase()))
        if (hit) return hit
      }
      return null
    }

    const out = { ...empty, sections: { found: [], missing: [] } }
    for (const def of SECTION_MAP) {
      const sec = pick(def.names)
      if (!sec) { out.sections.missing.push(def.field); continue }
      out.sections.found.push(def.field)
      const items = itemsOf(sec.body)
      const source = '摘要#' + sec.heading
      if (def.field === 'intent') {
        out.intent = clip(items.join(' '), maxChars) || null
        if (!out.intent) out.sections.found.pop()
      } else if (def.field === 'next') {
        out.next = clip(items.join(' '), maxChars) || null
        if (!out.next) out.sections.found.pop()
      } else if (def.field === 'pitfalls') {
        out.pitfalls = items.slice(0, maxD).map((what) => ({ what: clip(what, 300), source })).filter((d) => d.what)
      } else if (def.field === 'decisions') {
        out.decisions = items.slice(0, maxD).map((what) => ({ what: clip(what, 300), why: '', source })).filter((d) => d.what)
      } else if (def.field === 'artifacts') {
        out.artifacts = items.slice(0, maxA).map((line) => artifactOf(line, source)).filter(Boolean)
      } else if (def.field === 'open') {
        out.open = items.slice(0, maxO).map((q) => ({ question: clip(q, 300), blocking: false })).filter((o) => o.question)
      } else if (def.field === 'constraints') {
        // Critical Context 是个混合段：官方指令原文说它装「decisions and their rationale,
        // constraints, user preferences, open questions」。整段塞进 constraints，结果就是
        // 工件的「决策」永远空、「约束」里混着决策（2026-11-14 三台真实折叠一致如此）。
        // 现在按 doctrine 约定的标注前缀分流；没有标注的仍按约束处理（不退化）。
        const cons = []
        const tagged = []
        for (const raw of items.slice(0, maxC)) {
          const text = clip(raw, 300)
          if (!text) continue
          const m = /^\[(decision|constraint|preference|open)\]\s*/i.exec(text)
          if (!m) { cons.push({ text, authority: 'unknown' }); continue }
          const body = text.slice(m[0].length).trim()
          if (!body) continue
          if (m[1].toLowerCase() === 'decision') tagged.push({ what: clip(body, 300), why: '', source })
          else cons.push({ text: clip(body, 300), authority: 'unknown' })
        }
        out.constraints = cons
        // 只有摘要没给 Key Decisions 段时才用标注补——显式段优先
        if (!out.decisions.length) out.decisions = tagged
      }
    }
    return out
  } catch {
    return empty
  }
}

/** 摘要文本 → 人读的一段（给审计 summary 用），不编数字 */
export function describeExtract(r) {
  if (!r) return 'extract=unavailable'
  const f = r.sections?.found?.length ?? 0
  const m = r.sections?.missing?.length ?? 0
  return 'extract found=' + f + ' missing=' + m
    + ' decisions=' + (r.decisions?.length ?? 0) + ' pitfalls=' + (r.pitfalls?.length ?? 0)
    + ' open=' + (r.open?.length ?? 0) + ' artifacts=' + (r.artifacts?.length ?? 0)
}

export default { extractFromSummary, describeExtract }
