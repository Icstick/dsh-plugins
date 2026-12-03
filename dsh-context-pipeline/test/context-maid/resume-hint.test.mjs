// test/resume-hint.test.mjs — I1 半步：从工件抽一条 ≤400 字符的恢复提示
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildCheckpoint, renderResumeHint } from '../../src/context-maid/checkpoint.mjs'

test('完整工件 → 目标/下一步/未决/文件/原文入口都在', () => {
  const cp = buildCheckpoint({
    sessionId: 'session-x', fold: 2, region: { start: 10, end: 99 },
    extracted: {
      intent: '把压缩修好',
      next: '补 R2 的比对',
      open: [{ question: 'I1 注入要不要做', blocking: false }],
      artifacts: [{ kind: 'file', ref: 'src/engine.mjs' }],
    },
  })
  const hint = renderResumeHint(cp)
  assert.match(hint, /目标: 把压缩修好/)
  assert.match(hint, /下一步: 补 R2 的比对/)
  assert.match(hint, /未决: I1 注入要不要做/)
  assert.match(hint, /文件: src\/engine\.mjs/)
  assert.match(hint, /原文入口: session-x seq 10\.\.99/)
})

test('空工件 → 空串（不编造「未记录」段）', () => {
  const cp = buildCheckpoint({ sessionId: 's', fold: 1 })
  assert.equal(renderResumeHint(cp), '')
})

test('超长 → 截断到 maxChars', () => {
  const cp = buildCheckpoint({ sessionId: 's', fold: 1, extracted: { intent: 'x'.repeat(500) } })
  const hint = renderResumeHint(cp, 50)
  assert.equal(hint.length, 50)
  assert.ok(hint.endsWith('…'))
})
