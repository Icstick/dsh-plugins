import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Hit, ageDaysOf, EXPERIENCE_LIBRARIES, STALE_HINT_DAYS } from '../src/weaver/lib/weaver-query.mjs'
import { renderHit } from '../src/weaver/index.mjs'

// 2026-11-03：经验时效标记。
// 起因：外部实验（南竹0v0 的"记忆沉底"）提出按访问时间降权。
// 我们实测后没有照抄——read 计数是脏信号，资料库的价值由查询相关性决定——
// 只保留"经验型条目过期了要提示"这一层。见 lib/weaver-query.mjs 的注释。

const DAY = 86400000
const ago = (d) => new Date(Date.now() - d * DAY).toISOString()

function hit(over = {}) {
  return new Hit({ library: 'work-skill', id: 'x', title: 't', summary: 's', score: 9, ...over })
}

test('ageDaysOf：可解析时间戳按天算；不可解析返回 null（不标注）', () => {
  const now = Date.parse('2026-11-03T00:00:00Z')
  assert.equal(Math.round(ageDaysOf({ updated_at: '2026-10-04T00:00:00Z' }, now)), 30)
  assert.equal(ageDaysOf({ created_at: '2026-11-03T00:00:00Z' }, now), 0)
  assert.equal(ageDaysOf({ updated_at: '' }, now), null)
  assert.equal(ageDaysOf({}, now), null)
  assert.equal(ageDaysOf({ updated_at: 'not-a-date' }, now), null)
  // 未来时间戳不应产生负数
  assert.equal(ageDaysOf({ updated_at: '2026-12-03T00:00:00Z' }, now), 0)
})

test('renderHit：经验型库 + 超期 → 加一行 stale；不改动分数行', () => {
  const text = renderHit(hit({ library: 'work-skill', updated_at: ago(200) }), 1)
  assert.match(text, /- stale: /)
  assert.match(text, /200 天|199 天/)
  assert.match(text, /- score: 9/, '分数行必须还在且未被改写')
})

test('renderHit：资料型库（lore / verbatim / hardware / web）即使很旧也不标注', () => {
  for (const lib of ['lore', 'verbatim', 'hardware', 'web', 'software-code']) {
    const text = renderHit(hit({ library: lib, updated_at: ago(400) }), 1)
    assert.doesNotMatch(text, /- stale: /, lib + ' 不该有 stale 标注')
  }
})

test('renderHit：经验型库但没到阈值 → 不标注', () => {
  const text = renderHit(hit({ library: 'project', updated_at: ago(10) }), 1)
  assert.doesNotMatch(text, /- stale: /)
})

test('renderHit：时间戳缺失 → 不标注（宁可不说，也不瞎说）', () => {
  const text = renderHit(hit({ library: 'workflow', updated_at: '' }), 1)
  assert.doesNotMatch(text, /- stale: /)
})

test('renderHit：staleHintDays = 0 时整体关闭', () => {
  const text = renderHit(hit({ library: 'work-skill', updated_at: ago(400) }), 1, 0)
  assert.doesNotMatch(text, /- stale: /)
})

test('EXPERIENCE_LIBRARIES 与 STALE_HINT_DAYS 的取值是有意的：只覆盖"我们自己沉淀的经验"', () => {
  assert.deepEqual([...EXPERIENCE_LIBRARIES].sort(), ['project', 'software-config', 'work-skill', 'workflow'])
  assert.equal(STALE_HINT_DAYS, 90, '阈值依据见 weaver-query.mjs 注释里的四档实测')
  // 资料型库一个都不能进：它们的价值由查询相关性决定，不由新旧决定
  for (const lib of ['lore', 'verbatim', 'hardware', 'web', 'software-code']) {
    assert.ok(!EXPERIENCE_LIBRARIES.includes(lib), lib + ' 不该被当作经验型')
  }
})
