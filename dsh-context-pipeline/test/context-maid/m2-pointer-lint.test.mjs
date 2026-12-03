// test/m2-pointer-lint.test.mjs — MAID-B20 M2 后半：指针 lint
//
// 验收（计划书 M2）：注入 20 个坏指针（不存在的形态、越界、假 sha），lint 全部拦下；
// 同时**不能**误杀跨机器的合法指针（那是这台机 stat 不到、不是指针坏）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lintIndex, lintRegion } from '../../src/context-maid/pointer-lint.mjs'
import { appendIndexToResult } from '../../src/context-maid/index-extract.mjs'

const mk = (o) => ({ files: [], urls: [], ids: [], commands: [], chars: 0, ...o })

test('半截/畸形的文件指针被丢掉，合法的留下', () => {
  const { index, stats, issues } = lintIndex(mk({
    files: [
      ['src/engine.mjs', { count: 3 }],
      ['D:/DSH_workspace/my-plugins/dsh-context-maid/docs/design.md', { count: 1 }],
      ['D:/DSH_workspace/my-plugins/…', { count: 2 }],       // 截断
      ['@#$', { count: 1 }],                                  // 既没扩展名也没分隔符
      ['a'.repeat(400), { count: 1 }],                        // 过长
      ['src/has space.mjs', { count: 1 }],                    // 空白
    ],
  }))
  assert.equal(stats.checked, 6)
  assert.equal(stats.dropped, 4)
  assert.equal(index.files.length, 2)
  assert.deepEqual(issues.map((i) => i.reason).sort(), ['not-a-path', 'too-long', 'truncated', 'whitespace'])
})

test('URL 必须能解析且是 http(s)', () => {
  const { index, stats } = lintIndex(mk({
    urls: ['https://example.com/a', 'not a url', 'ftp://x/y', 'http://'],
  }))
  assert.equal(stats.dropped, 3)
  assert.deepEqual(index.urls, ['https://example.com/a'])
})

test('编号必须是认得的形态（ev_/session-/arXiv/#数字）', () => {
  const { index, stats } = lintIndex(mk({
    ids: ['ev_57b8779ee79592b7', 'session-a2f87673-9f28', 'arXiv:2608.11242', '#534', 'random-string', 'ev_xyz'],
  }))
  assert.equal(index.ids.length, 4)
  assert.equal(stats.dropped, 2)
})

test('命令不能带控制字符', () => {
  const { index, stats } = lintIndex(mk({
    commands: ['pnpm test', 'git status --short', 'pnpm\u0007bell', ''],
  }))
  assert.equal(index.commands.length, 2)
  assert.equal(stats.dropped, 2)
})

test('绝不因为「本机没有这个文件」就丢跨机指针', () => {
  const { index, stats } = lintIndex(mk({
    files: [['D:/DSH_workspace/other-machine/src/x.mjs', { count: 1 }]],
  }), { stat: true, exists: () => false })
  assert.equal(index.files.length, 1, '跨机路径本机 stat 不到 ≠ 指针坏')
  assert.equal(stats.unverified, 1, '核不了的要计数，不能装成 ok')
  assert.equal(stats.dropped, 0)
})

test('README 的 20 个坏指针全部被拦（数量级验收）', () => {
  const bad = []
  for (let i = 0; i < 10; i++) bad.push(['src/x' + i + '…', { count: 1 }])
  for (let i = 0; i < 5; i++) bad.push(['not a url ' + i, { count: 1 }])
  const urls = bad.slice(10).map((b) => b[0])
  const files = bad.slice(0, 10)
  const ids = ['bad-id-1', 'bad-id-2', 'bad-id-3', 'bad-id-4', 'bad-id-5']
  const { stats } = lintIndex({ files, urls, ids, commands: [], chars: 0 })
  assert.equal(stats.dropped, 20)
})

test('区间自检：越界/非整数一律降级为 null（不写猜出来的 seq）', () => {
  assert.deepEqual(lintRegion({ sessionId: 's', start: 5, end: 9 }), { sessionId: 's', start: 5, end: 9 })
  assert.equal(lintRegion({ sessionId: 's', start: 9, end: 5 }), null)
  assert.equal(lintRegion({ sessionId: 's', start: -1, end: 5 }), null)
  assert.equal(lintRegion({ sessionId: 's', start: 1.5, end: 5 }), null)
  assert.equal(lintRegion(null), null)
})

test('appendIndexToResult 把 lint 结果带进 maidIndex（审计可见）', () => {
  const messages = [{ content: [{ type: 'text', text: '看到 src/engine.mjs 和 D:/broken/…' }] }]
  const out = appendIndexToResult({ summary: [{ type: 'text', text: '摘要' }] }, messages, { lintOptions: {} })
  assert.ok(out.maidIndex, '有索引就必须有记账')
  assert.ok(out.maidIndex.lint, 'lint 计数必须在 maidIndex 里')
  assert.equal(out.maidIndex.lint.dropped >= 1, true, '半截路径应被拦下')
})
