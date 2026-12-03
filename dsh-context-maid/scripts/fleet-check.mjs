#!/usr/bin/env node
// scripts/fleet-check.mjs —— 四机巡检（B19 R5）
//
// 判据（计划书 R5）：四台表里 4/4 loaded，且最近 op 在 24h 内（该机有会话时）。
//
// 做法：把 scripts/fleet-probe.cjs 通过 stdin 送进远端 node 跑（不往远端装东西、不 import 插件），
// 拿回一行 JSON，然后在本机合成一张表。**本脚本不写任何东西**，只读。
//
// 用法：
//   node scripts/fleet-check.mjs            # 全机
//   node scripts/fleet-check.mjs --json     # 只输出 JSON（给上层脚本用）
//   node scripts/fleet-check.mjs --only A B # 只查指定机器
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

import { verdict, ageHours } from './fleet-verdict.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

// 机队清单：ssh 别名 + 该机的 DSH_HOME。新增机器只改这里。
const FLEET = [
  { id: 'A', host: null, home: 'C:\\Users\\Administrator\\.dsh', label: 'DESKTOP-G4EAACD（澪）' },
  { id: 'B', host: 'b-server', home: 'C:\\Users\\ZOOT\\.dsh', label: 'ARKNIGHTS-PRTS-（灯）' },
  { id: 'W', host: 'w-server', home: 'C:\\Users\\NeoVox\\.dsh', label: 'STRIX-G18（雪）' },
  { id: 'C', host: 'cloud-server', home: '/home/ubuntu/.dsh-kokonoe', label: 'cloud-server（千寻）' },
]

const args = process.argv.slice(2)
const asJson = args.includes('--json')
const onlyIdx = args.indexOf('--only')
const only = onlyIdx >= 0 ? args.slice(onlyIdx + 1) : null

const probe = readFileSync(path.join(HERE, 'fleet-probe.cjs'), 'utf8')

function runProbe(host, home) {
  // Windows 远端走 powershell 太绕；直接 node，两张系统都认
  const remoteCmd = host ? ['ssh', [host, 'node', '-', home]] : ['node', ['-', home]]
  const r = spawnSync(remoteCmd[0], remoteCmd[1], { input: probe, encoding: 'utf8', timeout: 60000 })
  if (r.error) return { ok: false, error: 'spawn: ' + r.error.message }
  const text = String(r.stdout || '').trim()
  if (!text) return { ok: false, error: 'no output' + (r.stderr ? ': ' + String(r.stderr).trim().slice(0, 120) : '') }
  try {
    return JSON.parse(text.slice(text.indexOf('{')))
  } catch {
    return { ok: false, error: 'unparsable output: ' + text.slice(0, 120) }
  }
}

const rows = []
for (const m of FLEET) {
  if (only && !only.includes(m.id)) continue
  const probeResult = runProbe(m.host, m.home)
  rows.push({ id: m.id, label: m.label, probe: probeResult, verdict: '' })
  rows[rows.length - 1].verdict = verdict(rows[rows.length - 1])
}

if (asJson) {
  console.log(JSON.stringify(rows.map((r) => ({
    id: r.id, verdict: r.verdict, ok: r.probe.ok,
    compaction: r.probe.status?.compaction ?? null,
    pruner: r.probe.status?.pruner ?? null,
    maidDbTouched: r.probe.status?.maidDbTouched ?? null,
    lastOp: r.probe.audit?.lastOp ?? null,
    lastTs: r.probe.audit?.lastTs ?? null,
    folds: r.probe.audit?.folds ?? null,
    ops: r.probe.audit?.ops ?? null,
    error: r.probe.error ?? null,
  })), null, 2))
} else {
  const head = ['机', '压缩引擎', '瘦身', '最近 op', '折叠数', '判定']
  const table = rows.map((r) => {
    const s = r.probe.status
    const a = r.probe.audit
    const age = a?.lastTs ? ageHours(a.lastTs) : null
    return [
      r.id,
      s?.compaction ?? '—',
      s?.pruner ?? '—',
      a?.lastOp ? a.lastOp + (age !== null ? '（' + Math.round(age) + 'h 前）' : '') : '—',
      a?.folds === undefined ? '—' : String(a.folds),
      r.verdict,
    ]
  })
  const widths = head.map((h, i) => Math.max(...[h, ...table.map((t) => t[i])].map((s) => String(s).length)))
  const fmt = (cells) => cells.map((c, i) => String(c).padEnd(widths[i])).join('  ')
  console.log(fmt(head))
  console.log(widths.map((w) => '-'.repeat(w)).join('  '))
  for (const t of table) console.log(fmt(t))
  const ok = rows.filter((r) => r.verdict === 'OK').length
  console.log('\n' + ok + '/' + rows.length + ' OK')
  for (const r of rows) if (r.verdict !== 'OK' && r.probe?.error) console.log('  ' + r.id + ' error: ' + r.probe.error)
  process.exitCode = ok === rows.length ? 0 : 1
}
