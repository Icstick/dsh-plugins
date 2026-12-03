#!/usr/bin/env node
// scripts/fence-report.mjs —— 围栏误报率读数（2026-11-04）
//
// 为什么需要它：围栏从「只告警」转成「WC_FENCE=block 拒写」的唯一判据，是误报率。
// 没有可重复的读数，这个判据就只是感觉。
//
// 用法：
//   node scripts/fence-report.mjs                 # 最近 500 条 fence 审计
//   node scripts/fence-report.mjs --days 7        # 只看最近 7 天
//   node scripts/fence-report.mjs --db <path>     # 指定库（默认 $DSH_HOME/dsh-work-continuity/work.db）
//
// 输出：按违规码分组计数 + 每类一条样本 + 解析失败条数。
// 解析失败（bad）只该出现在 v1 写下的历史记录里（detail 被 slice 截断）；v2 起应恒为 0。

import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'

const argv = process.argv.slice(2)
const argOf = (name, dflt) => {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt
}
const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const dbPath = argOf('--db', path.join(home, 'dsh-work-continuity', 'work.db'))
const days = Number.parseInt(argOf('--days', '0'), 10) || 0
const limit = Number.parseInt(argOf('--limit', '500'), 10) || 500

const db = new DatabaseSync(dbPath)
const since = days ? Date.now() - days * 86400000 : 0
const rows = db.prepare(
  'SELECT id, ts, scope_id, detail FROM work_audit WHERE op = ? AND ts >= ? ORDER BY id DESC LIMIT ?',
).all('fence', since, limit)

const byCode = {}
const samples = {}
let bad = 0
let legacy = 0
for (const r of rows) {
  let parsed
  try { parsed = JSON.parse(r.detail) } catch { bad += 1; continue }
  // v2 形状：{ c: {code: n}, v: [[code, section, sim, detail]] }
  if (parsed && parsed.c && typeof parsed.c === 'object') {
    for (const [code, n] of Object.entries(parsed.c)) {
      byCode[code] = (byCode[code] || 0) + n
      if (!samples[code] && Array.isArray(parsed.v)) {
        const hit = parsed.v.find((x) => x[0] === code)
        if (hit) samples[code] = String(hit[3] || '').slice(0, 90)
      }
    }
    continue
  }
  // v1 形状：裸 violations 数组（可能残缺）
  if (Array.isArray(parsed)) {
    for (const v of parsed) {
      if (!v || !v.code) continue
      byCode[v.code] = (byCode[v.code] || 0) + 1
      if (!samples[v.code]) samples[v.code] = String(v.detail || '').slice(0, 90)
    }
    continue
  }
  legacy += 1
}

const total = Object.values(byCode).reduce((a, b) => a + b, 0)
console.log('[fence] ' + dbPath)
console.log('  窗口: ' + (days ? '最近 ' + days + ' 天' : '最近 ' + limit + ' 条审计') + ' | 审计条数: ' + rows.length)
console.log('  违规计数: ' + (total || 0) + (byCode.SOURCE_REQUIRED ? '（其中 SOURCE_REQUIRED=' + byCode.SOURCE_REQUIRED + '，不阻塞）' : ''))
for (const [code, n] of Object.entries(byCode).sort((a, b) => b[1] - a[1])) {
  console.log('    ' + code.padEnd(22) + String(n).padStart(4) + '  ' + (samples[code] || ''))
}
if (!total) console.log('    （无违规）')
console.log('  不可解析: ' + bad + (bad ? '  ← v1 截断的历史记录，v2 起应为 0' : ''))
if (legacy) console.log('  未知形状: ' + legacy)
db.close()

// 退出码：不可解析记录 > 0 时给 1，方便挂进巡检
process.exitCode = bad > 0 ? 1 : 0
