// test/b20-m7-window-slim.test.mjs —— B20 M7：全表面窗口整条 stub
//
// 判据（PLAN §M7）：charsAfter 不再集中在两个常数（1639/2044）——最近 N 条完整保留，
// 更老的整条换一行回取指针；同一节点不许被 stub 两次。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MaidSlimmer, STUB_MARK } from '../../src/context-maid/slimmer.mjs'

const BIG = 30000

function ev(seq, chars) {
  return {
    seq,
    type: 'tool/result',
    data: { message: { content: [{ type: 'tool_result', content: [{ type: 'text', text: 'x'.repeat(chars) }] }] } },
  }
}

function makeSession(events) {
  const map = new Map(events.map((e) => [e.seq, e]))
  const nodes = new Set(events.map((e) => e.seq))
  let next = Math.max(...events.map((e) => e.seq)) + 1
  const appended = []
  const session = {
    id: 'session-win',
    surface: { nodes },
    eventAt: (seq) => map.get(seq),
    append: (type, data, opts) => {
      const seq = next++
      appended.push({ type, data, opts, seq })
      if (opts?.surfaceOp?.op === 'replace') {
        const s = opts.surfaceOp.startSeq
        map.delete(s)
        nodes.delete(s)
        map.set(seq, { seq, type: 'tool/result', data })
        nodes.add(seq)
      }
      return { seq }
    },
  }
  return { session, appended, map }
}

function makeSlimmer(config = {}) {
  // Service 基类要求 reflect.provide（m5.test.mjs 同款最小面）
  const ctx = {
    reflect: { provide: () => async () => {} },
    get: () => undefined,
    on: () => () => {},
    effect: () => () => {},
    logger: { info() {}, warn() {}, error() {} },
  }
  return new MaidSlimmer(ctx, { 'slim.thresholdChars': 10000, ...config })
}

test('最近 N 条完整保留，更老的超预算节点整条 stub（不保留头尾）', () => {
  const slimmer = makeSlimmer()
  const { session, appended } = makeSession([ev(1, BIG), ev(2, BIG), ev(3, BIG), ev(4, BIG), ev(5, BIG)])
  const rows = []
  const r = slimmer.incrementalSlimWindow(session, { keepRecent: 2, onRow: (x) => rows.push(x) })
  assert.equal(r.pruned, 3, '5 条里保留 2 条，剩 3 条被 stub')
  assert.equal(r.keptRecent, 2)
  assert.equal(appended.filter((x) => x.type === 'compaction/prune').length, 3)
  // 被 stub 的必须是老的三条（1,2,3）
  const originals = appended
    .filter((x) => x.type === 'tool/result' && x.opts?.sourceEventSeqs)
    .map((x) => x.opts.sourceEventSeqs[0])
  assert.deepEqual(originals.sort((a, b) => a - b), [1, 2, 3])
  // 内容是一行指针，不是头尾片段
  const stub = rows[0]
  assert.equal(stub.detail && JSON.parse(stub.detail).kind, 'window-slim')
  assert.match(stub.summary, /window-slim：30000→/)
  assert.ok(JSON.parse(stub.detail).charsAfter < 200, 'stub 应该是一行，不是 1600 字符的头尾')
  assert.match(JSON.parse(stub.detail).recover, /session-win seq \d+/)
})

test('stub 文本带原字符数与回取 seq，且以 STUB_MARK 开头（幂等判定用）', () => {
  const slimmer = makeSlimmer()
  const { session, appended } = makeSession([ev(1, BIG), ev(2, BIG)])
  slimmer.incrementalSlimWindow(session, { keepRecent: 1 })
  const repl = appended.find((x) => x.type === 'tool/result' && x.opts?.sourceEventSeqs)
  const text = repl.data.message.content[0].content[0].text
  assert.ok(text.startsWith(STUB_MARK), 'actual: ' + text.slice(0, 40))
  assert.match(text, /原 30000 字符/)
  assert.match(text, /回取：session-win seq 1/)
})

test('未超预算的老节点不动（窗口只管超预算的）', () => {
  const slimmer = makeSlimmer()
  const { session } = makeSession([ev(1, 500), ev(2, 500), ev(3, BIG)])
  const r = slimmer.incrementalSlimWindow(session, { keepRecent: 1 })
  assert.equal(r.processed, 2, '只有两条进入处理范围')
  assert.equal(r.pruned, 0, '都没到阈值')
})

test('幂等：同一原节点不会被 stub 两次（滑动会处理新变老的，但那不是重复）', () => {
  const slimmer = makeSlimmer()
  const { session, appended } = makeSession([ev(1, BIG), ev(2, BIG), ev(3, BIG), ev(4, BIG)])
  slimmer.incrementalSlimWindow(session, { keepRecent: 2 })
  const n1 = appended.filter((x) => x.opts?.sourceEventSeqs).length
  assert.equal(n1, 2, '第一次处理 1,2')

  slimmer.incrementalSlimWindow(session, { keepRecent: 2 })
  const all = appended.filter((x) => x.opts?.sourceEventSeqs).map((x) => x.opts.sourceEventSeqs[0])
  assert.equal(new Set(all).size, all.length, '同一原节点被处理两次：' + all.join(','))
  // 第二次处理的是原本保留的 3,4（窗口滑动，正常），stub 节点自身不再触发
  assert.deepEqual(all.slice(n1).sort((a, b) => a - b), [3, 4])
})

test('keepRecent=0：所有超预算节点都被 stub', () => {
  const slimmer = makeSlimmer()
  const { session } = makeSession([ev(1, BIG), ev(2, BIG)])
  const r = slimmer.incrementalSlimWindow(session, { keepRecent: 0 })
  assert.equal(r.pruned, 2)
})

test('空表面/无 tool 结果不抛', () => {
  const slimmer = makeSlimmer()
  const { session } = makeSession([])
  const r = slimmer.incrementalSlimWindow(session, { keepRecent: 3 })
  assert.equal(r.pruned, 0)
  assert.equal(r.processed, 0)
})

test('charsAfter 不再集中在 1639/2044：stub 长度随原长度无关、且远小于旧截断', () => {
  const slimmer = makeSlimmer()
  const sizes = [12000, 24000, 36000, 48000]
  const { session, appended } = makeSession(sizes.map((n, i) => ev(i + 1, n)))
  slimmer.incrementalSlimWindow(session, { keepRecent: 1 })
  const texts = appended
    .filter((x) => x.opts?.sourceEventSeqs)
    .map((x) => x.data.message.content[0].content[0].text)
  assert.equal(texts.length, 3)
  for (const t of texts) {
    assert.ok(t.length < 200, 'stub 必须是一行：' + t.length)
    assert.ok(!t.includes('…'), '不该出现头尾截断的省略号形态')
  }
})
