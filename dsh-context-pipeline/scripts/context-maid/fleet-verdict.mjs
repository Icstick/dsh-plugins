// scripts/fleet-verdict.mjs —— 巡检判定（纯函数，可单测）
//
// 判据来自 docs/PLAN-20261113-structure-reliability.md R5：
// 「四台表里 4/4 loaded，且最近 op 在 24h 内（该机有会话时）」。
// 注意「该机有会话时」这一条：没有会话的机器 24h 没有 op 是正常的，
// 所以这里给 WARN 而不是 FAILED——判定要能让人一眼看出该不该动手。

/** 距今天数换算成小时；时间戳无效返回 null（不猜） */
export function ageHours(ts, now = Date.now()) {
  if (!ts) return null
  const ms = typeof ts === 'number' ? ts : Date.parse(ts)
  if (!Number.isFinite(ms)) return null
  return (now - ms) / 3600000
}

/**
 * @param {{probe?: {ok?: boolean, status?: object|null, audit?: object|null, error?: string|null}}} row
 * @param {number} [now] 参考时刻（默认现在）。注入它才能让测试不随日历腐坏。
 * @returns {string} OK / WARN… / FAILED…
 */
export function verdict(row, now = Date.now()) {
  const s = row?.probe?.status
  const a = row?.probe?.audit
  if (!row?.probe?.ok && !s) return '失败：读不到 status.json / 审计库'
  if (!s) return '失败：无哨兵自述'
  if (s.compaction !== 'MaidCompactionEngine') return 'FAILED：compaction=' + (s.compaction ?? 'undefined') + '（maid 没接管）'
  if (s.pruner !== 'MaidSlimmer') return 'FAILED：pruner=' + (s.pruner ?? 'undefined')
  if (!a) return 'WARN：有哨兵无审计库（从未策展过）'
  const age = ageHours(a.lastTs, now)
  if (age === null) return 'WARN：审计库空'
  if (age > 24) return 'WARN：最近一条 op ' + Math.round(age) + 'h 前（该机可能没会话）'
  return 'OK'
}

export default { verdict, ageHours }
