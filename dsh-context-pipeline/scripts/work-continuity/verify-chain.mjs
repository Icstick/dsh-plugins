// verify-chain.mjs —— 校验 work_state 的写入链（只读）
// 用法：node scripts/verify-chain.mjs <work.db>
// 判据：每条 op=save 的 h= 与 prev= 首尾相接；最新一条 h= 与 DB 当前内容哈希一致。
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'

const dbPath = process.argv[2]
if (!dbPath) { console.error('用法: node scripts/verify-chain.mjs <work.db>'); process.exit(2) }
const db = new DatabaseSync(dbPath, { readOnly: true })
const rows = db.prepare("SELECT id, scope_id, detail FROM work_audit WHERE op='save' AND detail LIKE '%h=%' ORDER BY id").all()
const byScope = new Map()
for (const r of rows) {
  const h = /h=([0-9a-f]{16})/.exec(r.detail)?.[1]
  const prev = /prev=([0-9a-f]{16}|-)/.exec(r.detail)?.[1]
  if (!h) continue
  if (!byScope.has(r.scope_id)) byScope.set(r.scope_id, [])
  byScope.get(r.scope_id).push({ id: r.id, h, prev })
}
const stateHash = (s) => createHash('sha256').update(JSON.stringify([
  s.goal, s.status, s.focus, s.decisions, s.next_steps, s.unresolved, s.artifacts,
])).digest('hex').slice(0, 16)

let bad = 0
for (const [scope, chain] of byScope) {
  const st = db.prepare('SELECT * FROM work_state WHERE scope_id=?').get(scope)
  let broken = 0
  for (let i = 1; i < chain.length; i++) {
    if (chain[i].prev !== chain[i - 1].h) { broken++; bad++; }
  }
  const latest = chain[chain.length - 1]
  const current = st ? stateHash(st) : null
  const tailOk = current === latest.h
  if (!tailOk) bad++
  console.log(scope, '| saves=' + chain.length, '| chain_breaks=' + broken, '| tail_matches_db=' + tailOk,
    '| head=' + (chain[0]?.h || '-'), '| tail=' + (latest?.h || '-'), '| db=' + (current || '-'))
}
if (!rows.length) console.log('(还没有带哈希的 save 记录——链从下一次写入开始累积)')
// 围栏观察（2026-10-24）：近 7 天 op=fence 的条数——判断误报率、决定要不要把 WC_FENCE 切成 block。
const since = Date.now() - 7 * 86400000
const fence = db.prepare("SELECT count(*) c FROM work_audit WHERE op='fence' AND ts>=?").get(since).c
const fenceAll = db.prepare("SELECT count(*) c FROM work_audit WHERE op='fence'").get().c
console.log('fence7d=' + fence + ' fenceAll=' + fenceAll)
console.log(bad === 0 ? 'CHAIN_OK' : 'CHAIN_BROKEN(' + bad + ')')
process.exit(bad === 0 ? 0 : 1)
