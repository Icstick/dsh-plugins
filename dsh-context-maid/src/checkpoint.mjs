// src/checkpoint.mjs —— B20 M3：检查点工件（三层结构里「机器/人都能读的那一页」）
//
// 三层是什么（计划书 M3）：
//   hot   = 摘要正文（模型写的散文，进上下文）
//   index = 机械索引（M1/M2：可枚举项 + 回取指针）
//   cold  = 折叠前原文（archiver → ACP ledger）
// 本模块补的是**把它们钉在一起的那一页**：一次折叠 = 一份 CHECKPOINT 工件，
// 既有结构化字段（机器核对），也能渲染成人读的 markdown（直接贴进 handoff）。
//
// 诚实边界（铁律 2）：
//   · 机械通道拿不到 intent / decisions / open。这几段**不编**，一律写「未记录」，
//     等 M4 的抽取步骤去填。写「未记录」比写一段像模像样的假摘要更有价值。
//   · 工件不放正文（除摘要本身），只放指针——体积因此天然远小于折叠区间。

/** 未记录的占位符（显式，不空着——空着会被读成「没有」） */
export const UNRECORDED = '未记录'

/**
 * 组装 CHECKPOINT v1 工件。所有字段都可能缺——缺就是 UNRECORDED，不猜。
 *
 * @param {{
 *   sessionId?: string, fold?: number, time?: string,
 *   region?: {start:number,end:number}|null,
 *   shadowedTokens?: number|null,
 *   index?: {files:number, commands:number, ids:number, urls:number, chars?:number, lint?:object}|null,
 *   constraints?: string[], artifacts?: Array<{kind:string, ref:string, purpose?:string}>,
 *   archiveId?: string|null, summaryChars?: number|null, summaryText?: string|null,
 *   foldDepth?: number|null,
 *   extracted?: {intent?:string|null, next?:string|null,
 *     decisions?:Array<{what:string,why?:string,source:string}>,
 *     open?:Array<{question:string,blocking?:boolean}>,
 *     constraints?:Array<{text:string,authority?:string}>,
 *     sections?:{found:string[],missing:string[]}}|null,
 * }} input
 * @returns {object}
 */
export function buildCheckpoint(input = {}) {
  const region = input.region && Number.isFinite(input.region.start) ? input.region : null
  const index = input.index ?? null
  const artifacts = []
  if (input.archiveId) artifacts.push({ kind: 'ledger', ref: String(input.archiveId), purpose: '折叠前原文（ACP）' })
  if (region) artifacts.push({ kind: 'session-seq', ref: (input.sessionId || '?') + ' seq ' + region.start + '..' + region.end, purpose: '折叠区间原文' })
  for (const a of Array.isArray(input.artifacts) ? input.artifacts : []) artifacts.push(a)

  // 摘要「Files and Code」抽出来的指针并进同一张表（同 ref 只留一条）
  const exArtifacts = []
  const refSeen = new Set(artifacts.map((a) => String(a?.ref ?? '')))
  for (const a of Array.isArray(input.extracted?.artifacts) ? input.extracted.artifacts : []) {
    const ref = String(a?.ref ?? '').trim()
    if (!ref || refSeen.has(ref)) continue
    refSeen.add(ref)
    exArtifacts.push({ kind: String(a?.kind ?? 'file'), ref, purpose: String(a?.purpose ?? '') })
  }
  artifacts.push(...exArtifacts)

  // B20 M4 抽取（2026-11-14）：摘要是 8 段模板，段落本身就是结构——能映射的字段在这里填上。
  // 抽不到的仍是「未记录」：编一句像样的话比空着更糟。
  const ex = input.extracted ?? null
  const pinConstraints = (Array.isArray(input.constraints) ? input.constraints : []).map((t) => ({ text: String(t), authority: 'unknown' }))
  const exConstraints = Array.isArray(ex?.constraints) ? ex.constraints : []
  const seen = new Set()
  const constraints = []
  for (const c of [...pinConstraints, ...exConstraints]) {
    const text = String(c?.text ?? '').trim()
    if (!text || seen.has(text)) continue
    seen.add(text)
    constraints.push({ text, authority: String(c?.authority ?? 'unknown') })
  }

  return {
    checkpoint: 'v1',
    session: input.sessionId || UNRECORDED,
    fold: Number.isInteger(input.fold) ? input.fold : UNRECORDED,
    time: input.time || new Date().toISOString(),
    intent: String(ex?.intent ?? '').trim() || UNRECORDED,
    decisions: Array.isArray(ex?.decisions) ? ex.decisions : [],
    pitfalls: Array.isArray(ex?.pitfalls) ? ex.pitfalls : [],
    open: Array.isArray(ex?.open) ? ex.open : [],
    artifacts,
    constraints,
    dropped: [],
    next: String(ex?.next ?? '').trim() || UNRECORDED,
    stats: {
      region,
      shadowedTokens: Number.isFinite(input.shadowedTokens) ? input.shadowedTokens : null,
      summaryChars: Number.isFinite(input.summaryChars) ? input.summaryChars : null,
      index,
      foldDepth: Number.isFinite(input.foldDepth) ? input.foldDepth : null,
      extract: ex?.sections ?? null,
    },
  }
}

/**
 * 2026-12-02（I1 半步）：从检查点工件抽一条「下一步该看什么」的短提示（≤ maxChars）。
 *
 * 为什么是半步：Claude Code 压缩后会重读最近 5 个文件、Devin 逐字保留改动清单——
 * 那是**主上下文注入**。maid 目前没有往会话历史里插消息的通道（ACP 的 Composer 才有），
 * 硬塞一条会改历史、也未经验证。所以这一版只做「写出来 + 可查」：
 * 落 op=status(kind=resume-hint)，status 能看到；注入通道留待定。
 * @param {object} cp - buildCheckpoint 的返回值
 * @param {number} [maxChars]
 * @returns {string}
 */
export function renderResumeHint(cp, maxChars = 400) {
  const parts = []
  if (cp?.intent && cp.intent !== UNRECORDED) parts.push('目标: ' + cp.intent)
  if (cp?.next && cp.next !== UNRECORDED) parts.push('下一步: ' + cp.next)
  const open = Array.isArray(cp?.open) ? cp.open.slice(0, 2) : []
  if (open.length > 0) parts.push('未决: ' + open.map((o) => String(o?.question ?? '')).filter(Boolean).join('；'))
  const files = (Array.isArray(cp?.artifacts) ? cp.artifacts : [])
    .filter((a) => a && (a.kind === 'file' || a.kind === 'path'))
    .slice(0, 3)
    .map((a) => String(a.ref ?? ''))
    .filter(Boolean)
  if (files.length > 0) parts.push('文件: ' + files.join(' · '))
  const region = cp?.stats?.region
  if (region && Number.isFinite(region.start)) {
    parts.push('原文入口: ' + String(cp.session ?? '?') + ' seq ' + region.start + '..' + region.end)
  }
  let text = parts.join(String.fromCharCode(10))
  if (text.length > maxChars) text = text.slice(0, maxChars - 1) + '…'
  return text
}

/** 指针表：一行一条，人读时能直接复制 */
function renderArtifacts(list) {
  if (!list.length) return ['- ' + UNRECORDED]
  return list.map((a) => '- [' + a.kind + '] ' + a.ref + (a.purpose ? ' — ' + a.purpose : ''))
}

/**
 * 渲染成人读 markdown（与 handoff 文档同形，可直接贴）。
 * @param {object} cp - buildCheckpoint 的返回值
 * @returns {string}
 */
export function renderCheckpointMarkdown(cp) {
  const s = cp?.stats ?? {}
  const lines = []
  lines.push('# CHECKPOINT ' + (cp?.checkpoint ?? 'v1') + ' · ' + (cp?.session ?? UNRECORDED) + ' · fold ' + (cp?.fold ?? UNRECORDED))
  lines.push('')
  lines.push('时间: ' + (cp?.time ?? UNRECORDED))
  if (s.region) lines.push('区间: seq ' + s.region.start + '..' + s.region.end + (s.shadowedTokens ? '（约 ' + s.shadowedTokens + ' tokens）' : ''))
  else lines.push('区间: ' + UNRECORDED + '（手动/空闲压缩拿不到 seq）')
  if (s.foldDepth !== null && s.foldDepth !== undefined) lines.push('foldDepth: ' + s.foldDepth)
  lines.push('')
  lines.push('## 目标')
  lines.push(cp?.intent || UNRECORDED)
  lines.push('')
  lines.push('## 决策')
  lines.push(cp?.decisions?.length
    ? cp.decisions.map((d) => '- ' + (d.what ?? '') + (d.why ? ' — ' + d.why : '') + '（' + (d.source ?? '?') + '）').join('\n')
    : '- ' + UNRECORDED + '（摘要无 Key Decisions 段，Critical Context 里也没有 [decision] 标注——不是「没有决定」，是这次摘要没给出）')
  lines.push('')
  lines.push('## 踩坑与修复')
  lines.push(cp?.pitfalls?.length ? cp.pitfalls.map((d) => '- ' + (d.what ?? '')).join('\n') : '- ' + UNRECORDED)
  lines.push('')
  lines.push('## 未决')
  lines.push(cp?.open?.length ? cp.open.map((o) => '- ' + (o.question ?? '') + (o.blocking ? ' ⚠ 阻塞' : '')).join('\n') : '- ' + UNRECORDED)
  lines.push('')
  lines.push('## 产物（指针，不是内容）')
  lines.push(...renderArtifacts(cp?.artifacts ?? []))
  lines.push('')
  lines.push('## 约束')
  lines.push(cp?.constraints?.length ? cp.constraints.map((c) => '- ' + c.text).join('\n') : '- ' + UNRECORDED)
  lines.push('')
  lines.push('## 这次丢了什么、怎么找回来')
  lines.push(cp?.dropped?.length ? cp.dropped.map((d) => '- ' + (d.what ?? '') + '（' + (d.why ?? '?') + '）→ ' + (d.recover ?? '无回取指针 ⚠')).join('\n') : '- ' + UNRECORDED)
  lines.push('')
  lines.push('## 下一步')
  lines.push(cp?.next || UNRECORDED)
  lines.push('')
  if (s.index) {
    lines.push('## 机械索引（本次折叠）')
    lines.push('files=' + s.index.files + ' cmds=' + s.index.commands + ' ids=' + s.index.ids + ' urls=' + s.index.urls
      + (s.index.chars ? '（' + s.index.chars + ' 字符）' : '')
      + (s.index.lint ? ' · lint dropped=' + s.index.lint.dropped + ' unverified=' + s.index.lint.unverified : ''))
  }
  return lines.join('\n') + '\n'
}

/**
 * B20 M4 层①：把机器 lint 的结果渲染成工件尾段。
 *
 * 为什么钉在工件上而不是只落审计：工件是给人贴进 handoff 的，
 * 少两行「这份自检没通过」会让读的人以为它是干净的。
 *
 * @param {{ok:boolean, checked:number, errors:Array<{code:string,path:string,message:string}>, warnings:Array<{code:string,path:string,message:string}>}|null} r
 * @returns {string}
 */
export function renderLintSection(r) {
  if (!r) return ''
  const lines = ['', '## 工件自检（机器 lint）']
  lines.push('结果: ' + (r.ok ? '通过' : '未通过') + ' · 检查 ' + r.checked + ' 项 · 错误 ' + r.errors.length + ' · 警告 ' + r.warnings.length)
  if (r.errors.length) {
    lines.push('')
    for (const e of r.errors.slice(0, 10)) lines.push('- [' + e.code + '] ' + e.path + ': ' + e.message)
    if (r.errors.length > 10) lines.push('- …另 ' + (r.errors.length - 10) + ' 项')
  }
  if (r.warnings.length) {
    lines.push('')
    for (const w of r.warnings.slice(0, 6)) lines.push('- (warn) [' + w.code + '] ' + w.message)
  }
  return lines.join('\n') + '\n'
}

export default { UNRECORDED, buildCheckpoint, renderCheckpointMarkdown, renderLintSection, renderResumeHint }
