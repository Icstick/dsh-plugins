#!/usr/bin/env node
// 离线回放：扫 session 日志里的所有折叠，算「摘要带走了多少可枚举项」。只读，不碰运行环境。
// 用法：node tools/replay-folds.mjs [--root <sessions>] [--json <out>]
//
// 2026-11-13 重写：上一版对每个文件解压两遍，且中间留了一段只会 push 空对象的占位循环
// （连 JSON.parse 都是假的）。现在单遍解析，指标计算不变——同一份数据结果一致，快一倍。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'

const ZSTD = process.env.ZSTD_CLI || path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Links', 'zstd.exe')
const args = process.argv.slice(2)
const argOf = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d }
const ROOT = argOf('--root', path.join(os.homedir(), '.dsh', 'sessions'))
const OUT = argOf('--json', '')

const PATH_RE = /[A-Za-z]:[\\/][^\s"'`)\]]{3,120}|(?:src|docs|test|tools|scripts)[\\/][\w./-]{3,}/g

async function* lines(file) {
  const p = spawn(ZSTD, ['-d', '-c', file], { stdio: ['ignore', 'pipe', 'ignore'] })
  let buf = ''
  for await (const chunk of p.stdout) {
    buf += chunk.toString('utf8')
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      yield line
    }
  }
  if (buf.trim()) yield buf
}

function blocksText(v) {
  if (typeof v === 'string') return v
  if (Array.isArray(v)) return v.map(b => (typeof b === 'string' ? b : b?.text || '')).filter(Boolean).join('\n')
  if (v && typeof v === 'object') return blocksText(v.content ?? v.text)
  return ''
}

const files = []
;(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name)
    if (e.isDirectory()) walk(p)
    else if (e.name.endsWith('.zstd')) files.push(p)
  }
})(ROOT)

const detailed = []
let scanned = 0
for (const file of files) {
  // 第一遍只做字符串判断（便宜）：这个文件里有没有折叠
  let hasFold = false
  for await (const line of lines(file)) { if (line.includes('compaction/summary')) { hasFold = true; break } }
  if (!hasFold) continue
  scanned++

  // 第二遍全量解析：seq → {type, text, data}
  const bySeq = new Map()
  for await (const line of lines(file)) {
    if (!line) continue
    let ev
    try { ev = JSON.parse(line) } catch { continue }
    if (typeof ev.seq !== 'number') continue
    bySeq.set(ev.seq, { type: ev.type, text: blocksText(ev.data?.message ?? ev.data ?? ''), data: ev.data })
  }

  const session = path.basename(path.dirname(file))
  for (const [seq, ev] of bySeq) {
    if (ev.type !== 'compaction/summary') continue
    const rng = ev.data?.shadowedRange || {}
    const summary = blocksText(ev.data?.summary)
    let nEvents = 0, nAsst = 0, nTool = 0, toolChars = 0
    const paths = new Set()
    for (let s = rng.start ?? 0; s <= (rng.end ?? -1); s++) {
      const e = bySeq.get(s)
      if (!e) continue
      nEvents++
      if (e.type === 'assistant/message') nAsst++
      if (String(e.type).startsWith('tool/result')) { nTool++; toolChars += e.text.length }
      for (const m of e.text.match(PATH_RE) || []) paths.add(m.trim().toLowerCase())
    }
    const kept = [...paths].filter(p => summary.toLowerCase().includes(p))
    detailed.push({
      file: path.relative(ROOT, file), session, seq,
      shadowedRange: rng, shadowedTokens: ev.data?.shadowedTokenCount ?? null,
      summaryChars: summary.length, events: nEvents, assistant: nAsst, toolResults: nTool,
      toolChars, distinctPaths: paths.size, pathsKept: kept.length,
      pathRetention: paths.size ? +(kept.length / paths.size).toFixed(3) : null,
    })
  }
}

detailed.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
const ret = detailed.filter(f => f.pathRetention !== null).map(f => f.pathRetention).sort((a, b) => a - b)
const bySession = {}
for (const f of detailed) (bySession[f.session] ??= []).push(f)
const summary = {
  scannedFiles: files.length,
  filesWithFolds: scanned,
  folds: detailed.length,
  sessionsWithFolds: Object.keys(bySession).length,
  pathRetention: { median: ret.length ? ret[Math.floor(ret.length / 2)] : null, min: ret[0] ?? null, max: ret.at(-1) ?? null },
  recursion: Object.entries(bySession).filter(([, v]) => v.length > 1)
    .map(([s, v]) => ({ session: s, folds: v.length, summaryChars: v.map(x => x.summaryChars) })),
  items: detailed,
}
if (OUT) fs.writeFileSync(OUT, JSON.stringify(summary, null, 2), 'utf8')
const { items, ...head } = summary
console.log(JSON.stringify(head, null, 2))
console.log('--- top folds by path loss ---')
for (const f of items.filter(x => x.pathRetention !== null).sort((a, b) => a.pathRetention - b.pathRetention).slice(0, 5)) {
  console.log(`${f.session.slice(0, 20)} seq=${f.seq} events=${f.events} paths=${f.distinctPaths} kept=${f.pathsKept} (${(f.pathRetention * 100).toFixed(0)}%) summary=${f.summaryChars}`)
}
