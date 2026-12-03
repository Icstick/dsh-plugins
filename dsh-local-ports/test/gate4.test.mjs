// 判别性用例：证明 gate4 诊断真的在跑（旧 guard 里没有这段，会红）
import test from 'node:test'
import assert from 'node:assert/strict'
import { createGuard } from '../src/guard.mjs'

function makeRes () {
  return { statusCode: 200, headers: {}, body: '', setHeader (k, v) { this.headers[k] = v }, end (c) { if (c !== undefined) this.body += String(c) } }
}

test('gate4 诊断：无候选可解析时，打印一次候选清单且 resolved=none', () => {
  const logs = []
  const orig = console.log
  console.log = (...a) => { logs.push(a.map(String).join(' ')) }
  try {
    const guard = createGuard({})          // 故意不给任何 connection 来源
    const req = { headers: { host: '127.0.0.1:9' }, url: '/' }
    guard(req, makeRes(), undefined)
    guard(req, makeRes(), undefined)       // 第二次不应再打
  } finally {
    console.log = orig
  }
  const hits = logs.filter((l) => l.includes('[guard] gate4 candidates='))
  assert.equal(hits.length, 1, '进程内只应打一次，实际 ' + hits.length)
  assert.match(hits[0], /resolved=none/)
  assert.match(hits[0], /ctx\.get\(connection\)/)
  assert.match(hits[0], /scope\.connection/)
})
