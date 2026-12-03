// 密钥闸 + 单飞：两个都是 2026-10-25 新增，且都用「可判别」的断言
import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { judgeRequest } from '../src/guard.mjs'
import { createSingleFlight } from '../src/diag.mjs'

const dir = mkdtempSync(path.join(tmpdir(), 'kp-'))
const key1 = path.join(dir, 'k1.txt')
const key2 = path.join(dir, 'k2.txt')
writeFileSync(key1, 'sekrit-1\n')
writeFileSync(key2, 'sekrit-2\n')

function req (headers) { return { headers, url: '/x', socket: { remotePort: 12345 } } }

test('密钥：带对 → allow，mark=key（不复用 connection）', () => {
  process.env.DSH_LOCAL_PORTS_KEY_FILE = key1
  const r = judgeRequest(req({ host: '127.0.0.1:9', 'x-local-ports-key': 'sekrit-1' }))
  assert.equal(r.allow, true)
  assert.equal(r.mark, 'key')
})

test('密钥：带错 → 不因密钥放行（落到第 4 道，无 connection 即 local）', () => {
  process.env.DSH_LOCAL_PORTS_KEY_FILE = key1
  const r = judgeRequest(req({ host: '127.0.0.1:9', 'x-local-ports-key': 'wrong' }))
  assert.equal(r.allow, true)
  assert.equal(r.mark, 'local')
})

test('密钥：不绕过 deny-rebind —— 非回环 Host 即便带对密钥也 403', () => {
  process.env.DSH_LOCAL_PORTS_KEY_FILE = key1
  const r = judgeRequest(req({ host: 'evil.example:80', 'x-local-ports-key': 'sekrit-1' }))
  assert.equal(r.allow, false)
  assert.equal(r.mark, 'deny-rebind')
})

test('密钥：不绕过 deny-origin —— 跨源即便带对密钥也 403', () => {
  process.env.DSH_LOCAL_PORTS_KEY_FILE = key1
  const r = judgeRequest(req({ host: '127.0.0.1:9', origin: 'http://evil.example', 'x-local-ports-key': 'sekrit-1' }))
  assert.equal(r.allow, false)
  assert.equal(r.mark, 'deny-origin')
})

test('密钥：换文件路径立即生效（缓存按路径分桶）', () => {
  process.env.DSH_LOCAL_PORTS_KEY_FILE = key2
  const r = judgeRequest(req({ host: '127.0.0.1:9', 'x-local-ports-key': 'sekrit-2' }))
  assert.equal(r.mark, 'key')
  const bad = judgeRequest(req({ host: '127.0.0.1:9', 'x-local-ports-key': 'sekrit-1' }))
  assert.notEqual(bad.mark, 'key')
})

test('单飞：第二个并发请求得 409，且 body 带在跑的 pid/startedAt', async () => {
  const gate = createSingleFlight()
  let release
  const first = gate.run('doctor', () => new Promise((res) => { release = () => res({ ok: true }) }))
  const second = await gate.run('doctor', async () => ({ ok: true }))
  assert.equal(second.__status, 409)
  assert.equal(second.body.error, 'already running')
  assert.equal(second.body.running.what, 'doctor')
  assert.equal(typeof second.body.running.pid, 'number')
  assert.match(second.body.running.startedAt, /^\d{4}-\d{2}-\d{2}T/)
  release()
  await first
  const third = await gate.run('doctor', async () => ({ ok: 'again' }))
  assert.deepEqual(third, { ok: 'again' })
})
