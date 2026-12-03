// src/semantic-reconcile.mjs —— B20 M4 层②：语义对账（换口径，可选 judge）
//
// 三层里最难定义的一层。前两层已经回答了：
//   层① 工件结构对不对（机器 lint）
//   层③ 折叠后还能检索到多少事实（探针）
// 层② 要回答的是另一件事：**工件里的决策/约束，摘要在语义上有没有保留**——
// 字面匹配（fold-verify 的锚点校验）只能证明「这几个词还在」，证明不了「意思还在」。
//
// 口径（写死在这里，不靠调用方猜）：
//   · 逐条判定，不做整体打分——整体分数不可追溯到具体哪条丢了。
//   · 三态：kept（意思完整）/ rewritten（意思还在但被改写或合并）/ lost（找不到或相反）。
//   · judge 必须是**与摘要不同的模型**：同模型自评有自偏好（arXiv:2404.13076），
//     换 provider 或换模型都行，同一个模型换个 prompt 不算。
//   · 不编：judge 返回解析不了就整轮作废（null），不把「没验成」记成「通过」。
//
// 为什么默认关：它每次折叠要额外发一次 LLM 调用（钱与延迟都是真的），
// 且在没有基线之前，「lost 多少算坏」没有判据。

export const VERDICTS = ['kept', 'rewritten', 'lost']

/** 从工件的字段里抽出要判定的条目（只判能有语义的：决策与约束） */
export function fieldsOf(cp, opts = {}) {
  const max = Number.isFinite(opts.maxItems) ? opts.maxItems : 12
  const items = []
  const decisions = Array.isArray(cp?.decisions) ? cp.decisions : []
  decisions.slice(0, max).forEach((d, i) => {
    const text = String(d?.what ?? '').trim()
    if (text) items.push({ id: 'd' + (i + 1), kind: 'decision', text })
  })
  const constraints = Array.isArray(cp?.constraints) ? cp.constraints : []
  constraints.slice(0, Math.max(0, max - items.length)).forEach((c, i) => {
    const text = String(c?.text ?? '').trim()
    if (text) items.push({ id: 'c' + (i + 1), kind: 'constraint', text })
  })
  return items
}

/** 组装对账 prompt（确定性，便于测试与复现） */
export function buildPrompt(items, summaryText, opts = {}) {
  const maxChars = Number.isFinite(opts.maxChars) ? opts.maxChars : 20000
  const summary = String(summaryText || '').slice(0, maxChars)
  const list = items.map((it) => '- [' + it.id + '] (' + it.kind + ') ' + it.text).join('\n')
  return [
    '你在做一次折叠摘要的语义对账。下面是折叠产出的摘要，以及折叠前记录下的若干决策与约束。',
    '对每一条，判断摘要是否在语义上保留了它：',
    '  kept = 意思完整保留（措辞可以不同）',
    '  rewritten = 意思还在，但被改写、合并或明显弱化',
    '  lost = 找不到，或摘要里出现相反的说法',
    '只输出一个 JSON 对象，不要解释、不要 markdown 代码块：',
    '{"items":[{"id":"d1","verdict":"kept","note":"一句话依据"}],"summary":"一句话总评"}',
    '',
    '## 待判定条目',
    list,
    '',
    '## 摘要',
    summary,
  ].join('\n')
}

/** 宽松解析 judge 输出：取第一个平衡的 {…}，容忍前后寒暄 */
export function parseJudge(text) {
  const s = String(text || '')
  const start = s.indexOf('{')
  if (start < 0) return null
  let depth = 0
  let inStr = false
  let esc = false
  for (let i = start; i < s.length; i++) {
    const ch = s[i]
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') { inStr = true; continue }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        try { return JSON.parse(s.slice(start, i + 1)) } catch { return null }
      }
    }
  }
  return null
}

/** 规整 judge 的输出：未知 id 丢弃、未知 verdict 记 invalid、缺项记 missing */
export function normalizeVerdicts(items, raw) {
  const got = new Map()
  for (const it of Array.isArray(raw?.items) ? raw.items : []) {
    const id = String(it?.id ?? '').trim()
    if (!id) continue
    got.set(id, it)
  }
  const out = []
  for (const it of items) {
    const r = got.get(it.id)
    if (!r) { out.push({ ...it, verdict: 'missing', note: 'judge 未判定' }); continue }
    const v = String(r.verdict ?? '').trim()
    out.push({
      ...it,
      verdict: VERDICTS.includes(v) ? v : 'invalid',
      note: String(r.note ?? '').slice(0, 200),
    })
  }
  const count = (v) => out.filter((x) => x.verdict === v).length
  const judged = out.filter((x) => VERDICTS.includes(x.verdict)).length
  return {
    items: out,
    checked: out.length,
    judged,
    kept: count('kept'),
    rewritten: count('rewritten'),
    lost: count('lost'),
    missing: count('missing'),
    invalid: count('invalid'),
    // 判据只算「真正判了的」：missing/invalid 不进分母，否则 judge 偷懒会被算成「好」
    score: judged ? count('kept') / judged : null,
  }
}

/**
 * 跑一轮语义对账。
 *
 * @param {{cp:object, summaryText:string, judge:(prompt:string)=>Promise<string>|string,
 *          maxItems?:number, maxChars?:number}} args
 * @returns {Promise<{checked:number,judged:number,kept:number,rewritten:number,lost:number,
 *          missing:number,invalid:number,score:number|null,items:Array}|null>}
 */
export async function reconcile({ cp, summaryText, judge, maxItems, maxChars }) {
  try {
    if (typeof judge !== 'function') return null
    const items = fieldsOf(cp, { maxItems })
    if (!items.length) return null
    const prompt = buildPrompt(items, summaryText, { maxChars })
    const raw = await judge(prompt)
    const parsed = parseJudge(raw)
    if (!parsed) return null
    return normalizeVerdicts(items, parsed)
  } catch {
    return null
  }
}

/** 审计一行：不编分数 */
export function describeReconcile(r) {
  if (!r) return 'reconcile=skipped'
  if (!r.judged) return 'reconcile 判了 0 条（items=' + r.checked + '）'
  return 'reconcile kept=' + r.kept + ' rewritten=' + r.rewritten + ' lost=' + r.lost
    + '（' + Math.round((r.score ?? 0) * 100) + '%）'
    + (r.missing || r.invalid ? ' · 未判 ' + (r.missing + r.invalid) : '')
}

/**
 * 从审计行汇总对账结果（给 /context-maid status 用）。
 * skipped 单独计数——「没跑」和「跑了但不好」必须分开。
 */
export function summarizeReconcileHistory(rows) {
  let runs = 0
  let skipped = 0
  let kept = 0
  let rewritten = 0
  let lost = 0
  let judged = 0
  const scores = []
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || r.op !== 'status') continue
    let d = null
    try { d = JSON.parse(String(r.detail ?? '')) } catch { continue }
    if (!d || d.kind !== 'reconcile') continue
    if (d.skipped) { skipped += 1; continue }
    runs += 1
    kept += Number(d.kept) || 0
    rewritten += Number(d.rewritten) || 0
    lost += Number(d.lost) || 0
    judged += Number(d.judged) || 0
    if (Number.isFinite(d.score)) scores.push(d.score)
  }
  return {
    runs, skipped, kept, rewritten, lost, judged,
    avgScore: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null,
  }
}

export default {
  VERDICTS, fieldsOf, buildPrompt, parseJudge, normalizeVerdicts,
  reconcile, describeReconcile, summarizeReconcileHistory,
}
