// test/touch.test.mjs — maidDbTouched 的 WAL 口径（2026-11-13 B 机假阴性）
//
// maid.db 是 WAL 模式：写入先落 maid.db-wal，主库 mtime 只在 checkpoint 时更新。
// 旧实现只看主库，于是「一直在写」会被读成「没动过」。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { didTouchSinceStart } from '../src/index.mjs'

const OLD = () => new Date(Date.now() - 3600_000)

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-'))
  return { dir, db: path.join(dir, 'maid.db') }
}

test('只有主库、且主库很旧 → false（确实没写）', () => {
  const { db } = tmpDb()
  fs.writeFileSync(db, 'x')
  fs.utimesSync(db, OLD(), OLD())
  assert.equal(didTouchSinceStart(db), false)
})

test('主库很旧但 -wal 刚更新 → true（WAL 模式下的真实写入）', () => {
  const { db } = tmpDb()
  fs.writeFileSync(db, 'x')
  fs.utimesSync(db, OLD(), OLD())
  fs.writeFileSync(db + '-wal', 'x')
  assert.equal(didTouchSinceStart(db), true)
})

test('只有 -shm 更新也算（打开即触达）', () => {
  const { db } = tmpDb()
  fs.writeFileSync(db, 'x')
  fs.utimesSync(db, OLD(), OLD())
  fs.writeFileSync(db + '-shm', 'x')
  assert.equal(didTouchSinceStart(db), true)
})

test('文件不存在 → false，不抛', () => {
  const { dir } = tmpDb()
  assert.equal(didTouchSinceStart(path.join(dir, 'nope.db')), false)
})
