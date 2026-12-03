// fence.mjs —— work_state 写入围栏（v2 · 2026-11-04）
//
// v1 用「开头 N 字」当条目身份。真库实测（78 条决策 / 3415 对）暴露了它的死法：
// 决策几乎都以日期开头（"2026-10-25 12:18 …"），前 8 字全是 "2026-10-"，于是 2399 对
// 不相干条目被判成「同一身份被改写 / 段内重复」——127 条围栏审计里 95 条是这个误报。
// 按那个数字开 WC_FENCE=block，等于把正常写全拒掉。
//
// v2 判据换成内容相似度（字符 3-gram Jaccard）：
//   · 同一语料任意两条的最高相似度 0.217（实测），阈值 0.6 有足够边际；
//   · 真正的「同一条改几个字」相似度在 0.7 以上，抓得住；
//   · 「改写」不再是原罪——它是可登记的。edit 带 expect CAS 的显式改写登记后放行，
//     没登记的改写才拦（那才是并发/旁路写留下的痕迹）。
//
// 三条规则不变：
//   1. SOURCE_REQUIRED       每次写必须带来源（session / 工具名 + scope）。缺了只告警。
//   2. PREFIX_CHANGED        条目的正文被原地改写却没有登记 → 阻塞。
//   3. SILENT_REMOVAL        条目从列表消失且没登记退役 → 阻塞。
//   4. DUPLICATE_IN_SECTION  同一段里出现两条几乎相同的条目 → 阻塞（并发写痕迹）。
//
// 纯函数、零依赖：给 store.save / 维护脚本 / 自检共用。

export const FENCE_VIOLATIONS = {
  SOURCE_REQUIRED: 'SOURCE_REQUIRED',
  PREFIX_CHANGED: 'PREFIX_CHANGED',
  SILENT_REMOVAL: 'SILENT_REMOVAL',
  DUPLICATE_IN_SECTION: 'DUPLICATE_IN_SECTION',
}

const SECTION_KEYS = ['decisions', 'nextSteps', 'unresolved', 'artifacts']
const GRAM = 3
/** 相似度到这个份上就算「同一条被改了」。实测语料最高 0.217，边际很大。 */
export const REWRITE_MIN = 0.6
/** 段内两条到这个相似度算重复（并发写的痕迹）。 */
export const DUPLICATE_MIN = 0.95

const itemText = (x) => (typeof x === 'string' ? x : String(x?.text ?? ''))
const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()

function grams(s) {
  const set = new Set()
  for (let i = 0; i + GRAM <= s.length; i++) set.add(s.slice(i, i + GRAM))
  return set
}

/** 字符 3-gram Jaccard 相似度，0..1。空串对任何东西都是 0。 */
export function similarity(a, b) {
  const A = grams(a)
  const B = grams(b)
  if (!A.size || !B.size) return 0
  let inter = 0
  for (const g of A) if (B.has(g)) inter++
  return inter / (A.size + B.size - inter)
}

/**
 * 条目身份 = 归一化后的全文。
 * v1 取前 12 字，在「日期前缀」语料上全是碰撞；全文更诚实——真正的同一性判定交给 similarity。
 */
export function identityOf(item) {
  return norm(itemText(item))
}

/**
 * 检查一次写入是否守围栏。
 * @param {object} p
 * @param {object} p.before 写之前的 state（数组字段）
 * @param {object} p.after  写之后的 state
 * @param {Array<{section:string,text:string,reason?:string}>} [p.retired] 本次显式退役的条目
 * @param {Array<{section:string,before:string,after:string,reason?:string}>} [p.rewrites] 本次显式改写的条目
 * @param {{id?:string,kind?:string}} [p.source] 写入来源
 */
export function checkWrite({ before, after, retired = [], rewrites = [], source } = {}) {
  const violations = []
  if (!source || !source.id) {
    violations.push({ code: FENCE_VIOLATIONS.SOURCE_REQUIRED, detail: '缺少 source.id —— 这次写没有来源' })
  }

  const bySection = (list) => {
    const m = new Map()
    for (const r of list || []) {
      const k = r?.section || ''
      if (!m.has(k)) m.set(k, [])
      m.get(k).push(r)
    }
    return m
  }
  const retiredBy = bySection(retired)
  const rewriteBy = bySection(rewrites)

  for (const key of SECTION_KEYS) {
    const b = (before?.[key] || []).map(itemText).map(norm)
    const a = (after?.[key] || []).map(itemText).map(norm)
    if (!b.length && !a.length) continue

    const retiredSet = new Set((retiredBy.get(key) || []).map((r) => norm(r.text)))
    const rewritePairs = (rewriteBy.get(key) || []).map((r) => [norm(r.before), norm(r.after)])

    const bUsed = new Array(b.length).fill(false)
    const aUsed = new Array(a.length).fill(false)

    // 1. 精确匹配：还是原样留着
    for (let i = 0; i < b.length; i++) {
      for (let j = 0; j < a.length; j++) {
        if (aUsed[j]) continue
        if (b[i] === a[j]) { bUsed[i] = true; aUsed[j] = true; break }
      }
    }

    // 2. 改写配对：未匹配的 before × 未匹配的 after，按相似度降序贪心
    const cand = []
    for (let i = 0; i < b.length; i++) {
      if (bUsed[i]) continue
      for (let j = 0; j < a.length; j++) {
        if (aUsed[j]) continue
        const s = similarity(b[i], a[j])
        if (s >= REWRITE_MIN) cand.push({ i, j, s })
      }
    }
    cand.sort((x, y) => y.s - x.s)
    const pairs = []
    for (const c of cand) {
      if (bUsed[c.i] || aUsed[c.j]) continue
      bUsed[c.i] = true
      aUsed[c.j] = true
      pairs.push(c)
    }

    // 3. 改写必须登记：没登记的原地改写 = 有人绕过了工具直接改正文
    for (const p of pairs) {
      const registered = rewritePairs.some(([rb, ra]) => rb === b[p.i] && ra === a[p.j])
      if (registered) continue
      violations.push({
        code: FENCE_VIOLATIONS.PREFIX_CHANGED,
        section: key,
        similarity: Number(p.s.toFixed(2)),
        detail: '条目正文被原地改写且未登记：' + b[p.i].slice(0, 30) + ' → ' + a[p.j].slice(0, 30),
      })
    }

    // 4. 静默删除：既没留在原地、也没配对成改写、又没登记退役
    for (let i = 0; i < b.length; i++) {
      if (bUsed[i]) continue
      if (retiredSet.has(b[i])) continue
      violations.push({
        code: FENCE_VIOLATIONS.SILENT_REMOVAL,
        section: key,
        detail: '条目消失且未登记退役：' + b[i].slice(0, 40),
      })
    }

    // 5. 段内重复（并发写留下的痕迹）
    for (let i = 0; i < a.length; i++) {
      for (let j = i + 1; j < a.length; j++) {
        const s = a[i] === a[j] ? 1 : similarity(a[i], a[j])
        if (s >= DUPLICATE_MIN) {
          violations.push({
            code: FENCE_VIOLATIONS.DUPLICATE_IN_SECTION,
            section: key,
            similarity: Number(s.toFixed(2)),
            detail: '重复身份：' + a[i].slice(0, 40),
          })
        }
      }
    }
  }
  return { ok: violations.length === 0, violations }
}

/** 供 store 层用：这三类直接拒写；SOURCE_REQUIRED 只告警（等写入侧补齐）。 */
export function isBlocking(violation) {
  return violation.code === FENCE_VIOLATIONS.PREFIX_CHANGED
    || violation.code === FENCE_VIOLATIONS.SILENT_REMOVAL
    || violation.code === FENCE_VIOLATIONS.DUPLICATE_IN_SECTION
}

/**
 * 审计摘要：work_audit.detail 列只有 500 字符，v1 直接 slice JSON.stringify 会把它截成
 * 解析不了的半截（实测 104/127 条坏）。这里先压成固定形状，超预算就退化成只留 code 计数。
 * @returns {string} 一定可解析的短 JSON
 */
export function summarizeViolations(violations, budget = 460) {
  const counts = {}
  for (const v of violations || []) counts[v.code] = (counts[v.code] || 0) + 1
  const full = { c: counts, v: (violations || []).slice(0, 4).map((v) => [v.code, v.section || '', Number(v.similarity ?? 0), String(v.detail || '').slice(0, 70)]) }
  const str = JSON.stringify(full)
  if (str.length <= budget) return str
  const lean = { c: counts }
  const leanStr = JSON.stringify(lean)
  return leanStr.length <= budget ? leanStr : JSON.stringify({ c: counts, trunc: true })
}
