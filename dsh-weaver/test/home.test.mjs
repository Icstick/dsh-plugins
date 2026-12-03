import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { homedir } from 'node:os'
import { readFileSync } from 'node:fs'
import { resolveDshHome, resolveWeaverKbRoot, defaultDbRoot } from '../lib/dsh-home.mjs'
import { DB_ROOT } from '../lib/weaver-query.mjs'

test('resolveDshHome: $DSH_HOME 优先', () => {
  const custom = path.join(homedir(), 'custom-home')
  assert.equal(resolveDshHome({ DSH_HOME: custom }), custom)
})

test('resolveDshHome: 空白 DSH_HOME 回落到 ~/.dsh', () => {
  assert.equal(resolveDshHome({ DSH_HOME: '   ' }), path.join(homedir(), '.dsh'))
  assert.equal(resolveDshHome({}), path.join(homedir(), '.dsh'))
  assert.equal(resolveDshHome({ DSH_HOME: undefined }), path.join(homedir(), '.dsh'))
})

test('resolveDshHome: 永远返回绝对路径（绝不回落到 cwd）', () => {
  assert.ok(path.isAbsolute(resolveDshHome({})))
  assert.ok(path.isAbsolute(resolveDshHome({ DSH_HOME: '' })))
})

test('resolveWeaverKbRoot / defaultDbRoot 都挂在 DSH home 下', () => {
  const env = { DSH_HOME: path.join(homedir(), 'x') }
  assert.equal(resolveWeaverKbRoot(env), path.join(homedir(), 'x', 'weaver-kb'))
  assert.equal(defaultDbRoot(env), path.join(homedir(), 'x', 'weaver-kb', 'db'))
})

test('DB_ROOT 等于按 DSH home 推导出的库根（而非写死的常量）', () => {
  assert.equal(DB_ROOT, defaultDbRoot())
  assert.ok(DB_ROOT.endsWith(path.join('weaver-kb', 'db')), 'DB_ROOT 应以 weaver-kb/db 结尾: ' + DB_ROOT)
})

test('回归闸：源码里不再出现写死的本机绝对路径', () => {
  // 只查**代码行**——注释里保留历史说明（"此前是 C:\\Users\\Administrator\\..."）是有意的。
  const files = ['../lib/weaver-query.mjs', '../lib/dsh-home.mjs', '../index.mjs']
  for (const rel of files) {
    const src = readFileSync(new URL(rel, import.meta.url), 'utf8')
    const code = src
      .split(/\r?\n/)
      .filter((l) => {
        const t = l.trim()
        return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*')
      })
      .join('\n')
    assert.ok(
      !/C:[\\/]{1,2}Users[\\/]{1,2}/i.test(code) && !/[A-Z]:[\\/]{1,2}Users[\\/]{1,2}Administrator/i.test(code),
      rel + ' 的代码行里出现了写死的 Windows 用户路径',
    )
  }
})
