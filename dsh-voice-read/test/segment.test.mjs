import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanForSpeech, splitSentences } from '../src/segment.mjs'

test('代码块整块不读', () => {
  const s = cleanForSpeech('看这段：\n\`\`\`js\nconst a = 1\n\`\`\`\n就这样。')
  assert.ok(!s.includes('const a'), s)
  assert.ok(s.includes('看这段'), s)
})

test('链接只留文字，裸 URL 丢掉', () => {
  const s = cleanForSpeech('见 [文档](https://x.y/z) 和 https://a.b/c 完')
  assert.ok(s.includes('文档'))
  assert.ok(!s.includes('https://'), s)
})

test('表格行不读', () => {
  const s = cleanForSpeech('前\n| a | b |\n| - | - |\n后')
  assert.ok(!s.includes('| a |'), s)
})

test('按句末标点切句', () => {
  const out = splitSentences('第一句。第二句！第三句？')
  assert.equal(out.length, 3)
  assert.equal(out[0], '第一句。')
})

test('过短的片段与下一句合并', () => {
  const out = splitSentences('好。嗯。', { minLen: 10 })
  assert.equal(out.length, 1)
  // 长的第二句不该被并进来（并了反而让断句失效）
  const out2 = splitSentences('好。这一句其实挺长的内容。', { minLen: 10 })
  assert.equal(out2.length, 2)
})

test('过长句子在逗号处切', () => {
  const long = '一'.repeat(50) + '，' + '二'.repeat(50) + '。'
  const out = splitSentences(long, { maxLen: 60 })
  assert.ok(out.length >= 2, JSON.stringify(out))
  assert.ok(out.every((s) => s.length <= 62), JSON.stringify(out.map((s) => s.length)))
})

test('空输入返回空数组', () => {
  assert.deepEqual(splitSentences('   '), [])
  assert.deepEqual(splitSentences(null), [])
})
