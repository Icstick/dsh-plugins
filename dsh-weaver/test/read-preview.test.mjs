// node --test：读侧预算闸门（renderEntryText 纯函数，不碰任何库）
//
// 背景：weaver_read 原先无条件返回整段 body，最长条目 49,828 字（≈24,914 tokens）。
// 现在默认只给 summary + 正文前 READ_PREVIEW_CHARS 字，full=true 才给全文。
import test from 'node:test'
import assert from 'node:assert/strict'
import { renderEntryText, approxTokens, READ_PREVIEW_CHARS, READ_LONG_ENTRY_CHARS } from '../lib/weaver-query.mjs'

const mk = (bodyLen, extra = {}) => ({
  id: 'wv-20260101-001',
  title: '测试条目',
  summary: '这是一条摘要。',
  body: 'A'.repeat(bodyLen),
  category: '测试',
  game: '',
  confidence: 1,
  source: 'x',
  tags: '[]',
  updated_at: '2026-01-01T00:00:00Z',
  ...extra,
})

test('短正文：直接给全文，不出现截断标记', () => {
  const body = 'B'.repeat(300)
  const text = renderEntryText(mk(300, { body }), { library: 'project' })
  assert.ok(text.includes(body), '短正文应原样返回')
  assert.ok(!text.includes('[已截断]'), '短正文不该有截断标记')
})

test('长正文：默认只给预览，且明确告知全文长度与取全文的方式', () => {
  const body = 'C'.repeat(20000)
  const text = renderEntryText(mk(20000, { body }), { library: 'project' })
  assert.ok(text.includes('[已截断]'), '长正文必须有截断标记')
  assert.ok(text.includes('full=true'), '必须告诉调用方如何取全文')
  assert.ok(text.includes('20000 chars'), '必须给出全文长度')
  assert.ok(text.includes('先读这个判断要不要读全文'), '必须先给 summary（用语义片段断言，别绑死装饰字符）')
  assert.ok(text.includes('这是一条摘要。'), 'summary 内容要在')
  assert.equal(text.includes(body), false, '长正文的尾部不能被带出来')
  assert.ok(text.includes('C'.repeat(READ_PREVIEW_CHARS)), '预览长度应为 READ_PREVIEW_CHARS')
  const tail = 'C'.repeat(READ_PREVIEW_CHARS + 1)
  assert.equal(text.includes(tail), false, '第 READ_PREVIEW_CHARS+1 个字符起应被截掉')
})

test('full=true：给全文且无截断标记', () => {
  const body = 'D'.repeat(20000)
  const text = renderEntryText(mk(20000, { body }), { library: 'project', full: true })
  assert.ok(text.includes(body), 'full=true 应返回完整正文')
  assert.ok(!text.includes('[已截断]'), 'full=true 不该有截断标记')
})

test('长条目（>READ_LONG_ENTRY_CHARS）额外提示会占用大量上下文', () => {
  const text = renderEntryText(mk(READ_LONG_ENTRY_CHARS + 1), { library: 'project' })
  assert.ok(text.includes('属长条目'), '超阈值应标注长条目')
  assert.ok(text.includes('确认确有必要再取'), '长条目应附加提醒')
})

test('元信息行给出正文字数与 token 量级估算', () => {
  const text = renderEntryText(mk(8000), { library: 'project' })
  assert.ok(text.includes('body: 8000 chars (~' + approxTokens(8000) + ' tokens)'), '元信息应含字数与 token 估算')
  assert.ok(text.includes('library: project | id: wv-20260101-001'), '库名与 id 必须在')
})

test('previewChars 可覆盖（供调用方调参）', () => {
  const body = 'E'.repeat(500)
  const text = renderEntryText(mk(500, { body }), { library: 'project', previewChars: 100 })
  assert.ok(text.includes('前 100 字'), '应使用传入的 previewChars')
  assert.ok(text.includes('[已截断]'), '超过 previewChars 就该截断')
})
