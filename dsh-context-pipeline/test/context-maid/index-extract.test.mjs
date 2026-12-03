import test from 'node:test'
import assert from 'node:assert/strict'
import { extractIndex, renderIndex, appendIndexToResult } from '../../src/context-maid/index-extract.mjs'

const msg = (text) => ({ content: [{ type: 'text', text }] })

test('抽取：Windows 路径 / 相对路径 / URL / 编号 / 命令', () => {
  const msgs = [
    msg('改了 D:\\proj\\src\\a.mjs 和 docs/ops/runbook.md，还看了 https://example.com/x?y=1'),
    msg('跑了 pnpm test，失败在 #1234 和 arXiv:2610.31710；会话 session-2db16b22-def7-4cca 的事件 ev_459f1c2055242c1b'),
    msg('又改了 D:\\proj\\src\\a.mjs'),
  ]
  const idx = extractIndex(msgs)
  const files = idx.files.map(([p]) => p)
  assert.ok(files.some(p => p.endsWith('/proj/src/a.mjs')), 'win path')
  assert.ok(files.some(p => p === 'docs/ops/runbook.md'), 'rel path')
  assert.equal(idx.files.find(([p]) => p.endsWith('/proj/src/a.mjs'))[1].count, 2, '计数')
  assert.ok(idx.urls.includes('https://example.com/x?y=1'))
  assert.ok(idx.ids.some(i => i === '#1234'))
  assert.ok(idx.ids.some(i => /arxiv:2610\.31710/i.test(i)))
  assert.ok(idx.ids.some(i => i.startsWith('ev_')))
  assert.ok(idx.ids.some(i => i.startsWith('session-')))
  assert.ok(idx.commands.some(c => c.startsWith('pnpm test')))
})

test('渲染：超预算时截断并标注省略数', () => {
  const many = Array.from({ length: 50 }, (_, i) => msg('D:\\p\\file' + i + '.mjs'))
  const idx = extractIndex(many)
  const out = renderIndex(idx, { maxChars: 400 })
  assert.ok(out.length > 0)
  assert.ok(out.length <= 400 + 200, '大致受控')
  assert.match(out, /未列出/)
})

test('渲染：空索引不出段', () => {
  assert.equal(renderIndex(extractIndex([msg('就是闲聊，没有任何路径')])), '')
})

test('追加：写进第一个 text 块并回传统计', () => {
  const result = { summary: [{ type: 'text', text: '## 主请求\n做点事' }] }
  const out = appendIndexToResult(result, [msg('D:\\a\\b.mjs')], { maxChars: 1000 })
  assert.match(out.summary[0].text, /## 主请求/)
  assert.match(out.summary[0].text, /索引（机械抽取/)
  assert.equal(out.maidIndex.files, 1)
  assert.ok(out.maidIndex.chars > 0)
  // 原对象不被改
  assert.doesNotMatch(result.summary[0].text, /索引（机械抽取/)
})

test('追加：没有摘要块时原样返回', () => {
  const result = { summary: [] }
  assert.deepEqual(appendIndexToResult(result, [msg('D:\\a.mjs')]), result)
})

test('M4 回取指针：顶部出现 session + seq 区间，且排在清单之前', () => {
  const idx = extractIndex([msg('改了 D:\\p\\a.mjs')])
  const out = renderIndex(idx, { region: { sessionId: 'session-a2f87673-9f28', start: 8, end: 2709 } })
  const lines = out.split('\n')
  assert.equal(lines[0], '## 索引（机械抽取，非模型生成）')
  assert.match(lines[1], /回取：session-a2f87673-9f28 seq 8\.\.2709/)
  assert.match(lines[1], /session_event_read/)
  assert.ok(out.indexOf('回取') < out.indexOf('文件（共'), '指针必须排在清单前面')
})

test('M4 回取指针：没有区间时不出现（不编造）', () => {
  const idx = extractIndex([msg('改了 D:\\p\\a.mjs')])
  assert.doesNotMatch(renderIndex(idx), /回取/)
  assert.doesNotMatch(renderIndex(idx, { region: null }), /回取/)
})

test('M4 回取指针：预算再紧也先保住指针（截断只砍清单）', () => {
  const many = Array.from({ length: 50 }, (_, i) => msg('D:\\p\\file' + i + '.mjs'))
  const idx = extractIndex(many)
  const out = renderIndex(idx, { maxChars: 400, region: { sessionId: 'session-x', start: 1, end: 9 } })
  assert.match(out, /回取：session-x seq 1\.\.9/)
})

test('M4：appendIndexToResult 把 region 一起回传（审计要用）', () => {
  const region = { sessionId: 'session-x', start: 1, end: 9 }
  const out = appendIndexToResult({ summary: [{ type: 'text', text: 'x' }] }, [msg('D:\\a\\b.mjs')], { region })
  assert.deepEqual(out.maidIndex.region, region)
})


test('M4 降级指针：手动压缩没有区间时只指会话，不编造 seq', () => {
  const idx = extractIndex([msg('改了 D:\\p\\a.mjs')])
  const out = renderIndex(idx, { region: { sessionId: 'session-y', start: null, end: null, source: 'compactNow' } })
  assert.match(out, /回取：session-y —— 原文在该会话日志里/)
  assert.match(out, /session_event_search/)
  assert.doesNotMatch(out, /seq \?/)
  assert.doesNotMatch(out, /seq \d/)
})

test('预算分配：路径再多也不许把命令/编号/链接饿死', () => {
  // 2026-11-14 真实折叠：260 个路径吃光 3000 字符预算，205 条命令 / 27 个编号 /
  // 8 个链接一条都没进索引段，探针 command 0/6、url 0/6 全是被饿死的。
  const msgs = []
  for (let i = 0; i < 200; i++) msgs.push(msg('D:\\p\\dir' + i + '\\file' + i + '.mjs'))
  for (let i = 0; i < 10; i++) msgs.push(msg('docker exec bot exec-cmd-' + i + ' --flag'))
  for (let i = 0; i < 5; i++) msgs.push(msg('见 ev_' + i + 'a2b3c4d5e6f7a8b9c0d1e2f3 这条'))
  for (let i = 0; i < 3; i++) msgs.push(msg('https://example.com/path/number-' + i))
  const idx = extractIndex(msgs)
  assert.ok(idx.commands.length >= 10, '抽到了命令: ' + idx.commands.length)
  const out = renderIndex(idx, { maxChars: 3000 })
  const cmdsListed = out.split('\n').filter((l) => /^- `.*exec-cmd-/.test(l))
  assert.ok(cmdsListed.length > 0, '命令至少留一条，否则它永远回不来:\n' + out.slice(0, 400))
  assert.match(out, /### 编号/)
  assert.match(out, /### 链接/)
  assert.ok(out.length <= 3000 + 120, '预算仍受控: ' + out.length)
})

test('预算分配：只有一类内容时，其余配额被回收给这一类的', () => {
  const msgs = Array.from({ length: 40 }, (_, i) => msg('D:\\p\\only' + i + '.mjs'))
  const idx = extractIndex(msgs)
  const out = renderIndex(idx, { maxChars: 1000 })
  const listed = out.split('\n').filter((l) => /^- `.*only\d+\.mjs/.test(l))
  assert.ok(listed.length >= 20, '余量回收后同类应多列: ' + listed.length)
})
