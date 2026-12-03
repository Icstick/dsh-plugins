// src/checkpoint-lint.mjs —— B20 M4 层①：检查点工件的机器 lint
//
// M4 把「对账」拆三层（计划书 D-rev）：机器 lint → 换模型/换口径的语义对账 → 探针门禁。
// 本模块只做第一层，也是唯一能给出**确定判据**的一层：
//   · 结构错（缺字段、枚举越界、类型不对）——硬错误
//   · 证据缺（decision 无 source、dropped 无 recover、artifact 无 ref）——硬错误
//   · 诚实标注（intent/next = 未记录）——不是错，是现状，按 warning 记
//
// 为什么这层值得先做：M3 的工件现在是「写出来就没人验」，散文摘要至少还能靠锚点碰运气，
// 工件连碰运气的机会都没有。没有 lint，D2「没有 recover 的 dropped = 校验失败」只是个形容词。
//
// 边界（铁律 2）：
//   · 不判断内容对不对（那是层②），只判断「字段在不在、结构对不对、证据有没有」。
//   · 不在折叠路径抛错——折叠已经提交，抛错等于用新故障掩盖旧故障（同 M5）。
//   · 不做跨机 stat（pointer-lint.mjs 已经定了这条：跨机折叠会误杀）。

/** 指针类型枚举（D-rev：类型化指针） */
export const ARTIFACT_KINDS = ['file', 'session-seq', 'ledger', 'weaver', 'url', 'commit']

/** 约束权威枚举（ACP 的 authority 词汇的子集 + unknown） */
export const AUTHORITIES = ['user_explicit', 'user_correction', 'system_policy', 'unknown']

/** 丢弃原因枚举（D1 的 dropped.why） */
export const DROP_REASONS = ['redundant', 'superseded', 'low-value', 'budget', 'other']

/** 顶层必须存在的字段（缺一个就是结构错） */
const REQUIRED_FIELDS = ['checkpoint', 'session', 'fold', 'time', 'intent', 'decisions', 'open', 'artifacts', 'constraints', 'dropped', 'next']

/** 控制字符判定：允许换行/回车/制表，其余 C0 与 DEL 视为注入/畸形 */
function hasCtrl(s) {
  for (const ch of s) {
    const c = ch.codePointAt(0)
    if ((c < 32 && c !== 9 && c !== 10 && c !== 13) || c === 127) return true
  }
  return false
}

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function str(v) {
  return typeof v === 'string' ? v : ''
}

/**
 * 对一份 CHECKPOINT 工件做机器校验。
 *
 * @param {object} cp
 * @param {{
 *   maxFieldChars?: number, maxTotalChars?: number,
 *   requireRecorded?: boolean,
 *   artifactKinds?: string[], authorities?: string[],
 * }} [opts]
 * @returns {{ok:boolean, checked:number, errors:Array<{code:string,path:string,message:string}>, warnings:Array<{code:string,path:string,message:string}>}}
 */
export function lintCheckpoint(cp, opts = {}) {
  const errors = []
  const warnings = []
  const maxField = Number.isFinite(opts.maxFieldChars) ? opts.maxFieldChars : 4000
  const maxTotal = Number.isFinite(opts.maxTotalChars) ? opts.maxTotalChars : 12000
  const kinds = Array.isArray(opts.artifactKinds) && opts.artifactKinds.length ? opts.artifactKinds : ARTIFACT_KINDS
  const auths = Array.isArray(opts.authorities) && opts.authorities.length ? opts.authorities : AUTHORITIES
  const err = (code, path, message) => errors.push({ code, path, message })
  const warn = (code, path, message) => warnings.push({ code, path, message })

  if (!isObj(cp)) {
    err('CP_NOT_OBJECT', '$', '工件不是对象')
    return { ok: false, checked: 0, errors, warnings }
  }

  for (const f of REQUIRED_FIELDS) {
    if (!(f in cp)) err('CP_MISSING_FIELD', f, '缺字段 ' + f)
  }
  if (cp.checkpoint !== 'v1') err('CP_VERSION', 'checkpoint', '版本必须是 v1，实际 ' + String(cp.checkpoint))
  if (!str(cp.session).trim()) err('CP_SESSION_EMPTY', 'session', 'session 为空')
  if (!Number.isInteger(cp.fold) && cp.fold !== '未记录') err('CP_FOLD_INVALID', 'fold', 'fold 必须是整数或「未记录」')

  // 诚实标注：不是错，是 M3 阶段的现状；开 requireRecorded 才升级成错
  for (const [field, code] of [['intent', 'CP_INTENT_UNRECORDED'], ['next', 'CP_NEXT_UNRECORDED']]) {
    if (str(cp[field]).trim() === '未记录') {
      if (opts.requireRecorded) err(code, field, field + ' 未记录（严格模式）')
      else warn(code, field, field + ' 未记录——M4 抽取步骤未接，属预期')
    } else if (!str(cp[field]).trim()) {
      err('CP_FIELD_EMPTY', field, field + ' 为空字符串（应为内容或「未记录」）')
    }
  }

  let checked = 0

  // decisions：每条必须有 what 与 source（风险 1：模型幻觉填字段 → 无源即拒）
  const decisions = Array.isArray(cp.decisions) ? cp.decisions : []
  if ('decisions' in cp && !Array.isArray(cp.decisions)) err('CP_TYPE', 'decisions', 'decisions 必须是数组')
  decisions.forEach((d, i) => {
    checked += 1
    const p = 'decisions[' + i + ']'
    if (!isObj(d)) return err('DEC_NOT_OBJECT', p, '决策项不是对象')
    if (!str(d.what).trim()) err('DEC_NO_WHAT', p + '.what', '缺 what')
    if (!str(d.source).trim()) err('DEC_NO_SOURCE', p + '.source', '缺 source（无源即拒）')
  })

  // pitfalls：坑不是决策，但同样要 what + source（无源即拒，理由同 decisions）
  const pitfalls = Array.isArray(cp.pitfalls) ? cp.pitfalls : []
  if ('pitfalls' in cp && !Array.isArray(cp.pitfalls)) err('CP_TYPE', 'pitfalls', 'pitfalls 必须是数组')
  pitfalls.forEach((d, i) => {
    checked += 1
    const p = 'pitfalls[' + i + ']'
    if (!isObj(d)) return err('PIT_NOT_OBJECT', p, '踩坑项不是对象')
    if (!str(d.what).trim()) err('PIT_NO_WHAT', p + '.what', '缺 what')
    if (!str(d.source).trim()) err('PIT_NO_SOURCE', p + '.source', '缺 source（无源即拒）')
  })

  // dropped：D2 硬规则——没有 recover 的 dropped = 校验失败
  const dropped = Array.isArray(cp.dropped) ? cp.dropped : []
  if ('dropped' in cp && !Array.isArray(cp.dropped)) err('CP_TYPE', 'dropped', 'dropped 必须是数组')
  dropped.forEach((d, i) => {
    checked += 1
    const p = 'dropped[' + i + ']'
    if (!isObj(d)) return err('DROP_NOT_OBJECT', p, '丢弃项不是对象')
    if (!str(d.what).trim()) err('DROP_NO_WHAT', p + '.what', '缺 what')
    if (!str(d.recover).trim()) err('DROP_NO_RECOVER', p + '.recover', '缺 recover 指针（没有回取入口就不许丢）')
    if (d.why != null && !DROP_REASONS.includes(String(d.why))) err('DROP_BAD_WHY', p + '.why', 'why 不在枚举内: ' + String(d.why))
  })

  // artifacts：指针必须类型合法、ref 非空
  const artifacts = Array.isArray(cp.artifacts) ? cp.artifacts : []
  if ('artifacts' in cp && !Array.isArray(cp.artifacts)) err('CP_TYPE', 'artifacts', 'artifacts 必须是数组')
  artifacts.forEach((a, i) => {
    checked += 1
    const p = 'artifacts[' + i + ']'
    if (!isObj(a)) return err('ART_NOT_OBJECT', p, '指针不是对象')
    if (!kinds.includes(String(a.kind))) err('ART_BAD_KIND', p + '.kind', 'kind 不在枚举内: ' + String(a.kind))
    if (!str(a.ref).trim()) err('ART_NO_REF', p + '.ref', '缺 ref')
  })

  // constraints：权威枚举 + 文本非空
  const constraints = Array.isArray(cp.constraints) ? cp.constraints : []
  if ('constraints' in cp && !Array.isArray(cp.constraints)) err('CP_TYPE', 'constraints', 'constraints 必须是数组')
  constraints.forEach((c, i) => {
    checked += 1
    const p = 'constraints[' + i + ']'
    if (!isObj(c)) return err('CON_NOT_OBJECT', p, '约束项不是对象')
    if (!str(c.text).trim()) err('CON_NO_TEXT', p + '.text', '缺 text')
    if (c.authority != null && !auths.includes(String(c.authority))) err('CON_BAD_AUTHORITY', p + '.authority', 'authority 不在枚举内: ' + String(c.authority))
  })

  // open：问题非空
  const open = Array.isArray(cp.open) ? cp.open : []
  if ('open' in cp && !Array.isArray(cp.open)) err('CP_TYPE', 'open', 'open 必须是数组')
  open.forEach((o, i) => {
    checked += 1
    const p = 'open[' + i + ']'
    if (!isObj(o)) return err('OPEN_NOT_OBJECT', p, '未决项不是对象')
    if (!str(o.question).trim()) err('OPEN_NO_QUESTION', p + '.question', '缺 question')
  })

  // 膨胀防护：单字段长度、控制字符、工件总长
  const walk = (v, path) => {
    if (typeof v === 'string') {
      if (v.length > maxField) err('FIELD_TOO_LONG', path, '字段超长 ' + v.length + ' > ' + maxField)
      if (hasCtrl(v)) err('CTRL_CHARS', path, '含控制字符')
      return
    }
    if (Array.isArray(v)) return v.forEach((x, i) => walk(x, path + '[' + i + ']'))
    if (isObj(v)) return Object.keys(v).forEach((k) => walk(v[k], path ? path + '.' + k : k))
  }
  for (const k of ['intent', 'next']) walk(cp[k], k)
  decisions.forEach((d, i) => walk(d, 'decisions[' + i + ']'))
  pitfalls.forEach((d, i) => walk(d, 'pitfalls[' + i + ']'))
  dropped.forEach((d, i) => walk(d, 'dropped[' + i + ']'))
  artifacts.forEach((a, i) => walk(a, 'artifacts[' + i + ']'))
  constraints.forEach((c, i) => walk(c, 'constraints[' + i + ']'))
  open.forEach((o, i) => walk(o, 'open[' + i + ']'))

  let total = 0
  try { total = JSON.stringify(cp).length } catch { total = 0 }
  if (total > maxTotal) err('CP_TOO_BIG', '$', '工件总长 ' + total + ' > ' + maxTotal)

  return { ok: errors.length === 0, checked, errors, warnings, totalChars: total }
}

/**
 * 一行摘要，给审计 detail 用。空结果不编数字。
 * @param {{ok:boolean, checked:number, errors:Array, warnings:Array}} r
 */
export function summarizeLint(r) {
  if (!r) return 'lint=unavailable'
  return 'lint=' + (r.ok ? 'ok' : 'fail') + ' checked=' + r.checked + ' errors=' + r.errors.length + ' warnings=' + r.warnings.length
}

/**
 * 从审计行汇总「工件自检」的通过情况（给 /context-maid status 用）。
 *
 * 为什么不只报最近一次：B12 的教训——只看最近一条会得出与全体相反的结论。
 * 也不只报总数：通过的份数会把「有 3 份结构烂了」平均掉，必须单列未过的那几次。
 *
 * @param {Array<{op?:string, ts?:any, detail?:string}>} rows 审计行（新到旧或旧到新皆可）
 * @returns {{total:number, pass:number, fail:number, lastBad:{fold:any, errors:Array}|null}}
 */
export function summarizeLintHistory(rows) {
  let total = 0
  let pass = 0
  let lastBad = null
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || r.op !== 'status') continue
    let d = null
    try { d = JSON.parse(String(r.detail ?? '')) } catch { continue }
    if (!d) continue
    if (d.kind === 'checkpoint' && d.lint) {
      total += 1
      if (d.lint.ok) pass += 1
    } else if (d.kind === 'checkpoint-lint') {
      lastBad = { fold: d.fold ?? null, errors: Array.isArray(d.errors) ? d.errors : [] }
    }
  }
  return { total, pass, fail: total - pass, lastBad }
}

export default { ARTIFACT_KINDS, AUTHORITIES, DROP_REASONS, lintCheckpoint, summarizeLint, summarizeLintHistory }
