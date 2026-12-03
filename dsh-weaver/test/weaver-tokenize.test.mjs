// node --test：多词召回、停用词、LIKE 转义、访问计数（**临时夹具库**）。
//
// 2026-09-10 改造：原实现直连生产知识库并累加 access_count（跑一次测试改一次生产数据），
// 现全部改为 fixture 临时库；并补上「只对实际返回的条目计数」与「LIKE 转义真的生效」两条回归。
import test from 'node:test'
import assert from 'node:assert/strict'
import { searchWeaver, readWeaverEntry, tokenizeQuery, getDbRoot } from '../lib/weaver-query.mjs'
import { useFixtureRoot, restoreFixture, accessCount } from './fixture.mjs'

useFixtureRoot()
test.after(() => { restoreFixture() })

test('tokenizeQuery: 英文按词、CJK 整段 + 2-gram', () => {
  assert.deepEqual(tokenizeQuery('weaver'), ['weaver'])
  const t = tokenizeQuery('weaver 清理 备份')
  assert.ok(t.includes('weaver'))
  assert.ok(t.includes('清理'))
  assert.ok(t.includes('备份'))
  const cjk = tokenizeQuery('记忆系统')
  assert.ok(cjk.includes('记忆系统'), '整段保留')
  assert.ok(cjk.includes('记忆'))
  assert.ok(cjk.includes('忆系'))
})

test('多词查询不再零召回（旧实现必然 0 命中）', () => {
  for (const q of ['weaver 清理 备份', '记忆系统 蒸馏', '知识库 维护 流程', 'SQLite 备份']) {
    const hits = searchWeaver({ query: q, limit: 5 })
    assert.ok(hits.length > 0, 'expected hits for ' + q)
  }
})

test('单关键词行为保持', () => {
  const hits = searchWeaver({ query: '星神', libraries: 'lore', limit: 3 })
  assert.ok(hits.length > 0)
  assert.equal(hits[0].library, 'lore')
})

test('access_count 接线：search 后计数递增', () => {
  const hits = searchWeaver({ query: '匹诺康尼', limit: 1 })
  assert.ok(hits.length > 0)
  const before = accessCount(hits[0].library, hits[0].id)
  assert.ok(before, 'entry must exist')
  searchWeaver({ query: '匹诺康尼', limit: 1 })
  const after = accessCount(hits[0].library, hits[0].id)
  assert.ok(after.access_count > before.access_count, 'access_count should increase: ' + before.access_count + ' → ' + after.access_count)
  assert.ok(after.last_access, 'last_access should be set')
})

test('access_count 接线：weaver_read 后计数递增', () => {
  const hits = searchWeaver({ query: '匹诺康尼', libraries: 'lore', limit: 1 })
  const before = accessCount('lore', hits[0].id)
  const entry = readWeaverEntry('lore', hits[0].id)
  assert.ok(entry.body.length > 5)
  const after = accessCount('lore', hits[0].id)
  assert.ok(after.access_count > before.access_count)
})

test('access_count 只累加给「实际返回」的条目（旧实现把全库命中都记了）', () => {
  // lore 夹具里 8 条都以「星神」开头；limit=1 只有 1 条真正返回给调用方。
  const before = new Map()
  for (const id of ['wv-20260101-004', 'wv-20260101-005', 'wv-20260101-006', 'wv-20260101-007', 'wv-20260101-008']) {
    before.set(id, accessCount('lore', id).access_count)
  }
  const hits = searchWeaver({ query: '星神', libraries: 'lore', limit: 1 })
  assert.equal(hits.length, 1)
  const bumped = [...before.keys()].filter(id => accessCount('lore', id).access_count > before.get(id))
  assert.deepEqual(bumped, [], '未返回的命中行不应被计数，却被写了：' + bumped.join(', '))
  assert.ok(accessCount('lore', hits[0].id).access_count > 0, '返回的那条应被计数')
})

test('LIKE 转义生效：字面 % 能被搜到（无 ESCAPE 子句时必然 0 命中）', () => {
  const hits = searchWeaver({ query: '%', libraries: 'work-skill', limit: 5 })
  assert.ok(hits.some(h => h.id === 'wv-20260102-004'), '字面 % 应命中「命中率 100% 的假象」，实际: ' + hits.map(h => h.id).join(','))
})

test('LIKE 转义生效：字面 _ 能被搜到（无 ESCAPE 子句时必然 0 命中）', () => {
  const hits = searchWeaver({ query: 'snake_case', libraries: 'work-skill', limit: 5 })
  assert.ok(hits.some(h => h.id === 'wv-20260102-005'), '字面 _ 应命中「snake_case 命名约定」，实际: ' + hits.map(h => h.id).join(','))
})

test('LIKE 转义负例：转义字符本身不泄漏为通配（! 被当字面量搜索时不应全库命中）', () => {
  // 转义字符是 '!'：查 '!' 时若转义写错（未把 '!' 自身转义），模式会退化成「匹配任意串」
  const hits = searchWeaver({ query: '!', libraries: 'lore', limit: 5 })
  assert.equal(hits.length, 0, 'lore 夹具里没有含字面 ! 的条目，不应有命中')
})

test('停用词：单字助词不进入 token', () => {
  const t = tokenizeQuery('weaver 里清理备份的记录')
  assert.ok(t.includes('weaver'))
  assert.ok(t.includes('备份'))
  assert.ok(!t.includes('里'), '单字停用词应剔除')
  assert.ok(!t.includes('的'), '单字停用词应剔除')
  assert.ok(!t.includes('份的'))
  assert.ok(!t.includes('的记'))
})

test('停用词：整条查询都是停用词时不返回空', () => {
  const t = tokenizeQuery('的了')
  assert.ok(t.length > 0, '否则这类输入会直接零召回而不是照常检索')
})

test('停用词：专业词不受影响', () => {
  const t = tokenizeQuery('记忆系统的蒸馏失败了')
  assert.ok(t.includes('记忆系统'))
  assert.ok(t.includes('蒸馏'))
  assert.ok(!t.includes('的'))
})

test('夹具隔离：检索期间的库根是临时目录，不是生产库', () => {
  searchWeaver({ query: '星神', limit: 1 })
  assert.ok(!getDbRoot().toLowerCase().includes('weaver-kb'), '不应指向生产库：' + getDbRoot())
})
