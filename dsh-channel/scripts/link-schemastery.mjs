#!/usr/bin/env node
// 给本包补一条 node_modules 链接，让 entry 里的
//   import z from '@deepseek-ai/schemastery'
// 能从**包内**解析到（子路径 entry 的解析起点是 entry 文件所在目录，
// 而插件真实路径在 D:\DSH_workspace\...，往上走永远碰不到任何 DSH 的 node_modules）。
//
// 为什么只链 schemastery：defineTool / createUserMessage 已经改成包内实现
// （src/lib/define-tool.mjs、src/lib/message.mjs），剩下的唯一外部符号就是它。
// Config 不能换成普通对象 —— cordis 4.0.5 的 resolveConfig 直接读
// Config['~standard'].validate，普通对象会在挂载时抛
// TypeError: Cannot read properties of undefined (reading 'validate')（0.2.1-rc.2 实测）。
//
// 用法：
//   node scripts/link-schemastery.mjs          建立链接（幂等；已存在则跳过）
//   node scripts/link-schemastery.mjs --check  只体检，不写盘（exit 1 = 解析不通）
//   node scripts/link-schemastery.mjs --force  删掉重建（链接目标换了时用）
//
// 链接目标按顺序找，第一个存在且 package.json.name 对了的胜出：
//   $DSH_HOME/profiles/desktop/node_modules/@deepseek-ai/schemastery
//   $DSH_HOME/profiles/*/node_modules/@deepseek-ai/schemastery
//   ~/.dsh/profiles/desktop/node_modules/@deepseek-ai/schemastery
//   ~/.dsh/profiles/*/node_modules/@deepseek-ai/schemastery
// 都没有就报错退出，不做任何写入（换机部署时先在目标机装好 desktop profile）。

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, lstatSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const LINK_DIR = join(PKG_ROOT, 'node_modules', '@deepseek-ai')
const LINK_PATH = join(LINK_DIR, 'schemastery')
const EXPECTED = '@deepseek-ai/schemastery'

function dshHomes () {
  const homes = []
  if (process.env.DSH_HOME) homes.push(process.env.DSH_HOME)
  homes.push(join(homedir(), '.dsh'))
  return [...new Set(homes)]
}

function candidateTargets () {
  const out = []
  for (const home of dshHomes()) {
    const profiles = join(home, 'profiles')
    out.push(join(profiles, 'desktop', 'node_modules', '@deepseek-ai', 'schemastery'))
    if (existsSync(profiles)) {
      for (const entry of readdirSync(profiles, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        out.push(join(profiles, entry.name, 'node_modules', '@deepseek-ai', 'schemastery'))
      }
    }
  }
  return [...new Set(out)]
}

function isSchemastery (path) {
  try {
    const pkg = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'))
    return pkg.name === EXPECTED && typeof pkg.version === 'string'
  } catch {
    return false
  }
}

function currentLink () {
  try {
    const stat = lstatSync(LINK_PATH)
    return { exists: true, isLink: stat.isSymbolicLink() }
  } catch {
    return { exists: false }
  }
}

async function resolves () {
  if (!existsSync(join(LINK_PATH, 'package.json'))) return { ok: false, why: '链接不存在' }
  try {
    const mod = await import(pathToFileURL(join(LINK_PATH, 'lib', 'index.mjs')).href)
    const schema = mod.default?.object?.({})
    const vendor = schema?.['~standard']?.vendor
    return vendor === 'schemastery'
      ? { ok: true, why: '~standard.vendor = schemastery（cordis Config 契约可用）' }
      : { ok: false, why: '能 import，但 ~standard.vendor = ' + String(vendor) }
  } catch (error) {
    return { ok: false, why: 'import 失败：' + error.message }
  }
}

const args = new Set(process.argv.slice(2))
const checkOnly = args.has('--check')
const force = args.has('--force')

console.log('[link-schemastery] 包根 =', PKG_ROOT)

if (checkOnly) {
  const status = await resolves()
  console.log('[link-schemastery] 体检：' + (status.ok ? 'OK' : 'FAIL') + ' —— ' + status.why)
  process.exit(status.ok ? 0 : 1)
}

const existing = currentLink()
if (existing.exists && !force) {
  const status = await resolves()
  console.log('[link-schemastery] 已存在 ' + LINK_PATH + (status.ok ? '，解析正常，跳过' : '，但解析失败：' + status.why + '（加 --force 重建）'))
  process.exit(status.ok ? 0 : 1)
}

const target = candidateTargets().find((candidate) => existsSync(candidate) && isSchemastery(candidate))
if (!target) {
  console.error('[link-schemastery] 找不到 schemastery。找过：\n  ' + candidateTargets().join('\n  '))
  console.error('[link-schemastery] 先在目标机装好 DSH desktop profile（schemastery 随它一起装），再跑本脚本。未写入任何东西。')
  process.exit(1)
}

if (existing.exists && force) {
  // 只删链接本体；Windows 上 rmSync 对 junction 不递归目标内容。
  rmSync(LINK_PATH, { recursive: false, force: true })
  console.log('[link-schemastery] 已移除旧链接')
}

mkdirSync(LINK_DIR, { recursive: true })
symlinkSync(target, LINK_PATH, process.platform === 'win32' ? 'junction' : 'dir')
console.log('[link-schemastery] 已链接 ' + LINK_PATH + '  ->  ' + target)

const status = await resolves()
console.log('[link-schemastery] 校验：' + (status.ok ? 'OK' : 'FAIL') + ' —— ' + status.why)
process.exit(status.ok ? 0 : 1)
