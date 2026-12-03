/**
 * 掩码前后实测 —— 用**真实会话日志**里的工具目录，跑本插件真正使用的那份判定逻辑
 * （本脚本 import ../src/defer.mjs 与 ../src/index.mjs，不是复刻）。
 *
 * 口径来源：G 调研（D:\\DSH_workspace\\research-2026-09-25\\G-deferred-tool-loading.md）。
 *   · 原生模式：`request/header.data.header.tools` 是当次请求的完整工具定义（实测，非估算）。
 *   · PTC 模式：`system/message` 里 `Program-only SDK bindings` → `declare const tools: {` 之间的
 *     `tools:sdk` 块；逐成员切片法同 research/scratch-sdksplit.mjs（两处数字可直接比）。
 *
 * 多帧 zstd 逐帧解码器与 research/scratch-zstd.mjs 同源（Node 的 zstdDecompressSync 只解第一帧）。
 *
 * 用法：node scripts/measure.mjs [--sessions <dir>] [--limit <n>]
 * @module dsh-tool-defer/scripts/measure
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

import { DEFAULT_CONFIG, normalizeConfig, selectDeferred } from '../src/defer.mjs'
import { buildDiscoveryDefinitions } from '../src/index.mjs'

const nf = new Intl.NumberFormat('en-US')
const argOf = (flag, fallback) => {
  const at = process.argv.indexOf(flag)
  return at >= 0 && process.argv[at + 1] !== undefined ? process.argv[at + 1] : fallback
}
const sessionsRoot = argOf('--sessions', join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'sessions'))
const scanLimit = Number(argOf('--limit', '80'))

/** 逐帧解码多帧 zstd 会话日志。 */
function decodeMultiFrame(path) {
  const buf = readFileSync(path)
  const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
  const starts = []
  let i = buf.indexOf(MAGIC, 0)
  while (i !== -1) { starts.push(i); i = buf.indexOf(MAGIC, i + 1) }
  const parts = []
  for (let k = 0; k < starts.length; k += 1) {
    const end = k + 1 < starts.length ? starts[k + 1] : buf.length
    try { parts.push(zstdDecompressSync(buf.subarray(starts[k], end))) } catch { /* 非帧数据 */ }
  }
  return Buffer.concat(parts).toString('utf8')
}

function readRows(path) {
  const rows = []
  for (const raw of decodeMultiFrame(path).split('\n')) {
    if (!raw.trim()) continue
    try { rows.push(JSON.parse(raw)) } catch { /* 截断帧 */ }
  }
  return rows
}

const kindOf = row => String(row.kind ?? row.type ?? '')

/** 逐成员切片（与 research/scratch-sdksplit.mjs 同法）。 */
function splitMembers(text) {
  const marks = [...text.matchAll(/^\s{2}(?="?[A-Za-z0-9_.$-]+"?:)/gmu)]
  const out = []
  for (let i = 0; i < marks.length; i += 1) {
    const start = marks[i].index
    const end = i + 1 < marks.length ? marks[i + 1].index : text.length
    const name = text.slice(start, end).match(/^\s{2}"?([A-Za-z0-9_.$-]+)"?:/mu)?.[1]
    if (name !== undefined) out.push([name, end - start])
  }
  return out
}

function listSessions(root, limit) {
  const found = []
  for (const workspace of (() => { try { return readdirSync(root) } catch { return [] } })()) {
    for (const entry of (() => { try { return readdirSync(join(root, workspace)) } catch { return [] } })()) {
      const file = join(root, workspace, entry, 'session.v4.jsonl.zstd')
      try {
        const stat = statSync(file)
        if (stat.size > 200000) found.push({ file, mtime: stat.mtimeMs })
      } catch { /* 不是日志 */ }
    }
  }
  found.sort((a, b) => b.mtime - a.mtime)
  return found.slice(0, limit).map(item => item.file)
}

const cfg = normalizeConfig(DEFAULT_CONFIG)
const files = listSessions(sessionsRoot, scanLimit)
if (files.length === 0) {
  console.error('no session logs under ' + sessionsRoot)
  process.exit(2)
}

const groupOf = (name) => {
  if (name.startsWith('mcp__cua__')) return 'MCP cua'
  if (name.startsWith('mcp__chromedevtools__')) return 'MCP chromedevtools'
  if (name.startsWith('browser_')) return 'browser (dsh-browser)'
  if (name.startsWith('web_')) return 'web_*'
  return 'other native/plugin'
}

const groupLines = (entries) => {
  const groups = new Map()
  let total = 0
  for (const [name, size] of entries) {
    total += size
    const key = groupOf(name)
    const current = groups.get(key) ?? { n: 0, chars: 0 }
    groups.set(key, { n: current.n + 1, chars: current.chars + size })
  }
  const lines = []
  for (const [key, value] of [...groups.entries()].sort((a, b) => b[1].chars - a[1].chars)) {
    lines.push('    ' + key.padEnd(22) + ' n=' + String(value.n).padStart(4)
      + ' chars=' + nf.format(value.chars).padStart(9)
      + ' share=' + (value.chars / total * 100).toFixed(1) + '%')
  }
  return { lines, total }
}

let native = null
let ptc = null
for (const file of files) {
  let rows
  try { rows = readRows(file) } catch { continue }
  const headers = rows.filter(row => kindOf(row) === 'request/header')
  const tools = headers.at(-1)?.data?.header?.tools
  if (!Array.isArray(tools)) continue
  const systemText = rows.find(row => kindOf(row) === 'system/message')
    ?.data?.message?.content?.map(c => c.text ?? '').join('') ?? ''
  const usage = rows.find(row => kindOf(row) === 'assistant/message' && row.data?.usage)?.data?.usage
  const record = { file, rows, tools, systemText, usage, headers: headers.length }
  if (tools.length === 1 && tools[0]?.name === 'run_code' && systemText.length > 0) {
    if (ptc === null || systemText.length > ptc.systemText.length) ptc = record
  } else if (tools.length > 100) {
    if (native === null || tools.length > native.tools.length) native = record
  }
}

console.log('# dsh-tool-defer 掩码前后实测')
console.log('# 会话库: ' + sessionsRoot + '（扫描最近 ' + files.length + ' 个 >200KB 的会话日志）')
console.log('# 掩码配置: defer=' + JSON.stringify(cfg.defer) + '  protect=' + JSON.stringify(cfg.protect))
console.log('')

const summary = {}

if (native !== null) {
  console.log('## 模式 A：原生内联（' + native.file + '）')
  const sizes = native.tools.map(tool => [tool.name, Buffer.byteLength(JSON.stringify(tool))])
  const names = native.tools.map(tool => tool.name)
  const deferred = selectDeferred(names, cfg)
  const deferredSet = new Set(deferred)
  const before = sizes.reduce((sum, [, size]) => sum + size, 0)
  const removed = sizes.filter(([name]) => deferredSet.has(name)).reduce((sum, [, size]) => sum + size, 0)
  const table = groupLines(sizes)
  console.log('  request/header 条数=' + native.headers + '（取最后一条 = 当次请求的完整目录）')
  console.log('  BEFORE 工具数=' + names.length + '  定义 JSON 字节=' + nf.format(before))
  console.log('  BEFORE 定义 JSON 字符=' + nf.format(JSON.stringify(native.tools).length))
  console.log(table.lines.join('\n'))
  console.log('  可延迟组（默认清单命中）=' + deferred.length + ' 个 / ' + nf.format(removed)
    + ' 字节 = ' + (removed / before * 100).toFixed(1) + '%')
  console.log('  AFTER  工具数=' + (names.length - deferred.length) + '  定义 JSON 字节='
    + nf.format(before - removed))
  console.log('  系统提示字符=' + nf.format(native.systemText.length) + '  首轮 usage=' + JSON.stringify(native.usage ?? null))
  if (native.usage?.inputTokens) {
    const ratio = (JSON.stringify(native.tools).length + native.systemText.length) / native.usage.inputTokens
    summary.nativeRatio = ratio
    summary.nativeSaved = Math.round(removed / ratio)
    console.log('  实测反推字符/token=' + ratio.toFixed(2) + ' ⇒ 省下 ≈ ' + nf.format(summary.nativeSaved) + ' token/请求')
  }
  const heavy = sizes.filter(([name]) => deferredSet.has(name)).sort((a, b) => b[1] - a[1]).slice(0, 5)
  console.log('  最重的可延迟条目: ' + heavy.map(([n, s]) => n + '(' + nf.format(s) + ')').join(', '))
  console.log('')
} else {
  console.log('## 模式 A：未在本窗口内找到原生（>100 工具）会话')
  console.log('')
}

if (ptc !== null) {
  console.log('## 模式 B：PTC / run_code（' + ptc.file + '）')
  const text = ptc.systemText
  const sdkStart = text.indexOf('Program-only SDK bindings')
  const sdkEnd = text.indexOf('declare const tools: {')
  const sdk = sdkStart >= 0 && sdkEnd > sdkStart ? text.slice(sdkStart, sdkEnd) : ''
  const mapStart = text.indexOf('interface ToolArgsMap')
  const outStart = text.indexOf('interface ToolOutputMap')
  const blockEnd = text.indexOf('type ToolName = keyof ToolOutputMap')
  const args = splitMembers(text.slice(mapStart, outStart))
  const outputs = new Map(splitMembers(text.slice(outStart, blockEnd)))
  const sizes = args.map(([name, len]) => [name, len + (outputs.get(name) ?? 0)])
  const names = sizes.map(([name]) => name)
  const deferred = selectDeferred(names, cfg)
  const deferredSet = new Set(deferred)
  const before = sizes.reduce((sum, [, size]) => sum + size, 0)
  const removed = sizes.filter(([name]) => deferredSet.has(name)).reduce((sum, [, size]) => sum + size, 0)
  const table = groupLines(sizes)
  console.log('  header.tools=' + ptc.tools.length + '  系统提示字符=' + nf.format(text.length)
    + '  SDK 块字符=' + nf.format(sdk.length) + '（占系统提示 ' + (sdk.length / text.length * 100).toFixed(1) + '%）')
  console.log('  BEFORE SDK 成员 n=' + sizes.length + ' 合计字符=' + nf.format(before))
  console.log(table.lines.join('\n'))
  console.log('  可延迟组（默认清单命中）=' + deferred.length + ' 个 / ' + nf.format(removed)
    + ' 字符 = ' + (removed / before * 100).toFixed(1) + '% of SDK 成员')
  console.log('  AFTER  SDK 成员 n=' + (sizes.length - deferred.length) + ' 合计字符=' + nf.format(before - removed)
    + ' ⇒ SDK 块 ' + nf.format(sdk.length - removed) + ' 字符（'
    + ((sdk.length - removed) / text.length * 100).toFixed(1) + '% of 系统提示）')
  console.log('  首轮 usage=' + JSON.stringify(ptc.usage ?? null))
  if (ptc.usage) {
    const total = (ptc.usage.inputTokens ?? 0) + (ptc.usage.cacheReadTokens ?? 0)
    const ratio = text.length / total
    summary.ptcRatio = ratio
    summary.ptcSaved = Math.round(removed / ratio)
    console.log('  实测反推字符/token=' + ratio.toFixed(2) + '（系统提示/首轮总输入）⇒ 省下 ≈ '
      + nf.format(summary.ptcSaved) + ' token/请求（占该次提示 ' + (summary.ptcSaved / total * 100).toFixed(1) + '%）')
  }
  const memberSizes = sizes.map(([, size]) => size).sort((a, b) => a - b)
  summary.memberMin = memberSizes[0]
  summary.memberMedian = memberSizes[Math.floor(memberSizes.length / 2)]
  summary.memberMax = memberSizes.at(-1)
  console.log('  单成员开销（实测）: min=' + summary.memberMin + ' 中位=' + summary.memberMedian + ' max=' + summary.memberMax)
  console.log('')
} else {
  console.log('## 模式 B：未在本窗口内找到 PTC 会话')
  console.log('')
}

const discovery = buildDiscoveryDefinitions({ search: () => '', load: () => '' })
const discoveryCost = discovery.map((definition) => {
  const projected = JSON.stringify({ name: definition.name, description: definition.description, parameters: definition.parameters })
  return [definition.name, Buffer.byteLength(projected), projected.length]
})
const addedBytes = discoveryCost.reduce((sum, [, bytes]) => sum + bytes, 0)
const addedChars = discoveryCost.reduce((sum, [, , chars]) => sum + chars, 0)
console.log('## 新增两个发现工具的代价')
console.log('  用 src/index.mjs 的 buildDiscoveryDefinitions 真实定义投影（native 口径 = 精确值）')
for (const [name, bytes, chars] of discoveryCost) console.log('    ' + name.padEnd(12) + ' bytes=' + nf.format(bytes).padStart(6) + '  chars=' + nf.format(chars).padStart(6))
console.log('    合计        bytes=' + nf.format(addedBytes).padStart(6) + '  chars=' + nf.format(addedChars).padStart(6))
console.log('  PTC 口径：本脚本**未**逐字渲染 SDK 声明（渲染器是 harness checkout 里的 TS），')
console.log('  故按同块实测单成员开销给区间：' + (2 * (summary.memberMin ?? 0)) + ' ~ ' + (2 * (summary.memberMax ?? 0))
    + ' 字符；点估计 = 2 × 中位成员 = ' + (2 * (summary.memberMedian ?? 0)) + ' 字符。')
console.log('')

console.log('## 净收益')
if (summary.nativeSaved !== undefined) {
  console.log('  原生：省 ≈ ' + nf.format(summary.nativeSaved) + ' token/请求，新增 ≈ '
    + nf.format(Math.round(addedBytes / (summary.nativeRatio ?? 3.34))) + ' token ⇒ 净 ≈ '
    + nf.format(summary.nativeSaved - Math.round(addedBytes / (summary.nativeRatio ?? 3.34))) + ' token/请求')
}
if (summary.ptcSaved !== undefined) {
  const worst = Math.round(2 * (summary.memberMax ?? 0) / (summary.ptcRatio ?? 3.15))
  const best = Math.round(2 * (summary.memberMin ?? 0) / (summary.ptcRatio ?? 3.15))
  console.log('  PTC ：省 ≈ ' + nf.format(summary.ptcSaved) + ' token/请求，新增 ≈ ' + best + '~' + worst
    + ' token（区间估计）⇒ 净 ≈ ' + nf.format(summary.ptcSaved - worst) + '~' + nf.format(summary.ptcSaved - best) + ' token/请求')
}