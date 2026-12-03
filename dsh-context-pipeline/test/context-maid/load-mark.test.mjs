// test/load-mark.test.mjs — 装配打点（B20 收尾，2026-11-20）
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { markLoad, LOAD_LOG_NAME } from '../../src/context-maid/load-mark.mjs'

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'maid-loadmark-'))
}

test('markLoad：成功时追加一行可解析的 JSONL', () => {
  const dir = tmpDir()
  const ok = markLoad(dir, { entry: 'context-maid', version: 'test', enabled: true })
  assert.equal(ok, true)
  const lines = fs.readFileSync(path.join(dir, LOAD_LOG_NAME), 'utf8').trim().split('\n')
  assert.equal(lines.length, 1)
  const row = JSON.parse(lines[0])
  assert.equal(row.entry, 'context-maid')
  assert.equal(row.version, 'test')
  assert.equal(row.enabled, true)
  assert.equal(typeof row.pid, 'number')
  assert.match(row.t, /^\d{4}-\d{2}-\d{2}T/)
})

test('markLoad：多次调用是追加而不是覆盖', () => {
  const dir = tmpDir()
  markLoad(dir, { entry: 'a' })
  markLoad(dir, { entry: 'b' })
  const lines = fs.readFileSync(path.join(dir, LOAD_LOG_NAME), 'utf8').trim().split('\n')
  assert.equal(lines.length, 2)
  assert.equal(JSON.parse(lines[0]).entry, 'a')
  assert.equal(JSON.parse(lines[1]).entry, 'b')
})

test('markLoad：目录不存在时自动创建', () => {
  const base = tmpDir()
  const nested = path.join(base, 'context-maid')
  const ok = markLoad(nested, { entry: 'x' })
  assert.equal(ok, true)
  assert.ok(fs.existsSync(path.join(nested, LOAD_LOG_NAME)))
})

test('markLoad：auditDir 为空返回 false，不抛', () => {
  assert.equal(markLoad(''), false)
  assert.equal(markLoad(undefined), false)
  assert.equal(markLoad(null), false)
})

test('markLoad：目标不可写时返回 false，不抛', () => {
  // 用一个已存在的普通文件当目录名，mkdirSync 会失败
  const base = tmpDir()
  const blocker = path.join(base, 'not-a-dir')
  fs.writeFileSync(blocker, 'x')
  const ok = markLoad(path.join(blocker, 'sub'), { entry: 'x' })
  assert.equal(ok, false)
})
