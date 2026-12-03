// dsh-weaver — local knowledge-base search tools for DeepSeek Harness.
//
// Tools:
//   weaver_search — cross-library search over ~/.dsh/weaver-kb (FTS5 + LIKE)
//   weaver_read   — read one entry's full body by library + id
//
// 读为主 + 一条 best-effort 写回（2026-09-10 契约更正）：检索读句柄一律
// readOnly: true、库根目录固定（不取自模型输入）；但命中后会对**实际返回**的条目
// 累加 access_count / last_access——这是一条写操作，写失败被静默吞掉、不影响检索。
// 此前的注释与工具描述声称 "Read-only"，与 lib/weaver-query.mjs 的 bumpAccess 直接矛盾。

// 2026-10-25 自包含化：defineTool 换成包内实现（src/lib/define-tool.mjs）。
// 原因：DSH loader 加载**子路径 entry**（dsh-knowledge/weaver）时，entry 里的
// `import '@deepseek-ai/*'` 解析不到且静默不挂载（wv-20261025-002）。
// schemastery 保留：cordis 4.0.5 的 resolveConfig 直接吃 Config['~standard'].validate，
// 普通对象 Config 会在挂载时抛 TypeError（实测见 README「schemastery 为什么还在」）；
// 它靠包内 node_modules 链接解析，见 scripts/link-schemastery.mjs。
import z from '@deepseek-ai/schemastery'
import { defineTool } from '../lib/define-tool.mjs'
import { appendFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { searchWeaver, readWeaverEntry, renderEntryText, READ_PREVIEW_CHARS, LIBRARIES, setDbRoot, getDbRoot, countLibraryEntries, EXPERIENCE_LIBRARIES, STALE_HINT_DAYS, ageDaysOf } from './lib/weaver-query.mjs'

export const name = 'tool-weaver'

export const inject = ['tools', 'systemPrompt']

const DEFAULT_LIMIT = 8
const MAX_LIMIT = 50

export const Config = z.object({
  /**
   * 知识库根目录（各库 .db 所在）。留空 = 自动推导：
   *   $DSH_WEAVER_DB_ROOT > $DSH_HOME/weaver-kb/db > ~/.dsh/weaver-kb/db
   * 2026-09-21 前这里写死成 A 机的绝对路径，B/W/C 上必然查空库。见 lib/dsh-home.mjs。
   */
  dbRoot: z.string().default(''),
  maxLimit: z.number().default(MAX_LIMIT),
  defaultLimit: z.number().default(DEFAULT_LIMIT),
  /**
   * 经验型条目（project / work-skill / workflow / software-config）超过这么多天没更新时，
   * 在搜索结果里加一行 stale 提示。0 = 关掉。默认 120 天。
   * 只标注，不改分、不截断、不改排序——理由见 lib/weaver-query.mjs 的 EXPERIENCE_LIBRARIES 注释。
   */
  staleHintDays: z.number().default(STALE_HINT_DAYS),
})

function clip(s, max = 200) {
  if (!s) return ''
  return s.length > max ? s.slice(0, max - 3) + '...' : s
}

/** 渲染一条命中。导出仅为可测（纯函数，不碰库）。 */
export function renderHit(hit, i, staleHintDays = STALE_HINT_DAYS) {
  const lines = [
    i + '. [' + hit.library + '] ' + (hit.title || '(untitled)'),
    '   - id: ' + hit.id,
    '   - summary: ' + clip(hit.summary),
    '   - category: ' + (hit.category || '') + (hit.game ? ', game: ' + hit.game : '') + (hit.confidence != null ? ', confidence: ' + hit.confidence : ''),
  ]
  if (hit.source) lines.push('   - source: ' + clip(hit.source, 120))
  if (hit.tags) lines.push('   - tags: ' + clip(hit.tags, 120))
  if (hit.tokens && hit.tokens.length > 0) lines.push('   - matched: ' + hit.tokens.join(' / '))
  if (hit.snippets && hit.snippets.length > 0) {
    for (const s of hit.snippets) lines.push('   - in body: ' + clip(s, 220))
  }
  if (staleHintDays > 0 && EXPERIENCE_LIBRARIES.includes(hit.library)) {
    const days = ageDaysOf(hit)
    if (days != null && days >= staleHintDays) {
      lines.push('   - stale: 最后更新 ' + (hit.updated_at || '(未知)') + '，距今 ' + Math.floor(days) + ' 天 —— 经验型条目，结论可能已漂移，用前先核')
    }
  }
  lines.push('   - score: ' + hit.score)
  return lines.join('\n')
}

export function apply(ctx, config) {
  // BUNDLE_MARKER：证明「这个包内 entry 真的被宿主加载过」，用于剪合体切换时区分新旧来源（2026-10-25）
  try {
    const dir = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'logs')
    mkdirSync(dir, { recursive: true })
    appendFileSync(join(dir, 'knowledge-bundle-load.jsonl'), JSON.stringify({ at: new Date().toISOString(), entry: 'dsh-knowledge/weaver', self: import.meta.url }) + '\n')
  } catch {}
  const maxLimit = config.maxLimit
  const defaultLimit = config.defaultLimit
  const staleHintDays = Number.isFinite(config.staleHintDays) ? config.staleHintDays : STALE_HINT_DAYS

  // 库根：显式配置优先，留空则走自动推导（$DSH_HOME/weaver-kb/db）。
  if (config.dbRoot && config.dbRoot.trim()) setDbRoot(config.dbRoot.trim())

  // 2026-10-04：verbatim 条数**现读**。
  // 原来这里（以及下面两处描述）写死「7007 条」，而实测 **18,263** —— 漂移 2.6 倍，
  // 且那个错数字一直在被模型拿来估算检索范围。换成另一个写死的数字只是推迟下次漂移，
  // 所以改成注册时现读；**读不到就退化成不带数字的措辞，绝不回退到旧数字**。
  const verbatimN = countLibraryEntries('verbatim')
  const verbatimPhrase = verbatimN === null
    ? 'verbatim Arknights story scripts'
    : 'verbatim (' + verbatimN.toLocaleString('en-US') + ' Arknights story scripts)'
  const verbatimPhraseLong = verbatimN === null
    ? 'verbatim holds verbatim Arknights story scripts and stage info'
    : 'verbatim holds ' + verbatimN.toLocaleString('en-US') + ' verbatim Arknights story scripts and stage info'

  ctx.systemPrompt.section({
    name: 'tool:weaver',
    order: 116,
    // 2026-09-11：补路由提示。lore 占语料 88%（九千余条），默认全库检索会被游戏数据稀释；
    // 这是唯一能常驻告知「技术查询请显式传 libraries」的位置。
    text: 'Use weaver_search to search the local Weaver knowledge base (db root: ' + getDbRoot() + ') before answering questions about game worldviews, character settings, lore, role-play projects, SillyTavern, or past project knowledge. Nine libraries exist: lore/project/hardware/software-code/software-config/web/work-skill/workflow plus verbatim. ' + verbatimPhraseLong + ' and is EXCLUDED from the default search — pass libraries="verbatim" only when you need original script text or citations. For non-game lookups pass the relevant libraries explicitly. Use weaver_read with a library and id to fetch an entry: by default it returns metadata + summary + the first ' + READ_PREVIEW_CHARS + ' chars of the body, which is enough to decide. Only pass full=true when you actually need the whole body (some entries run tens of thousands of chars and will consume a large part of the context). Cite the library and entry title when you use a hit. When a query is broad or natural-language rather than a term, narrow it instead of scanning everything: pass libraries, and/or filter inside them with game= (ak / endfield / hsr), category=, node_type=.',
  })

  ctx.tools.register(defineTool({
    name: 'weaver_search',
    description: 'Search the local Weaver knowledge base (9 SQLite libraries: lore/project/hardware/software-code/software-config/web/work-skill/workflow/verbatim) with FTS5 + LIKE matching over title/summary/tags. ' + verbatimPhrase + ' is excluded unless explicitly requested via libraries. Returns ranked hits with library, id, title, summary, source, tags, and confidence. Read-only for entry content; the returned hits get a best-effort access_count/last_access bump (usage hint only, never modifies content).',
    parameters: {
      query: { type: 'string', required: true, description: 'Search text; CJK substring matching is supported via LIKE fallback.' },
      libraries: { type: 'string', description: 'Comma-separated library names to search. Defaults to all libraries except verbatim. Available: ' + LIBRARIES.join(', ') + '.' },
      limit: { type: 'number', description: 'Maximum hits. Defaults to ' + defaultLimit + '; hard cap ' + maxLimit + '.' },
      include_body: { type: 'boolean', description: 'Also scan full entry bodies with LIKE (slower). Defaults to false.' },
      game: { type: 'string', description: 'Second-level filter inside the libraries: match the entry game field (e.g. ak / endfield / hsr). Comma-separated for several. Unset = no filter.' },
      category: { type: 'string', description: 'Second-level filter: match the category field (e.g. 检索工程 / 工作方法 / 安全工程). Comma-separated for several.' },
      node_type: { type: 'string', description: 'Second-level filter: match node_type (instruction / reference / model / config ...).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { text: { type: 'string', required: true } },
      },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    isConcurrencySafe: () => true,
    async execute(args) {
      const limit = args.limit === undefined ? defaultLimit : args.limit
      if (!Number.isInteger(limit) || limit < 1) throw new Error('limit must be a positive integer')
      if (limit > maxLimit) throw new Error('limit ' + limit + ' exceeds the ' + maxLimit + ' cap')
      const filterParts = []
      if (args.game) filterParts.push('game=' + args.game)
      if (args.category) filterParts.push('category=' + args.category)
      if (args.node_type) filterParts.push('node_type=' + args.node_type)
      const filterDesc = filterParts.length ? filterParts.join(' ') : ''
      const hits = searchWeaver({
        query: args.query,
        libraries: args.libraries,
        limit,
        includeBody: args.include_body === true,
        game: args.game,
        category: args.category,
        nodeType: args.node_type,
      })
      if (hits.length === 0) {
        return { text: 'No entries matched "' + args.query + '" in the weaver libraries' + (filterDesc ? ' under ' + filterDesc : '') + '. Try fewer/different keywords, drop the game/category/node_type filter, or enable include_body.' }
      }
      const lines = [
        'Weaver search: "' + args.query + '"' + (filterDesc ? ' [' + filterDesc + ']' : '') + ' — ' + hits.length + ' hit(s)',
        '',
        ...hits.map((h, i) => renderHit(h, i + 1, staleHintDays)),
        '',
        'Use weaver_read with the library and id to fetch a full entry.',
      ]
      return { text: lines.join('\n') }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'weaver_read',
    description: 'Read one entry from the local Weaver knowledge base by library and entry id. Returns metadata + summary + a short body preview by default (entries can be tens of thousands of chars); pass full=true to get the whole body. Read-only for entry content; the entry gets a best-effort access_count/last_access bump (usage hint only, never modifies content).',
    parameters: {
      library: { type: 'string', required: true, description: 'Library name: ' + LIBRARIES.join(', ') + '.' },
      id: { type: 'string', required: true, description: 'Entry id (from weaver_search results).' },
      full: { type: 'boolean', description: 'Return the entire body instead of a ' + READ_PREVIEW_CHARS + '-char preview. Defaults to false; long entries will consume a lot of context.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { text: { type: 'string', required: true } },
      },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    isConcurrencySafe: () => true,
    async execute(args) {
      const entry = readWeaverEntry(args.library, args.id)
      if (!entry) return { text: 'No entry with id "' + args.id + '" in library "' + args.library + '".' }
      // 读侧预算闸门：默认预览（renderEntryText 是 lib 里的纯函数，便于单测）
      return { text: renderEntryText(entry, { library: args.library, full: args.full === true }) }
    },
  }))
}

// 2026-10-25：合体后作为子路径 entry（dsh-knowledge/weaver）被加载时，
// DSH 的 loader 要求模块暴露 **default 对象**（见 dsh-diag-port / resume-agent 的教训：
// 「没有 default ⇒ 装载失败、路由 404 且静默」）。原包根加载分支能容忍缺 default，
// 子路径分支不能 —— 这是合体时暴露出来的第一处差异。
export default { name, inject, Config, apply }
