// test/b20-m4-summary-extract.test.mjs —— B20 M4 抽取：8 段摘要 → 工件字段
//
// 判据：官方模板的 5 个可用段（intent/decisions/open/next/constraints）能机械映射进工件，
// 抽到的字段带诚实的证据来源（「摘要#段名」，不是假 seq），抽不到的留「未记录」；
// 抽取结果必须能过 M4 层① 的 lint。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { extractFromSummary, describeExtract } from '../../src/context-maid/summary-extract.mjs'
import { buildCheckpoint } from '../../src/context-maid/checkpoint.mjs'
import { lintCheckpoint } from '../../src/context-maid/checkpoint-lint.mjs'

const OFFICIAL = `## 1. Primary Request and Intent
把 B20 M4 的工件 lint 做出来，并接进折叠路径。

## 2. Key Technical Concepts
- 对账三层：机器 lint / 语义对账 / 探针门禁
- D2 指针优先

## 3. Files and Code
\`src/checkpoint-lint.mjs\` — 工件 lint 本体

## 4. Errors and Fixes
- fleet-verdict 的时间敏感测试跨天必红 → 改为注入 now
- PowerShell 写 JSON 带 BOM 导致解析失败 → 改用 node 写

## 4b. Key Decisions
- 语义对账走独立 provider，不进折叠主路径

## 5. Pending Jobs
- 层② 语义对账未做
- 层③ 探针门禁未做

## 6. Current Work
正在写 lint

## 7. Next Step
做层③ 探针门禁

## 8. Critical Context
- 不许在折叠路径抛错
- 工件只留指针不留正文

## 索引（机械抽取，非模型生成）
> 回取：session-x seq 1..9
files: src/a.mjs
`

test('官方 8 段：五个可用字段全部映射，来源标成「摘要#段名」', () => {
  const r = extractFromSummary(OFFICIAL)
  assert.match(r.intent, /^把 B20 M4 的工件 lint 做出来/)
  // 2026-11-14 真实折叠：Errors and Fixes 曾冒充 decisions，把 9 条 bug 修复写成「决策」。
  // 现在两者分开——决策只来自 Key Decisions，踩坑单独成段。
  assert.equal(r.decisions.length, 1)
  assert.match(r.decisions[0].what, /语义对账走独立 provider/)
  assert.equal(r.decisions[0].source, '摘要#Key Decisions')
  assert.equal(r.pitfalls.length, 2)
  assert.match(r.pitfalls[0].what, /fleet-verdict/)
  assert.equal(r.pitfalls[0].source, '摘要#Errors and Fixes')
  assert.equal(r.artifacts.length, 1)
  assert.equal(r.artifacts[0].ref, 'src/checkpoint-lint.mjs')
  assert.equal(r.artifacts[0].kind, 'file')
  assert.equal(r.open.length, 2)
  assert.match(r.open[0].question, /层②/)
  assert.match(r.next, /层③/)
  assert.equal(r.constraints.length, 2)
  assert.equal(r.constraints[0].authority, 'unknown')
  assert.deepEqual(r.sections.missing, [])
  assert.deepEqual(r.sections.found.sort(), ['artifacts', 'constraints', 'decisions', 'intent', 'next', 'open', 'pitfalls'])
})

test('索引段不被当成官方段（它是 M1 的产物，不是摘要模板）', () => {
  const r = extractFromSummary(OFFICIAL)
  const all = JSON.stringify(r)
  assert.doesNotMatch(all, /回取：session-x/)
  assert.doesNotMatch(all, /src\/a\.mjs/)
})

test('缺段不编：只给 intent 的摘要，其余留空并进 missing', () => {
  const r = extractFromSummary('## Primary Request\n把这件事做完。\n')
  assert.match(r.intent, /把这件事做完/)
  assert.equal(r.next, null)
  assert.deepEqual(r.decisions, [])
  assert.deepEqual(r.open, [])
  assert.deepEqual(r.sections.found, ['intent'])
  assert.deepEqual(r.sections.missing.sort(), ['artifacts', 'constraints', 'decisions', 'next', 'open', 'pitfalls'])
})

test('中文标题变体同样能匹配', () => {
  const r = extractFromSummary('## 用户意图\n整理工作区。\n## 待办\n- 清缓存\n## 下一步\n复核\n')
  assert.match(r.intent, /整理工作区/)
  assert.equal(r.open.length, 1)
  assert.match(r.next, /复核/)
})

test('空输入/非字符串 fail-open，不抛', () => {
  for (const v of ['', null, undefined, 123, {}]) {
    const r = extractFromSummary(v)
    assert.equal(r.intent, null)
    assert.deepEqual(r.decisions, [])
    assert.deepEqual(r.sections.found, [])
  }
})

test('抽取结果落进工件后能过层① lint（decisions 有 source、constraints 有 authority）', () => {
  const ex = extractFromSummary(OFFICIAL)
  const cp = buildCheckpoint({
    sessionId: 'sess-ex', fold: 1, region: { start: 1, end: 9 },
    index: { files: 1, commands: 0, ids: 0, urls: 0 },
    constraints: ['PIN 来的约束'],
    extracted: ex,
  })
  assert.match(cp.intent, /B20 M4/)
  assert.equal(cp.decisions.length, 1)
  assert.equal(cp.pitfalls.length, 2)
  assert.equal(cp.constraints.length, 3, 'PIN 约束 + 摘要里的 2 条关键上下文，按 text 去重后合并')
  assert.equal(cp.stats.extract.found.length, 7)
  assert.equal(cp.artifacts.filter((a) => a.kind === 'file').length, 1, 'Files and Code 抽成指针')
  const lint = lintCheckpoint(cp)
  assert.equal(lint.ok, true, '误报: ' + JSON.stringify(lint.errors))
  assert.equal(lint.warnings.length, 0, '抽取填上了值，不该再有「未记录」warning')
})

test('同一条约束在 PIN 与摘要里都出现时只留一条', () => {
  const cp = buildCheckpoint({
    sessionId: 's', fold: 1,
    constraints: ['不许在折叠路径抛错'],
    extracted: { constraints: [{ text: '不许在折叠路径抛错', authority: 'unknown' }] },
  })
  assert.equal(cp.constraints.length, 1)
})

test('describeExtract 给审计一行，不编数字', () => {
  const r = extractFromSummary(OFFICIAL)
  assert.match(describeExtract(r), /^extract found=7 missing=0 decisions=1 pitfalls=2 open=2 artifacts=1$/)
  assert.equal(describeExtract(null), 'extract=unavailable')
})
test('Files and Code：sha256 不当产物（是标识，不是能打开的文件）', () => {
  const sha = 'b4a6c44dc62153983ed2062252169eb6b3362f490e15ffec050023cf3db912ac'
  const text = [
    '## Files and Code',
    '- ' + String.fromCharCode(96) + 'D:\\DSH_workspace\\novelai\\nai.py' + String.fromCharCode(96) + ' — 主脚本',
    '- ' + sha,
    '- ' + String.fromCharCode(96) + 'https://example.com/doc' + String.fromCharCode(96),
  ].join('\n')
  const r = extractFromSummary(text)
  const refs = r.artifacts.map((a) => a.ref)
  assert.ok(refs.includes('D:\\DSH_workspace\\novelai\\nai.py'), JSON.stringify(refs))
  assert.ok(!refs.some((x) => /^[0-9a-f]{32,}$/i.test(x)), 'sha256 不该进产物: ' + JSON.stringify(refs))
  assert.equal(r.artifacts.find((a) => a.ref.startsWith('https://')).kind, 'url')
})
test('Critical Context 按标注分流：决策归决策，其余才是约束', () => {
  // 官方模板里 decisions 其实住在 Critical Context 段（原文：decisions and their
  // rationale, constraints, user preferences, open questions）。不分流就是
  // 「决策永远空 + 约束被污染」。三台真实折叠一致如此。
  const text = [
    '## Critical Context',
    '- [decision] 索引预算改成权重配额——先到先得会把命令全饿死',
    '- [constraint] 不许在折叠路径抛错',
    '- [preference] 中文回复，技术词保留英文',
    '- 没标注的那条按约束算',
  ].join('\n')
  const r = extractFromSummary(text)
  assert.equal(r.decisions.length, 1)
  assert.match(r.decisions[0].what, /权重配额/)
  assert.equal(r.decisions[0].source, '摘要#Critical Context')
  assert.equal(r.constraints.length, 3, '剩下的三条按约束（含无标注那条）: ' + JSON.stringify(r.constraints))
  assert.ok(!r.constraints.some((c) => /权重配额/.test(c.text)), '决策不该留在约束里')
  assert.ok(r.constraints.some((c) => /不许在折叠路径抛错/.test(c.text)))
  assert.ok(!r.constraints.some((c) => /\[constraint\]/.test(c.text)), '前缀要被剥掉')
})

test('有显式 Key Decisions 段时，标注段不覆盖它', () => {
  const text = [
    '## Key Decisions',
    '- 显式段里的决策',
    '## Critical Context',
    '- [decision] 标注段里的决策',
  ].join('\n')
  const r = extractFromSummary(text)
  assert.equal(r.decisions.length, 1)
  assert.match(r.decisions[0].what, /显式段里的决策/)
})

test('没有标注时不退化：Critical Context 全部仍按约束处理', () => {
  const text = '## Critical Context\n- 一条普通约束\n- 另一条'
  const r = extractFromSummary(text)
  assert.equal(r.decisions.length, 0)
  assert.equal(r.constraints.length, 2)
})
