// test/m2-deref.test.mjs — B20 M2 剩余：deref 记账（纯函数 + 装配）
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeToolName,
  parseToolArgs,
  pointerFromRange,
  pointersFromFoldRows,
  collectToolCalls,
  matchDerefCall,
  matchAnyDeref,
  pointerKey,
  registerDerefTracker,
  summarizeDerefHistory,
} from '../../src/context-maid/deref.mjs'

/** 造一条官方形状的 assistant/message（tool-call 嵌在 content blocks 里） */
function assistantEvent(calls = []) {
  return {
    seq: 7,
    type: 'assistant/message',
    data: {
      message: {
        role: 'assistant',
        content: calls.map((c, i) => ({
          type: 'tool-call',
          id: 'call-' + i,
          name: c.name,
          arguments: typeof c.arguments === 'string' ? c.arguments : JSON.stringify(c.args ?? {}),
        })),
      },
    },
  }
}

function fakeCtx() {
  const listeners = new Map()
  return {
    ctx: { on: (evt, fn) => { listeners.set(evt, fn); return () => listeners.delete(evt) } },
    emit: (evt, session, event) => listeners.get(evt)?.(session, event),
    has: (evt) => listeners.has(evt),
  }
}

test('normalizeToolName：去命名空间前缀', () => {
  assert.equal(normalizeToolName('session_event_read'), 'session_event_read')
  assert.equal(normalizeToolName('tools.session_event_read'), 'session_event_read')
  assert.equal(normalizeToolName('mcp__kb__session_event_search'), 'session_event_search')
  assert.equal(normalizeToolName(''), '')
  assert.equal(normalizeToolName(null), '')
})

test('parseToolArgs：字符串/对象/坏 JSON', () => {
  assert.deepEqual(parseToolArgs('{"seq":5}'), { seq: 5 })
  assert.deepEqual(parseToolArgs({ seq: 6 }), { seq: 6 })
  assert.deepEqual(parseToolArgs('not json'), {})
  assert.deepEqual(parseToolArgs(''), {})
  assert.deepEqual(parseToolArgs('[1,2]'), {})
})

test('pointerFromRange：只认 start:end，且 start<=end', () => {
  assert.deepEqual(pointerFromRange('8:2875', 's1'), { sessionId: 's1', start: 8, end: 2875 })
  assert.equal(pointerFromRange('2875:8'), null)
  assert.equal(pointerFromRange(''), null)
  assert.equal(pointerFromRange('a:b'), null)
  assert.equal(pointerFromRange(null), null)
})

test('pointersFromFoldRows：只取 fold、按会话过滤、去重', () => {
  const rows = [
    { op: 'fold', sessionId: 's1', range: '10:20' },
    { op: 'slim', sessionId: 's1', range: '30:40' },
    { op: 'fold', sessionId: 's2', range: '50:60' },
    { op: 'fold', sessionId: 's1', range: '10:20' },
    { op: 'fold', sessionId: 's1', range: '' },
  ]
  const got = pointersFromFoldRows(rows, 's1')
  assert.equal(got.length, 1)
  assert.equal(pointerKey(got[0]), 's1:10:20')
  assert.equal(pointersFromFoldRows(rows).length, 2) // s1 + s2，空的被丢
})

test('matchDerefCall：session_event_read 落在区间内才算命中', () => {
  const p = { sessionId: 's1', start: 100, end: 200 }
  assert.deepEqual(matchDerefCall({ name: 'session_event_read', args: { seq: 150 } }, p), { kind: 'read', seq: 150 })
  assert.equal(matchDerefCall({ name: 'session_event_read', args: { seq: 99 } }, p), null)
  assert.equal(matchDerefCall({ name: 'session_event_read', args: {} }, p), null)
})

test('matchDerefCall：session_event_search 有界交集命中，无界单列', () => {
  const p = { sessionId: 's1', start: 100, end: 200 }
  assert.equal(matchDerefCall({ name: 'session_event_search', args: { query: 'x', seq_from: 150, seq_to: 160 } }, p)?.kind, 'search')
  assert.equal(matchDerefCall({ name: 'session_event_search', args: { query: 'x', seq_from: 201 } }, p), null)
  assert.equal(matchDerefCall({ name: 'session_event_search', args: { query: 'x', seq_to: 99 } }, p), null)
  assert.equal(matchDerefCall({ name: 'session_event_search', args: { query: 'x' } }, p)?.kind, 'search-unbounded')
})

test('matchDerefCall：别的工具与坏指针一律不匹配', () => {
  const p = { sessionId: 's1', start: 100, end: 200 }
  assert.equal(matchDerefCall({ name: 'session_search', args: { query: 'x' } }, p), null)
  assert.equal(matchDerefCall({ name: 'read', args: { file_path: 'a.txt' } }, p), null)
  assert.equal(matchDerefCall({ name: 'session_event_read', args: { seq: 150 } }, { start: null, end: null }), null)
  assert.equal(matchDerefCall({ name: 'session_event_read', args: { seq: 150 } }, null), null)
})

test('collectToolCalls：只取 tool-call block', () => {
  const ev = assistantEvent([{ name: 'read', args: { file_path: 'a' } }, { name: 'write', args: {} }])
  ev.data.message.content.push({ type: 'text', text: 'hi' })
  assert.equal(collectToolCalls(ev).length, 2)
  assert.equal(collectToolCalls({ type: 'assistant/message', data: {} }).length, 0)
})

test('matchAnyDeref：多调用×多指针取第一个命中', () => {
  const ptrs = [{ sessionId: 's1', start: 1, end: 5 }, { sessionId: 's1', start: 100, end: 200 }]
  const calls = collectToolCalls(assistantEvent([
    { name: 'session_event_read', args: { seq: 3 } },
    { name: 'session_event_read', args: { seq: 150 } },
  ]))
  const m = matchAnyDeref(calls, ptrs)
  assert.equal(m.pointer.start, 1)
  assert.equal(m.hit.kind, 'read')
  assert.equal(m.tool, 'session_event_read')
})

test('registerDerefTracker：命中折叠区间写一条 op=deref', () => {
  const { ctx, emit, has } = fakeCtx()
  const appended = []
  registerDerefTracker(ctx, {
    audit: { append: (row) => appended.push(row), recentFolds: () => [{ op: 'fold', sessionId: 's1', range: '100:200' }] },
  })
  assert.ok(has('session/event'), '注册了 session/event 监听')
  emit('session/event', { id: 's1' }, assistantEvent([{ name: 'session_event_read', args: { seq: 150 } }]))
  assert.equal(appended.length, 1)
  assert.equal(appended[0].op, 'deref')
  assert.equal(appended[0].sessionId, 's1')
  assert.equal(appended[0].range, '100:200')
  const detail = JSON.parse(appended[0].detail)
  assert.deepEqual(detail.pointer, { sessionId: 's1', start: 100, end: 200 })
  assert.equal(detail.hit.kind, 'read')
})

test('registerDerefTracker：不命中 / 无折叠 / 关闭 都不写', () => {
  const a = fakeCtx()
  const rowsA = []
  registerDerefTracker(a.ctx, {
    audit: { append: (r) => rowsA.push(r), recentFolds: () => [{ op: 'fold', sessionId: 's1', range: '100:200' }] },
  })
  a.emit('session/event', { id: 's1' }, assistantEvent([{ name: 'session_event_read', args: { seq: 999 } }]))
  assert.equal(rowsA.length, 0, '区间外不写')

  const b = fakeCtx()
  const rowsB = []
  registerDerefTracker(b.ctx, { audit: { append: (r) => rowsB.push(r), recentFolds: () => [] } })
  b.emit('session/event', { id: 's1' }, assistantEvent([{ name: 'session_event_read', args: { seq: 1 } }]))
  assert.equal(rowsB.length, 0, '没有折叠行不写')

  const c = fakeCtx()
  const rowsC = []
  registerDerefTracker(c.ctx, {
    enabled: false,
    audit: { append: (r) => rowsC.push(r), recentFolds: () => [{ op: 'fold', sessionId: 's1', range: '1:9' }] },
  })
  c.emit('session/event', { id: 's1' }, assistantEvent([{ name: 'session_event_read', args: { seq: 5 } }]))
  assert.equal(rowsC.length, 0, '关闭后不写')
})

test('registerDerefTracker：audit 抛错不炸会话', () => {
  const { ctx, emit } = fakeCtx()
  registerDerefTracker(ctx, {
    audit: { append: () => { throw new Error('db locked') }, recentFolds: () => [{ op: 'fold', sessionId: 's1', range: '1:9' }] },
  })
  assert.doesNotThrow(() => emit('session/event', { id: 's1' }, assistantEvent([{ name: 'session_event_read', args: { seq: 5 } }])))
})

test('summarizeDerefHistory：分母是去重后的折叠指针，不是回取次数', () => {
  const rows = [
    { op: 'fold', sessionId: 's1', range: '100:200' },
    { op: 'fold', sessionId: 's1', range: '100:200' },
    { op: 'fold', sessionId: 's1', range: '300:400' },
    { op: 'deref', sessionId: 's1', range: '100:200', detail: JSON.stringify({ hit: { kind: 'read' } }) },
    { op: 'deref', sessionId: 's1', range: '100:200', detail: JSON.stringify({ hit: { kind: 'search' } }) },
    { op: 'heartbeat', sessionId: 's1' },
  ]
  const d = summarizeDerefHistory(rows)
  assert.equal(d.pointers, 2)
  assert.equal(d.derefed, 1)
  assert.equal(d.derefRows, 2)
  assert.deepEqual(d.never, ['s1:300:400'])
  assert.equal(d.byKind.read, 1)
  assert.equal(d.byKind.search, 1)
})

test('summarizeDerefHistory：空输入与坏行不报错', () => {
  assert.deepEqual(summarizeDerefHistory([]), { pointers: 0, derefed: 0, never: [], derefRows: 0, byKind: { read: 0, search: 0, 'search-unbounded': 0 } })
  assert.equal(summarizeDerefHistory(null).pointers, 0)
  assert.equal(summarizeDerefHistory([null, {}, { op: 'deref', range: 'bad' }]).derefRows, 1)
})
