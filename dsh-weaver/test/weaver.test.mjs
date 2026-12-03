// node --test：weaver 检索层行为（**临时夹具库**，不触碰生产知识库）。
//
// 2026-09-10 改造：原实现直连 C:\Users\Administrator\.dsh\weaver-kb\db 做检索，
// 而检索路径带一条 best-effort 写回（UPDATE entries SET access_count …），
// 跑一次测试就改一次生产数据。现全部改为 fixture 临时库。
import test from 'node:test'
import assert from 'node:assert/strict'
import { searchWeaver, readWeaverEntry, getDbRoot, DB_ROOT } from '../lib/weaver-query.mjs'
import { useFixtureRoot, restoreFixture } from './fixture.mjs'

// 模块加载即切到临时库：任何一条用例漏了夹具都不会写生产
const FIXTURE_ROOT = useFixtureRoot()

test.before(() => { useFixtureRoot() })
test.after(() => { restoreFixture() })

test('测试全程指向临时夹具库，生产库路径未被使用', () => {
  assert.equal(getDbRoot(), FIXTURE_ROOT)
  assert.notEqual(getDbRoot(), DB_ROOT)
  assert.ok(getDbRoot().toLowerCase().includes('temp') || getDbRoot().toLowerCase().includes('tmp'), '库根应在临时目录：' + getDbRoot())
})

test('search 中文关键词命中 lore 库（星神）', () => {
  const hits = searchWeaver({ query: '星神', libraries: 'lore', limit: 5 })
  assert.ok(hits.length > 0, 'expected hits')
  assert.equal(hits[0].library, 'lore')
  assert.ok(hits[0].title.includes('星神'))
})

test('search 返回结构化字段', () => {
  const hits = searchWeaver({ query: '阮梅', limit: 3 })
  assert.ok(hits.length > 0)
  for (const h of hits) {
    assert.ok(h.id && h.title && h.summary !== undefined)
    assert.equal(typeof h.confidence, 'number')
  }
  assert.equal(hits[0].id, 'wv-20260101-002', '「阮梅」应经分隔符归一命中「阮·梅造物」')
})

test('指定库检索 workflow', () => {
  const hits = searchWeaver({ query: 'workflow', libraries: 'workflow', limit: 5 })
  assert.ok(hits.length >= 1, '夹具 workflow 库有 1 条，应至少命中 1')
  for (const h of hits) assert.equal(h.library, 'workflow')
})

test('weaver_read 读取全文', () => {
  const hits = searchWeaver({ query: '星神', libraries: 'lore', limit: 1 })
  assert.ok(hits.length > 0)
  const entry = readWeaverEntry('lore', hits[0].id)
  assert.ok(entry.body.length > 10)
  assert.equal(entry.id, hits[0].id)
})

test('二级过滤：game 收窄（星神：未过滤 6 条 → hsr 只剩 3 条）', () => {
  const all = searchWeaver({ query: '星神', libraries: 'lore', limit: 10 })
  assert.ok(all.length >= 6, '未过滤时应命中 6 条以上，实际 ' + all.length)
  const hsr = searchWeaver({ query: '星神', libraries: 'lore', limit: 10, game: 'hsr' })
  assert.ok(hsr.length > 0, 'game=hsr 应有命中')
  for (const h of hsr) assert.equal(String(h.game).toLowerCase(), 'hsr')
  assert.ok(hsr.length < all.length, '过滤后应少于未过滤')
})

test('二级过滤：category / 多值 game / 零命中', () => {
  const byCat = searchWeaver({ query: '星神', libraries: 'lore', limit: 10, category: '世界观' })
  assert.ok(byCat.length > 0)
  for (const h of byCat) assert.equal(h.category, '世界观')
  const multi = searchWeaver({ query: '星神', libraries: 'lore', limit: 10, game: 'ak,endfield' })
  assert.ok(multi.length > 0, '多值 game 应有命中')
  for (const h of multi) assert.ok(['ak', 'endfield'].includes(String(h.game).toLowerCase()))
  assert.equal(searchWeaver({ query: '星神', libraries: 'lore', limit: 10, game: 'no-such-game' }).length, 0)
})

test('未知库报错', () => {
  assert.throws(() => searchWeaver({ query: 'x', libraries: 'nope' }), /unknown librar/)
})

test('readWeaverEntry 未知库报错 / 未知 id 返回 null', () => {
  assert.throws(() => readWeaverEntry('nope', 'x'), /unknown library/)
  assert.equal(readWeaverEntry('lore', 'no-such-id'), null)
})
