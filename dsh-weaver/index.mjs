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

import { defineTool } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import { searchWeaver, readWeaverEntry, writeWeaverEntry, renderEntryText, READ_PREVIEW_CHARS, LIBRARIES, setDbRoot, getDbRoot, countLibraryEntries } from './lib/weaver-query.mjs'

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
})

function clip(s, max = 200) {
  if (!s) return ''
  return s.length > max ? s.slice(0, max - 3) + '...' : s
}

function renderHit(hit, i) {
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
  lines.push('   - score: ' + hit.score)
  return lines.join('\n')
}

export function apply(ctx, config) {
  const maxLimit = config.maxLimit
  const defaultLimit = config.defaultLimit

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
        ...hits.map((h, i) => renderHit(h, i + 1)),
        '',
        'Use weaver_read with the library and id to fetch a full entry.',
      ]
      return { text: lines.join('\n') }
    },
  }))


  ctx.tools.register(defineTool({
    name: 'weaver_write',
    description: 'Create or update one entry in the local Weaver knowledge base. Requires library/id/title/summary/body; id already present means UPDATE (created_at preserved). The FTS5 index is maintained by SQLite triggers, so no manual reindex is needed. Returns created/updated plus the timestamps.',
    parameters: {
      library: { type: 'string', required: true, description: 'Library name: ' + LIBRARIES.join(', ') + '.' },
      id: { type: 'string', required: true, description: 'Stable entry id (e.g. mio-novelai-20261114). Reuse it to update.' },
      title: { type: 'string', required: true, description: 'Entry title.' },
      summary: { type: 'string', required: true, description: 'One-paragraph summary; this is what search surfaces.' },
      body: { type: 'string', required: true, description: 'Full markdown body.' },
      source: { type: 'string', description: 'Where it came from (URL / file path / session).' },
      tags: { type: 'string', description: 'JSON array string, e.g. ["novelai","api"].' },
      confidence: { type: 'number', description: '0..1, default 1.0.' },
      node_type: { type: 'string', description: 'instruction / reference / model / config ...' },
      category: { type: 'string', description: 'Second-level category, e.g. 编程实践 / 检索工程.' },
      game: { type: 'string', description: 'ak / endfield / hsr, empty if not game-related.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { text: { type: 'string', required: true } },
      },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    isConcurrencySafe: () => false,
    async execute(args) {
      let tags = []
      if (args.tags) {
        try { tags = JSON.parse(args.tags) } catch { tags = String(args.tags).split(',').map((s) => s.trim()).filter(Boolean) }
      }
      const r = writeWeaverEntry({
        library: args.library, id: args.id, title: args.title,
        summary: args.summary, body: args.body,
        source: args.source ?? null, tags,
        confidence: args.confidence ?? 1.0,
        nodeType: args.node_type ?? null,
        category: args.category ?? '',
        game: args.game ?? '',
      })
      return { text: 'weaver_write ' + r.action + ': [' + args.library + '] ' + r.id +
        '\n  created_at: ' + r.createdAt + '\n  updated_at: ' + r.updatedAt +
        '\n  title: ' + args.title }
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
