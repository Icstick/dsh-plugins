// Weaver knowledge-base query layer: FTS5 + LIKE search over the content
// libraries under $DSH_HOME/weaver-kb/db (see lib/dsh-home.mjs).
//
// Search strategy (2026-09-09 重写):
//   1) 查询分词 —— 英文按词切分，CJK 按标点切段并生成 2-gram 滑窗（保留整段作高权重词）。
//      旧实现把整串当短语，导致「weaver 清理 备份」这类多词查询必然零召回。
//   2) 逐词 FTS5 MATCH + LIKE 召回，按「命中词数 + 字段权重」计分合并。
//   3) 命中后 best-effort 累加 access_count / last_access（写失败不影响检索）；
//      **只对实际返回的条目计数**，库根目录可经 setDbRoot() 重定向（测试隔离用）。

import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { defaultDbRoot } from './dsh-home.mjs'

// 2026-09-11：lore 拆分后新增 verbatim（方舟剧情逐字文本 + 关卡信息）。
// 2026-10-04：**原来这里写死了「7007 条」，实测是 18,263 —— 漂移 2.6 倍。**
//   更糟的是那个数字不只活在这条注释里，它还进了**工具描述**（index.mjs），
//   等于让模型拿着一个错数字去估算检索范围。教训：**别把会变的量写进描述**。
// verbatim 只在显式指定时检索——它体量大且是原文，默认参与会淹掉结构化条目。
export const LIBRARIES = [
  'lore', 'project', 'hardware', 'software-code', 'software-config',
  'web', 'work-skill', 'workflow', 'verbatim',
]

/** 默认检索范围（不含 verbatim）。 */
export const DEFAULT_LIBRARIES = LIBRARIES.filter((l) => l !== 'verbatim')

/**
 * 某个库里有几条 —— **专供工具描述生成动态数字用**。
 *
 * 为什么需要它（2026-10-04）：工具的 description / 路由提示里硬编码着
 * 「verbatim holds 7007 Arknights story scripts」，而实测 **18,263**。
 * 那个数字**一直在误导**（模型拿它估算检索范围与是否值得查）。
 * 换成另一个写死的数字只是把下一次漂移推迟一点，所以改成**注册时现读**。
 *
 * fail-soft：读不到就返回 null，**让调用方退化成「不带数字的措辞」，绝不回退到旧数字**。
 * @param {string} library
 * @returns {number|null}
 */
export function countLibraryEntries(library) {
  try {
    const p = join(getDbRoot(), library + '.db')
    if (!existsSync(p)) return null
    const db = new DatabaseSync(p, { readOnly: true })
    try {
      const row = db.prepare('SELECT COUNT(*) AS c FROM entries').get()
      return row && typeof row.c === 'number' ? row.c : null
    } finally { db.close() }
  } catch { return null }
}

/**
 * 默认库根：$DSH_HOME/weaver-kb/db。
 * 2026-09-21 起不再写死绝对路径——此前是 'C:\Users\Administrator\.dsh\weaver-kb\db'，
 * 绑死用户名与盘符，B/W/C 上必然指向不存在的目录（插件装得上、检索静默查空）。
 * 回落链见 lib/dsh-home.mjs：显式入参 > $DSH_HOME > ~/.dsh，绝不回落到 cwd。
 */
export const DB_ROOT = defaultDbRoot()

/**
 * 生效中的库根目录。优先级：setDbRoot()（启动配置 / 测试）> $DSH_WEAVER_DB_ROOT > DB_ROOT。
 *
 * 历史：2026-09-10 引入 override 是为了**测试隔离**——此前测试直接读写生产库并累加
 * access_count，跑一次测试就改一次生产数据。测试建临时库后经 setDbRoot() 指过去。
 * 启动时 index.mjs 从 config.dbRoot 走同一个口子（进程生命周期内不需要还原）。
 */
let dbRootOverride = process.env.DSH_WEAVER_DB_ROOT || null

/** 当前生效的库根目录。 */
export function getDbRoot() {
  return dbRootOverride ?? DB_ROOT
}

/**
 * 覆盖库根目录，返回还原函数。
 * 只供测试/离线验证使用；调用方必须还原（fixture 用 try/finally 保证）。
 */
export function setDbRoot(root) {
  const prev = dbRootOverride
  dbRootOverride = root
  return () => { dbRootOverride = prev }
}

/** One scored search hit. */
export class Hit {
  constructor({ library, id, title, summary, source, tags, confidence, category, game, score, tokens, snippets }) {
    Object.assign(this, { library, id, title, summary, source, tags, confidence, category, game, score, tokens: tokens ?? [], snippets: snippets ?? [] })
  }
}

/**
 * 2026-09-11 新增：为命中条目生成 body 上下文片段。
 * 背景：搜索只回 summary，当命中其实发生在 body（原文/长文）里时，
 * 调用方看不到命中位置，只能再 read 一次——多一次往返，也更容易误判相关性。
 * 实现：只对**最终入选的 top hits**做定位（在 body 里找 token 首次出现处，
 * 取前后各约 width/2 字符），所以不增加全库扫描成本。
 */
function buildSnippets(entry, tokens, maxSnippets = 3, width = 120) {
  const body = String(entry?.body ?? '')
  if (!body || !Array.isArray(tokens) || tokens.length === 0) return []
  const lower = body.toLowerCase()
  const out = []
  const taken = []
  for (const tk of tokens) {
    if (out.length >= maxSnippets) break
    const t = String(tk).toLowerCase()
    if (t.length < 2) continue
    let idx = lower.indexOf(t)
    let guard = 0
    while (idx >= 0 && guard++ < 50) {
      const start = Math.max(0, idx - (width >> 1))
      const end = Math.min(body.length, idx + t.length + (width >> 1))
      if (!taken.some(([s, e]) => idx >= s && idx < e)) {
        const text = body.slice(start, end).replace(/\s+/g, ' ').trim()
        out.push((start > 0 ? '…' : '') + text + (end < body.length ? '…' : ''))
        taken.push([start, end])
        break
      }
      idx = lower.indexOf(t, idx + 1)
    }
  }
  return out
}

function normalizeLibraries(raw) {
  if (!raw) return DEFAULT_LIBRARIES
  const want = raw.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
  const bad = want.filter(w => !LIBRARIES.includes(w))
  if (bad.length > 0) throw new Error('unknown librar' + (bad.length > 1 ? 'ies' : 'y') + ': ' + bad.join(', ') + ' (available: ' + LIBRARIES.join(', ') + ')')
  return want
}

/**
 * LIKE 通配转义（2026-09-10 修复）。
 * 原实现把 % _ \ 前面加反斜杠，但**所有 SQL 都没有 ESCAPE 子句**，
 * 而 SQLite 的 LIKE 默认没有转义字符——于是反斜杠只是普通字符，
 * 该函数等于没起作用：搜字面 % 会得到空结果（实测：模式 "%\%%" 无 ESCAPE 时匹配 []）。
 * 现按 dsh-knowledge-recall/src/search.mjs 的既有约定改用 '!' 作转义字符
 * （反斜杠在 JS 字符串 → SQL 字面量 → ESCAPE 之间要穿三层转义，'!' 消除歧义），
 * 并在每条 LIKE 上补 ESCAPE '!'。
 */
export const LIKE_ESCAPE = '!'

function escapeLike(s) {
  return String(s).replace(/[%_!]/g, m => LIKE_ESCAPE + m)
}

function escapeFts(s) {
  return s.replace(/"/g, '""')
}

/** Strip CJK name separators so 阮梅 matches 阮·梅. */
function stripSep(s) {
  return s.replace(/[\u00b7\u30fb\u2022\s\u3000]/g, '')
}

const CJK_RE = /^[\u4e00-\u9fff\u3400-\u4dbf]+$/

/** CJK 单字停用词字符类（供整段切分用）：的/了/里/和/与… */
const CJK_STOP_CHARS = '的了是在和与或及也就都而并但又里中上下个把被给对从到为之有不很太再还我你他她它这那吗呢吧啊呀么着过得地要会能可'

/**
 * 停用词（2026-09-10）：中文单字助词与英文虚词不构成检索信号，
 * 留着只会让「命中词数」虚高、把评分带偏（例如「weaver 里清理备份的记录」里的「里」「的」）。
 */
const STOPWORDS = new Set([
  '的', '了', '是', '在', '和', '与', '或', '及', '也', '就', '都', '而', '并', '但', '又',
  '里', '中', '上', '下', '个', '把', '被', '给', '对', '从', '到', '为', '以', '之',
  '有', '没', '不', '很', '太', '再', '还', '我', '你', '他', '她', '它', '这', '那',
  '吗', '呢', '吧', '啊', '呀', '么', '着', '过', '得', '地', '要', '会', '能', '可',
  'the', 'a', 'an', 'of', 'to', 'and', 'or', 'is', 'are', 'was', 'were', 'be', 'in', 'on', 'at', 'for', 'with',
])

/**
 * Split a free-text query into recall tokens.
 * English/ASCII runs stay whole; CJK segments keep the full segment and gain
 * 2-gram windows (a full phrase hit ranks highest, partial words still recall).
 * Stopwords are dropped unless the whole query is a stopword (then it is kept).
 */
export function tokenizeQuery(query, maxTokens = 8) {
  const raw = (query ?? '').trim()
  if (raw.length === 0) return []
  const out = []
  const push = (t, { keepStopword = false } = {}) => {
    const v = t.trim()
    if (v.length === 0) return
    if (!keepStopword && STOPWORDS.has(v.toLowerCase())) return
    if (!out.includes(v)) out.push(v)
  }
  for (const seg of raw.split(/[\s,，、;；:：!！?？()（）\[\]【】"'“”‘’/\\|]+/)) {
    if (seg.length === 0) continue
    if (!CJK_RE.test(seg)) { push(seg); continue }
    // CJK：先按单字停用词切子段，再在子段内做 2-gram——
    // 否则「里清理备份的记录」会滑出「理备」「份的」这类跨词边界的噪声词。
    for (const part of seg.split(new RegExp('[' + CJK_STOP_CHARS + ']+')).filter(Boolean)) {
      if (part.length <= 3) { push(part); continue }
      push(part)
      for (let i = 0; i + 2 <= part.length; i++) push(part.slice(i, i + 2))
    }
  }
  // 整条查询都是停用词时不返回空（否则「的了」这类输入直接零召回而不是照常检索）
  if (out.length === 0) for (const seg of raw.split(/\s+/)) push(seg, { keepStopword: true })
  return out.slice(0, maxTokens)
}

/**
 * Best-effort access-count bump —— **这是检索路径上的写操作**（2026-09-10 注释更正：
 * 此前模块头与工具描述自称 "Read-only"，实际每次检索都会对命中的条目执行 UPDATE，
 * 属于契约自相矛盾；现按事实陈述：读路径 + 一条 best-effort 写回）。
 * Never throws: a read-only, busy or locked db must not break search. A short
 * busy_timeout plus one retry absorbs the common case where a concurrent reader
 * still holds the file.
 * @param rowids 只应传入**实际返回给调用方**的条目 rowid。
 */
function bumpAccess(dbPath, rowids) {
  if (rowids.length === 0) return 0
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const db = new DatabaseSync(dbPath)
      try {
        db.exec('PRAGMA busy_timeout = 3000')
        const stmt = db.prepare('UPDATE entries SET access_count = access_count + 1, last_access = ? WHERE rowid = ?')
        const ts = new Date().toISOString()
        let n = 0
        for (const r of rowids) n += stmt.run(ts, r).changes ?? 0
        return n
      } finally { db.close() }
    } catch (err) {
      if (attempt === 0) continue
      return 0
    }
  }
  return 0
}

/**
 * Search the weaver libraries.
 * @param query - the search text (multi-word / multi-CJK-phrase supported)
 * @param libraries - comma-separated library names or undefined for all
 * @param limit - max hits
 * @param includeBody - also scan body with LIKE (slower)
 */
/** 把 "a,b" / ['a','b'] / undefined 解析成小写 Set（空集返回 null）。 */
function toSet(v) {
  if (v == null) return null
  const arr = (Array.isArray(v) ? v : String(v).split(',')).map((s) => String(s).trim().toLowerCase()).filter(Boolean)
  return arr.length ? new Set(arr) : null
}

/** 二级过滤的判据集合：只对调用方真的传了的维度生效。 */
export function makeFilterSet({ game, category, nodeType } = {}) {
  const g = toSet(game), c = toSet(category), n = toSet(nodeType)
  if (!g && !c && !n) return null
  return { game: g, category: c, nodeType: n }
}

export function passesFilter(e, f) {
  if (!e || !f) return true
  if (f.game && !f.game.has(String(e.game ?? '').trim().toLowerCase())) return false
  if (f.category && !f.category.has(String(e.category ?? '').trim().toLowerCase())) return false
  if (f.nodeType && !f.nodeType.has(String(e.node_type ?? '').trim().toLowerCase())) return false
  return true
}

// 2026-10-14：加库内二级过滤（game / category / node_type）。
// 动机是实测出来的：自然语言问句会串库 —— 「记忆怎么写」命中半导体文档、「怎么排查慢」偏到
// Agent 工程；lore 内部 ak / endfield / hsr 三个游戏也互相串。
// 实现上只在回表后判一次，并把 FTS 召回量放大（recallMax），
// 这样 FTS / LIKE / 分隔符归一这三条召回路径的 SQL 一行都不用动。
export function searchWeaver({ query, libraries, limit = 8, includeBody = false, game, category, nodeType }) {
  const q = (query ?? '').trim()
  if (q.length === 0) throw new Error('query must be a non-empty string')
  if (q.length > 200) throw new Error('query must be at most 200 characters')
  const libs = normalizeLibraries(libraries)
  const max = Math.min(Math.max(limit, 1), 50)
  const filterSet = makeFilterSet({ game, category, nodeType })
  const recallMax = filterSet ? Math.min(max * 4, 200) : max
  const tokens = tokenizeQuery(q)
  if (tokens.length === 0) throw new Error('query must contain at least one searchable token')
  const normQ = stripSep(q).toLowerCase()
  const hits = []
  const seen = new Set()
  const touched = new Map() // lib -> Map<entryId, rowid>（只用于给**实际返回**的条目计数）

  for (const lib of libs) {
    const dbPath = join(getDbRoot(), lib + '.db')
    if (!existsSync(dbPath)) continue
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
      db.exec('PRAGMA busy_timeout = 3000')
      // per-token recall, merged by rowid
      const byRowid = new Map()
      for (const tk of tokens) {
        let ftsRows = []
        try {
          ftsRows = db.prepare(
            'SELECT rowid, bm25(entries_fts) AS rank FROM entries_fts WHERE entries_fts MATCH ? ORDER BY rank LIMIT ?'
          ).all('"' + escapeFts(tk) + '"', recallMax)
        } catch { /* malformed MATCH → LIKE only */ }
        for (const r of ftsRows) {
          const cur = byRowid.get(r.rowid) ?? { tokens: new Set(), ranks: [] }
          cur.tokens.add(tk)
          cur.ranks.push(r.rank)
          byRowid.set(r.rowid, cur)
        }
        const like = '%' + escapeLike(tk) + '%'
        const likeSql = 'WHERE title LIKE ? ESCAPE \'' + LIKE_ESCAPE + '\' OR summary LIKE ? ESCAPE \'' + LIKE_ESCAPE + '\' OR tags LIKE ? ESCAPE \'' + LIKE_ESCAPE + '\'' + (includeBody ? ' OR body LIKE ? ESCAPE \'' + LIKE_ESCAPE + '\'' : '')
        const params = includeBody ? [like, like, like, like] : [like, like, like]
        const likeRows = db.prepare('SELECT rowid, * FROM entries ' + likeSql + ' LIMIT 200').all(...params)
        for (const r of likeRows) {
          const cur = byRowid.get(r.rowid) ?? { tokens: new Set(), ranks: [] }
          cur.tokens.add(tk)
          cur.like = r
          byRowid.set(r.rowid, cur)
        }
      }

      // 分隔符无关的兜底：查「阮梅」也能命中标题「阮·梅造物」
      if (normQ.length >= 2) {
        const nLike = '%' + escapeLike(normQ) + '%'
        const nRows = db.prepare(
          "SELECT rowid, * FROM entries WHERE REPLACE(REPLACE(title, '·', ''), ' ', '') LIKE ? ESCAPE '" + LIKE_ESCAPE + "' OR REPLACE(REPLACE(summary, '·', ''), ' ', '') LIKE ? ESCAPE '" + LIKE_ESCAPE + "' LIMIT 200"
        ).all(nLike, nLike)
        for (const r of nRows) {
          const cur = byRowid.get(r.rowid) ?? { tokens: new Set(), ranks: [] }
          cur.normPhrase = true
          cur.like = r
          byRowid.set(r.rowid, cur)
        }
      }

      const rowids = []
      const localIds = []
      for (const [rowid, m] of byRowid) {
        const e = m.like ?? db.prepare('SELECT * FROM entries WHERE rowid = ?').get(rowid)
        if (!e) continue
        if (seen.has(lib + '/' + e.id)) continue
        if (filterSet && !passesFilter(e, filterSet)) continue
        seen.add(lib + '/' + e.id)
        const title = (e.title ?? '').toLowerCase()
        const summary = (e.summary ?? '').toLowerCase()
        const tags = (e.tags ?? '').toLowerCase()
        const nTitle = stripSep(title)
        const nSummary = stripSep(summary)
        let score = 0
        // full-phrase bonus (backwards compatible with single-keyword queries)
        if (normQ.length > 0) {
          if (nTitle.includes(normQ)) score += 100
          if (nSummary.includes(normQ)) score += 30
          if (tags.includes(q.toLowerCase())) score += 20
        }
        if (m.normPhrase) score += 60
        // per-token credit
        let tokenHits = 0
        for (const tk of m.tokens) {
          const t = tk.toLowerCase()
          let credited = false
          if (title.includes(t)) { score += 20; credited = true }
          if (summary.includes(t)) { score += 8; credited = true }
          if (tags.includes(t)) { score += 5; credited = true }
          if (credited) tokenHits++
        }
        score += tokenHits * 10
        if (m.ranks.length > 0) score += Math.max(0, 10 - Math.min(...m.ranks))
        hits.push(new Hit({
          library: lib, id: e.id, title: e.title, summary: e.summary,
          source: e.source, tags: e.tags, confidence: e.confidence,
          category: e.category, game: e.game, score,
          tokens: [...m.tokens],
        }))
        rowids.push(rowid)
        localIds.push(e.id)
      }
      // 记 id → rowid：access_count 只该累加给真正返回给调用方的条目，
      // 而不是本库的全部命中（旧实现传整份 rowids 给 bumpAccess，热度被系统性高估）。
      touched.set(lib, new Map(localIds.map((entryId, i) => [entryId, rowids[i]])))
    } finally {
      db.close()
    }
  }

  hits.sort((a, b) => b.score - a.score || a.library.localeCompare(b.library))
  const top = hits.slice(0, max)

  // best-effort: count what actually got returned as 'used' —— 按 id 精确取 rowid
  const topRowids = new Map()
  for (const h of top) {
    const byId = touched.get(h.library)
    const rowid = byId?.get(h.id)
    if (rowid === undefined) continue
    if (!topRowids.has(h.library)) topRowids.set(h.library, [])
    topRowids.get(h.library).push(rowid)
  }
  for (const [lib, rowids] of topRowids) {
    bumpAccess(join(getDbRoot(), lib + '.db'), rowids)
  }

  // body 片段：只对最终入选的条目回查一次 body（按库分组，每库一次连接）
  const byLib = new Map()
  for (const h of top) {
    if (!byLib.has(h.library)) byLib.set(h.library, [])
    byLib.get(h.library).push(h)
  }
  for (const [lib, list] of byLib) {
    const p = join(getDbRoot(), lib + '.db')
    if (!existsSync(p)) continue
    const db = new DatabaseSync(p, { readOnly: true })
    try {
      db.exec('PRAGMA busy_timeout = 5000')
      const stmt = db.prepare('SELECT body FROM entries WHERE id = ?')
      for (const h of list) {
        try { h.snippets = buildSnippets(stmt.get(h.id), h.tokens) } catch { h.snippets = [] }
      }
    } finally {
      db.close()
    }
  }
  return top
}

/** Read one entry's full body and bump its access counter. */
export function readWeaverEntry(library, id) {
  const lib = (library ?? '').trim().toLowerCase()
  if (!LIBRARIES.includes(lib)) throw new Error('unknown library "' + library + '" (available: ' + LIBRARIES.join(', ') + ')')
  const dbPath = join(getDbRoot(), lib + '.db')
  if (!existsSync(dbPath)) throw new Error('library file not found: ' + dbPath)
  const db = new DatabaseSync(dbPath, { readOnly: true })
  let entry
  let rowid
  try {
    const row = db.prepare('SELECT rowid, * FROM entries WHERE id = ?').get(id)
    if (row) { rowid = row.rowid; entry = { ...row }; delete entry.rowid }
  } finally {
    db.close()
  }
  if (rowid !== undefined) bumpAccess(dbPath, [rowid])
  return entry ?? null
}

/**
 * 写入 / 更新一条 weaver 条目（2026-11-14 补：库里此前只有读工具，没有写入路径）。
 *
 * FTS5 是 external content + 三个触发器（entries_ai / entries_ad / entries_au），
 * 所以这里只碰 entries 表，全文索引由 SQLite 自己同步 —— 不要手工写 entries_fts。
 *
 * 契约：library 必须在 LIBRARIES 白名单内；id/title/summary/body 必填；
 * id 已存在则 UPDATE（保留 created_at），否则 INSERT。失败抛错，不静默。
 */
export function writeWeaverEntry({
  library, id, title, summary, body,
  source = null, tags = [], confidence = 1.0,
  nodeType = null, category = '', game = '', language = null,
} = {}) {
  const lib = String(library ?? '').trim().toLowerCase()
  if (!LIBRARIES.includes(lib)) {
    throw new Error('unknown library "' + library + '"; available: ' + LIBRARIES.join(', '))
  }
  const miss = []
  if (!id) miss.push('id')
  if (!title) miss.push('title')
  if (!summary) miss.push('summary')
  if (!body) miss.push('body')
  if (miss.length) throw new Error('missing required field(s): ' + miss.join(', '))

  const dbPath = join(getDbRoot(), lib + '.db')
  if (!existsSync(dbPath)) throw new Error('library db not found: ' + dbPath)

  const tagJson = Array.isArray(tags) ? JSON.stringify(tags) : String(tags || '[]')
  const now = new Date().toISOString()
  const db = new DatabaseSync(dbPath)
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    // 九个库的 entries 列并不一致（hardware 有 protocol/device/bus_type，
    // web 有 url/fetched_at，work-skill 有 skill_type/period …）。
    // 所以这里**按库实际列取交集**，而不是假定 language 之类一定存在 ——
    // 2026-11-14 首测就撞上 work-skill 没有 language 列。
    const have = new Set(db.prepare('PRAGMA table_info(entries)').all().map((c) => c.name))
    const want = {
      title, summary, body, source,
      tags: tagJson, confidence, updated_at: now,
      node_type: nodeType, category: category || '', game: game || '',
      language,
    }
    const keys = Object.keys(want).filter((k) => have.has(k))
    const dropped = Object.keys(want).filter((k) => !have.has(k))
    const existing = db.prepare('SELECT id, created_at FROM entries WHERE id = ?').get(id)

    if (existing) {
      const sql = 'UPDATE entries SET ' + keys.map((k) => k + '=?').join(', ') + ' WHERE id=?'
      db.prepare(sql).run(...keys.map((k) => want[k]), id)
      return { id, action: 'updated', createdAt: existing.created_at, updatedAt: now, droppedColumns: dropped }
    }

    const insCols = ['id', 'created_at', ...keys]
    const insVals = {}
    for (const k of keys) insVals[k] = want[k]
    insVals.id = id
    insVals.created_at = now
    const sql = 'INSERT INTO entries (' + insCols.join(', ') + ') VALUES (' + insCols.map(() => '?').join(', ') + ')'
    db.prepare(sql).run(...insCols.map((k) => insVals[k]))
    return { id, action: 'created', createdAt: now, updatedAt: now, droppedColumns: dropped }
  } finally {
    db.close()
  }
}
// ── 读侧预算闸门（2026-09-23）──────────────────────────────────────────────
// 背景：weaver_read 原先无条件把整段 body 拼进结果 —— 最长条目 49,828 字
// （≈24,914 tokens），一次读取就能吃穿整段预算；8 库口径下正文 >5k 字的条目有 682 条。
// 检索面本来就已经只注入 title+summary（dsh-knowledge-recall），缺的是**读的时候给多少**。
// 设计：默认给 summary + 正文前 READ_PREVIEW_CHARS 字 + 明确提示；
//       full=true（CLI 上是 wv read --full）才给全文。常量收在这里，做单一事实源。
export const READ_PREVIEW_CHARS = 1200
export const READ_LONG_ENTRY_CHARS = 5000

/** 粗略 token 量级（中文按 ~2 字/token），只用于提示，不做预算判定。 */
export function approxTokens(chars) {
  return Math.round(Number(chars || 0) / 2)
}

/**
 * 把一条 weaver 条目渲染成给模型/终端看的文本。**纯函数**（不碰库、不写盘）。
 * @param entry  entries 行（至少含 title/id/body；可选 category/game/confidence/source/tags/updated_at/summary）
 * @param opts.library      库名（entry 里没有时用）
 * @param opts.full         true = 给全文；默认 false = 预览
 * @param opts.previewChars 预览字数，默认 READ_PREVIEW_CHARS
 */
export function renderEntryText(entry, opts = {}) {
  const body = String(entry?.body ?? '')
  const summary = String(entry?.summary ?? '')
  const lib = String(opts.library ?? entry?.library ?? '').trim().toLowerCase()
  const full = opts.full === true
  const previewChars = Number.isInteger(opts.previewChars) && opts.previewChars > 0 ? opts.previewChars : READ_PREVIEW_CHARS

  const head = [
    '# ' + (entry?.title || '(untitled)'),
    '',
    'library: ' + lib + ' | id: ' + entry?.id,
    'category: ' + (entry?.category || '') + ' | game: ' + (entry?.game || '') + ' | confidence: ' + (entry?.confidence ?? ''),
    'source: ' + (entry?.source || '(none)'),
    'tags: ' + (entry?.tags || '[]'),
    'updated_at: ' + (entry?.updated_at || ''),
    'body: ' + body.length + ' chars (~' + approxTokens(body.length) + ' tokens)' +
      (summary ? ' | summary: ' + summary.length + ' chars' : ' | summary: (none)'),
  ]

  if (full || body.length <= previewChars) return head.concat(['', body]).join('\n')

  const long = body.length > READ_LONG_ENTRY_CHARS
  return head.concat([
    '',
    '── summary（先读这个判断要不要读全文）──',
    summary || '(no summary)',
    '',
    '── body 前 ' + previewChars + ' 字（全文 ' + body.length + ' 字 ≈ ' + approxTokens(body.length) + ' tokens' + (long ? '，属长条目' : '') + '）──',
    body.slice(0, previewChars) + '…',
    '',
    '[已截断] 需要全文：weaver_read(library="' + lib + '", id="' + entry?.id + '", full=true)' +
      (long ? ' —— 长条目会占用大量上下文，确认确有必要再取。' : ''),
  ]).join('\n')
}