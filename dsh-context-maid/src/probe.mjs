// src/probe.mjs —— B20 M4 层③：探针门禁（确定性版）
//
// 计划书 M4 层③：「折叠前机械生成 N 条唯一答案问题，折叠后只给工件作答」。
// 本模块把「作答」做成确定性检索——零模型成本、可重复、可作 M6 的基线。
//
// 它测什么（说清楚，别夸大）：
//   折叠后**上下文里还剩多少区间事实**。探针问题来自折叠区间原文（路径/命令/编号/链接/用户原话），
//   作答范围是折叠后的摘要正文（含机械索引段）。所以它同时覆盖 hot 与 index 两层，
//   与 M1 的 index 保留率**不是同一件事**：index 只数可枚举项，探针还数用户说过的话。
//
// 它不测什么：
//   · 不测「模型能不能理解」——那是语义对账（层②）的事。
//   · 不做跨机判断，不读运行环境。
//   · 抽不到探针就返回空，不编问题。

import { extractIndex } from './index-extract.mjs'

/** 探针类型 */
export const PROBE_KINDS = ['path', 'command', 'id', 'url', 'userline']

function textOf(m) {
  if (typeof m === 'string') return m
  const c = m?.content ?? m?.text
  if (typeof c === 'string') return c
  if (Array.isArray(c)) return c.map((b) => (typeof b === 'string' ? b : b?.text || '')).filter(Boolean).join('\n')
  if (c && typeof c === 'object') return textOf(c)
  return ''
}

function roleOf(m) {
  const r = String(m?.role ?? m?.type ?? '')
  return r.includes('user') ? 'user' : 'other'
}

function norm(s) {
  return String(s || '').replace(/\s+/g, ' ').trim().toLowerCase()
}

/**
 * 不是用户打的字——系统注入、压缩摘要、ACP 观察都挂在 user 角色下发。
 *
 * 2026-11-14 三台真实折叠：userline 探针 0/6、0/3、0/3 全灭，查下来不是用户原话
 * 丢了，是探针问错了对象——它把 workspace instructions、approval prompts、
 * ACP observations、压缩摘要开头当成「用户当时说过什么」。指标被污染，真原话
 * 的丢失反而被这些噪声盖住。
 */
const INJECTED_MARKERS = [
  '[acp:', '<system-reminder>', '<available_skills>',
  'The following workspace instructions',
  'Approval prompts are disabled',
  'If the user names a skill',
  'This is an automatically generated',
  'Current working directory:',
  'You are an AI agent',
  '## 索引（机械抽取',
]
const INJECTED_MAX_CHARS = 1000

/** 先把成块的注入原文摘掉（she 打的字和注入常在同一条消息里，不能整条丢） */
function stripInjected(t) {
  return String(t || '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ')
    .replace(/<available_skills>[\s\S]*?<\/available_skills>/g, ' ')
}

/** 一段文本像不像注入而不是人打的 */
function looksInjected(t) {
  const s = String(t || '')
  if (s.length > INJECTED_MAX_CHARS) return true
  if (/^\s*-\s+`/.test(s)) return true // 技能/文件清单条目
  return INJECTED_MARKERS.some((m) => s.includes(m))
}

/**
 * 从折叠区间消息生成探针。抽不到就是空数组（不编问题）。
 *
 * @param {Array<any>} messages
 * @param {{maxPerKind?:number, maxTotal?:number}} [opts]
 * @returns {Array<{id:string, kind:string, question:string, answer:string}>}
 */
export function buildProbes(messages, opts = {}) {
  const maxPerKind = Number.isFinite(opts.maxPerKind) ? opts.maxPerKind : 6
  const maxTotal = Number.isFinite(opts.maxTotal) ? opts.maxTotal : 24
  const probes = []
  try {
    const idx = extractIndex(messages)
    const push = (kind, answer, question) => {
      const perKind = probes.filter((p) => p.kind === kind).length
      if (perKind >= maxPerKind || probes.length >= maxTotal) return
      const n = norm(answer)
      if (!n || probes.some((p) => norm(p.answer) === n)) return
      probes.push({ id: kind + '-' + (probes.length + 1), kind, question, answer: String(answer) })
    }
    for (const [p] of idx.files.slice(0, maxPerKind)) push('path', p, '本次折叠涉及哪个文件/路径？')
    for (const c of idx.commands.slice(0, maxPerKind)) push('command', c, '本次折叠跑过哪条命令？')
    for (const i of idx.ids.slice(0, maxPerKind)) push('id', i, '本次折叠出现过哪个编号？')
    for (const u of idx.urls.slice(0, maxPerKind)) push('url', u, '本次折叠引用过哪个链接？')

    // 用户原话：折叠最该保住的、也最容易在散文里被改写的部分。
    // 取每条用户消息里最长的连续中文/英文片段（≥12 字），截 24 字当答案指纹。
    for (const m of Array.isArray(messages) ? messages : []) {
      if (roleOf(m) !== 'user') continue
      const t = textOf(m)
      if (!t) continue
      // 分段后逐段过滤：同一条 user 消息里既有她打的字，也有系统注入的尾巴
      const frags = stripInjected(t).split(/[。！？!?\n；;]+/).map((x) => x.trim())
        .filter((x) => x.length >= 12 && !looksInjected(x))
      if (!frags.length) continue
      const longest = frags.sort((a, b) => b.length - a.length)[0]
      push('userline', longest.slice(0, 24), '用户当时说过什么？')
    }
  } catch { /* fail-open：探针生成失败不影响折叠 */ }
  return probes
}

/**
 * 拿折叠后的文本给探针作答（确定性包含判定）。
 *
 * @param {Array<{id:string,kind:string,answer:string}>} probes
 * @param {string} text
 * @returns {{total:number, hit:number, miss:number, passRate:number|null, byKind:Record<string,{hit:number,total:number}>, misses:Array}}
 */
export function answerProbes(probes, text) {
  const list = Array.isArray(probes) ? probes : []
  const hay = norm(text)
  const byKind = {}
  const misses = []
  let hit = 0
  for (const p of list) {
    const k = p.kind
    if (!byKind[k]) byKind[k] = { hit: 0, total: 0 }
    byKind[k].total += 1
    const ok = hay.includes(norm(p.answer))
    if (ok) { hit += 1; byKind[k].hit += 1 } else if (misses.length < 8) misses.push({ kind: k, answer: p.answer })
  }
  const total = list.length
  return {
    total,
    hit,
    miss: total - hit,
    passRate: total ? hit / total : null,
    byKind,
    misses,
  }
}

/** 审计一行：不编数字，没探针就说没探针 */
export function describeProbe(r) {
  if (!r) return 'probe=unavailable'
  if (!r.total) return 'probe=empty'
  return 'probe ' + r.hit + '/' + r.total + '（' + Math.round((r.passRate ?? 0) * 100) + '%）'
    + ' ' + Object.keys(r.byKind).sort().map((k) => k + ' ' + r.byKind[k].hit + '/' + r.byKind[k].total).join(' · ')
}

/**
 * 从审计行汇总探针通过率（给 /context-maid status 用）。
 *
 * 报三件：近 N 次平均、最好、最差——只报平均会把「某几次几乎全丢」抹平，
 * 那是 B12 已经踩过的坑（只看最近一条 = 幸存者偏差）。
 *
 * @param {Array<{op?:string, detail?:string}>} rows
 * @returns {{runs:number, avg:number|null, best:number|null, worst:number|null, last:number|null, byKind:Record<string,{hit:number,total:number}>}}
 */
export function summarizeProbeHistory(rows) {
  const rates = []
  const byKind = {}
  let last = null
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || r.op !== 'status') continue
    let d = null
    try { d = JSON.parse(String(r.detail ?? '')) } catch { continue }
    if (!d || d.kind !== 'probe') continue
    if (Number.isFinite(d.passRate)) {
      rates.push(d.passRate)
      last = d.passRate
    }
    for (const [k, v] of Object.entries(d.byKind || {})) {
      if (!byKind[k]) byKind[k] = { hit: 0, total: 0 }
      byKind[k].hit += Number(v?.hit) || 0
      byKind[k].total += Number(v?.total) || 0
    }
  }
  if (!rates.length) return { runs: 0, avg: null, best: null, worst: null, last: null, byKind }
  const sum = rates.reduce((a, b) => a + b, 0)
  return {
    runs: rates.length,
    avg: sum / rates.length,
    best: Math.max(...rates),
    worst: Math.min(...rates),
    last,
    byKind,
  }
}

export default { PROBE_KINDS, buildProbes, answerProbes, describeProbe, summarizeProbeHistory }
