// weaver 插件全链路验证（**默认走临时夹具库**，不触碰生产知识库）。
//
// 2026-09-10 改造：原实现直连生产 weaver-kb（检索路径的 access_count 写回落在生产库上）。
// 现默认使用 test/fixture.mjs 的临时库；要跑真实库自检，显式设置
// DSH_WEAVER_DB_ROOT=<生产库根>（注意：检索会写 access_count，不是纯只读自检）。
//
// 已知限制：本脚本 import ../index.mjs，需要宿主提供的 peer 依赖
// （@deepseek-ai/dsh-tools 等），裸仓库里没有 node_modules 时无法运行——
// 这是既有限制，与本次改动无关；纯检索层验证见 test/*.test.mjs。
import { apply } from '../index.mjs'
import { searchWeaver, getDbRoot } from '../lib/weaver-query.mjs'
import { useFixtureRoot, restoreFixture } from './fixture.mjs'

if (!process.env.DSH_WEAVER_DB_ROOT) {
  useFixtureRoot()
  console.log('mode: fixture（临时库）')
} else {
  console.log('mode: 真实库（DSH_WEAVER_DB_ROOT 已设置）')
}
console.log('db root:', getDbRoot())

const sections = []
const tools = {}
const ctx = {
  systemPrompt: { section: (s) => sections.push(s) },
  tools: { register: (t) => { tools[t.name] = t } },
}
apply(ctx, { maxLimit: 50, defaultLimit: 8 })
console.log('sections:', sections.map(s => s.name).join(', '))
console.log('tools:', Object.keys(tools).join(', '))
if (!tools.weaver_search || !tools.weaver_read) throw new Error('tools missing')

const r = await tools.weaver_search.execute({ query: '星神', limit: 3 })
console.log('\n===== weaver_search 输出 =====')
console.log(r.text)

const hits = searchWeaver({ query: '星神', limit: 1 })
const full = await tools.weaver_read.execute({ library: 'lore', id: hits[0].id })
console.log('\n===== weaver_read 输出（前 600 字） =====')
console.log(full.text.slice(0, 600))
console.log('\n=== weaver 全链路验证通过 ===')

restoreFixture()
