import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkWrite, isBlocking, identityOf, similarity, summarizeViolations, REWRITE_MIN, DUPLICATE_MIN } from '../../src/work-continuity/fence.mjs'

const src = { id: 'session-1#42', kind: 'work_state' }

// ---- 真语料回归（2026-11-04）----
// v1 用「前 8 字」当身份，而真库的决策几乎全以日期开头，于是 2399 对不相干条目被判成
// 「同一身份被改写 / 重复」，127 条围栏审计里 95 条是这个误报。这组用例锁死它不再回来。

test('日期前缀的两条不同决策不算改写、也不算重复（v1 的误报源）', () => {
  const a = '2026-10-25 12:18 阶段1 收官：四个部署组全部上线并验证'
  const b = '2026-10-25 12:46 dsh-channel 合体成功：intercom 走同一条投递路径'
  assert.ok(a.slice(0, 8) === b.slice(0, 8), '前提：这两条前 8 字相同')
  assert.ok(similarity(a, b) < REWRITE_MIN, '真实相似度应远低于改写阈值')
  const r = checkWrite({ before: { decisions: [a] }, after: { decisions: [a, b] }, source: src })
  assert.equal(r.ok, true, JSON.stringify(r.violations))
})

test('真库量到的最高相似度 0.217 落在阈值之内', () => {
  const a = '2026-10-25 17:24 事故与修复：B/W 重启报「Unexpected token」'
  const b = '2026-10-25 17:26 二次事故（同一类错）：B/W 报「包不可用：E404」'
  assert.ok(similarity(a, b) < REWRITE_MIN)
})

// ---- 基本规则 ----

test('带来源的正常追加通过', () => {
  const r = checkWrite({
    before: { decisions: ['第一条：把通道切到局域网权威'] },
    after: { decisions: ['第一条：把通道切到局域网权威', '第二条：B 机走 machines/b 命名空间'] },
    source: src,
  })
  assert.equal(r.ok, true, JSON.stringify(r.violations))
})

test('缺来源会被点名（但不阻塞）', () => {
  const r = checkWrite({ before: { decisions: [] }, after: { decisions: ['新条目内容够长了没问题'] } })
  assert.equal(r.ok, false)
  assert.equal(r.violations[0].code, 'SOURCE_REQUIRED')
  assert.equal(isBlocking(r.violations[0]), false)
})

test('静默删除被拦', () => {
  const r = checkWrite({
    before: { decisions: ['这是一条会被吃掉的决策内容'] },
    after: { decisions: [] },
    source: src,
  })
  const v = r.violations.find((x) => x.code === 'SILENT_REMOVAL')
  assert.ok(v)
  assert.equal(isBlocking(v), true)
})

test('登记了退役就不算静默删除', () => {
  const text = '这是一条会被吃掉的决策内容'
  const r = checkWrite({
    before: { decisions: [text] },
    after: { decisions: [] },
    retired: [{ section: 'decisions', text, reason: '过期' }],
    source: src,
  })
  assert.equal(r.violations.filter((x) => x.code === 'SILENT_REMOVAL').length, 0)
})

test('轻微改写（同一条改几个字）判为未登记改写', () => {
  const before = '部署口径：A 机只跑 desktop 一份'
  const after = '部署口径：A 机只跑 desktop 两份（B 也跑）'
  const r = checkWrite({ before: { decisions: [before] }, after: { decisions: [after] }, source: src })
  const v = r.violations.find((x) => x.code === 'PREFIX_CHANGED')
  assert.ok(v, JSON.stringify(r.violations))
  assert.equal(isBlocking(v), true)
})

test('登记了改写就放行（edit 工具的路径）', () => {
  const before = '部署口径：A 机只跑 desktop 一份'
  const after = '部署口径：A 机只跑 desktop 两份（B 也跑）'
  const r = checkWrite({
    before: { decisions: [before] },
    after: { decisions: [after] },
    rewrites: [{ section: 'decisions', before, after, reason: 'edit' }],
    source: src,
  })
  assert.equal(r.ok, true, JSON.stringify(r.violations))
})

test('大幅改写按「消失 + 新增」处理：判静默删除，不判改写', () => {
  const before = '部署口径：A 机只跑 desktop 一份'
  const after = '完全换了一件事：四机统一走声明式'
  const r = checkWrite({ before: { decisions: [before] }, after: { decisions: [after] }, source: src })
  assert.equal(r.violations.filter((x) => x.code === 'PREFIX_CHANGED').length, 0)
  assert.ok(r.violations.some((x) => x.code === 'SILENT_REMOVAL'))
})

test('换一条新的表述不算改写（开头不同）', () => {
  const r = checkWrite({
    before: { decisions: ['旧口径：A 机只跑 desktop'] },
    after: { decisions: ['旧口径：A 机只跑 desktop', '新口径：四机统一走声明式'] },
    source: src,
  })
  assert.equal(r.ok, true, JSON.stringify(r.violations))
})

test('段内重复被点名', () => {
  const t = '同一条决策被写了两遍的样例'
  const r = checkWrite({ before: { decisions: [] }, after: { decisions: [t, t] }, source: src })
  assert.ok(r.violations.some((x) => x.code === 'DUPLICATE_IN_SECTION'))
})

test('近似重复（≥0.95）也被点名', () => {
  const a = '决策：把 intercom 的投递改成 postbox 收信'
  const b = '决策：把 intercom 的投递改成 postbox 收信。'
  assert.ok(similarity(a, b) >= DUPLICATE_MIN || similarity(a, b) >= 0.9)
  const r = checkWrite({ before: { decisions: [] }, after: { decisions: [a, b] }, source: src })
  assert.ok(r.violations.some((x) => x.code === 'DUPLICATE_IN_SECTION'), '相似条目应判重复')
})

test('identityOf 归一化空白（身份 = 全文，不再截前 N 字）', () => {
  assert.equal(identityOf('  甲   乙  '), identityOf('甲 乙'))
  assert.equal(identityOf('2026-10-25 甲事件'), '2026-10-25 甲事件')
  assert.notEqual(identityOf('2026-10-25 甲事件'), identityOf('2026-10-25 乙事件'))
})

test('空段不产生噪音', () => {
  const r = checkWrite({ before: {}, after: {}, source: src })
  assert.equal(r.ok, true)
})

// ---- 审计摘要必须可解析（v1 截断 JSON，实测 104/127 条坏） ----

test('summarizeViolations 输出可解析且不超预算', () => {
  const many = Array.from({ length: 60 }, (_, i) => ({
    code: 'SILENT_REMOVAL', section: 'decisions', detail: '条目消失且未登记退役：第 ' + i + ' 条，'.repeat(6),
  }))
  const s = summarizeViolations(many, 460)
  assert.ok(s.length <= 460, '长度 ' + s.length)
  const parsed = JSON.parse(s)
  assert.equal(parsed.c.SILENT_REMOVAL, 60)
})

test('summarizeViolations 超长时退化成只留计数', () => {
  const many = Array.from({ length: 200 }, (_, i) => ({ code: 'PREFIX_CHANGED', section: 'decisions', detail: 'x'.repeat(70) + i }))
  const s = summarizeViolations(many, 200)
  assert.ok(s.length <= 200)
  JSON.parse(s)
})
