// src/store.mjs — WorkState SQLite Provider（node:sqlite，零依赖）。
//
// WorkState 与 User Memory 分库逻辑上分离（契约 CONTRACTS.md §5，见 my-plugins/acp-docs/）：
// - 当前工作状态（goal/decisions/checkpoints/...）是 project state，
//   不应被向量 recall 的偶然相关度决定是否存在
// - MVP 只通过 /checkpoint 显式持久化（human-checkable，不每 turn LLM 总结）
//
// 存储：单表 work_state（scope_id + project_id 唯一），数组字段 JSON 序列化。

import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, existsSync } from 'node:fs'
import path from 'node:path'
import { homedir as osHomedir } from 'node:os'
import { createHash } from 'node:crypto'
import { checkWrite, isBlocking, summarizeViolations } from './fence.mjs'

const PRAGMAS = 'PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS work_state (
  id            TEXT PRIMARY KEY,        -- hash(scope_id + project_id)
  scope_id      TEXT NOT NULL,
  project_id    TEXT NOT NULL DEFAULT '',
  goal          TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'planned',  -- planned/active/blocked/paused/in_review/done
  focus         TEXT,
  decisions     TEXT NOT NULL DEFAULT '[]',  -- JSON [{text, reason?, evidenceIds[]}]
  checkpoints   TEXT NOT NULL DEFAULT '[]',  -- JSON [{timestamp, state, evidenceIds[]}]
  unresolved    TEXT NOT NULL DEFAULT '[]',  -- JSON string[]
  next_steps    TEXT NOT NULL DEFAULT '[]',  -- JSON string[]
  artifacts     TEXT NOT NULL DEFAULT '[]',  -- JSON string[]
  handoff       TEXT,                        -- JSON {summary, nextAgentHints[]} | null
  version       INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_work_scope_project ON work_state (scope_id, project_id);

-- P1-3（2026-09-02）：可观测闭环。没有它答不出"这功能这周被用了几次、有多少 next 被完成"。
CREATE TABLE IF NOT EXISTS work_audit (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  ts        INTEGER NOT NULL,
  op        TEXT NOT NULL,        -- save | skip-nochange | stale-version | auto-goal | inject | error | done
  scope_id  TEXT NOT NULL DEFAULT '',
  detail    TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_work_audit_ts ON work_audit (ts);
`

/**
 * 状态枚举（契约 CONTRACTS.md §5，见 my-plugins/acp-docs/）。
 *
 * 2026-09-09 加 `in_review`：完成权分离——模型只能把目标推到 `in_review` 并附交付物，
 * `done` 由人类通过 /checkpoint status done 确认（对标 DSH-taskboard「模型工具集故意没有 accept」）。
 */
export const WORK_STATUSES = Object.freeze(['planned', 'active', 'blocked', 'paused', 'in_review', 'done'])

/**
 * 版本冲突：写入方持有的 expectedVersion 与库中当前版本不一致。
 * 语义 = 让并发写成为可检测问题，而不是后写者静默覆盖前写者。
 */
export class WorkStateVersionConflictError extends Error {
  constructor(currentVersion) {
    super('stale version: expectedVersion mismatch (current=' + currentVersion + ')')
    this.name = 'WorkStateVersionConflictError'
    this.code = 'WC_STALE_VERSION'
    this.currentVersion = currentVersion
  }
}

/**
 * @param {object} opts
 * @param {string} [opts.dir] - 默认 $DSH_HOME/dsh-work-continuity
 * @returns {object} WorkState Provider 句柄
 */
export function openWorkStore(opts = {}) {
  // P2-2 根治（2026-09-07 审计）：dir 空值/缺省必须落到稳定绝对路径——
  // 旧实现 path.join("", ...) 相对 cwd 落库（曾致仓库内 work.db 残留）；
  // 解析顺序：opts.dir → $DSH_HOME/dsh-work-continuity → ~/.dsh/dsh-work-continuity（终兜底）
  const home = process.env.DSH_HOME || path.join(osHomedir(), '.dsh')
  const dir = (opts.dir && String(opts.dir).trim())
    ? String(opts.dir).trim()
    : path.join(home, 'dsh-work-continuity')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const dbPath = path.join(dir, 'work.db')
  const db = new DatabaseSync(dbPath)
  db.exec(PRAGMAS)
  db.exec(SCHEMA)
  // 迁移：completed_steps（P1-3 完成率闭环）。列已存在时 ALTER 抛错，忽略即可。
  try { db.exec("ALTER TABLE work_state ADD COLUMN completed_steps TEXT NOT NULL DEFAULT '[]'") } catch { /* 已迁移 */ }
  // 2026-09-07：next_meta（与 next_steps 下标对齐：deadline/deliverable）。列已存在时忽略。
  try { db.exec("ALTER TABLE work_state ADD COLUMN next_meta TEXT NOT NULL DEFAULT '[]'") } catch { /* 已迁移 */ }

  /** WorkState 键：scope_id + project_id */
  function keyOf(scopeId, projectId = '') {
    return `${scopeId}::${projectId}`
  }

  /**
   * 读取 WorkState（无则返回 null）。
   * @param {object} q - { scopeId, projectId? }
   * @returns {object|null}
   */
  function get({ scopeId, projectId = '' }) {
    const id = keyOf(scopeId, projectId)
    const row = db.prepare('SELECT * FROM work_state WHERE id = ?').get(id)
    return row ? toWorkState(row) : null
  }

  /**
   * 保存/创建 WorkState（upsert，version 递增）。
   * @param {object} input - { scopeId, projectId?, goal?, status?, focus?, decisions?, checkpoints?, unresolved?, nextSteps?, artifacts?, handoff? }
   * @returns {object} 保存后的 WorkState
   */
  function save(input) {
    if (input.status !== undefined && !WORK_STATUSES.includes(input.status)) {
      throw new TypeError(`status must be one of: ${WORK_STATUSES.join(' | ')}`)
    }
    const id = keyOf(input.scopeId, input.projectId ?? '')
    const existing = db.prepare('SELECT * FROM work_state WHERE id = ?').get(id)
    // 乐观并发（2026-09-09）：写入方可选携带 expectedVersion；不一致即拒绝，绝不静默覆盖。
    // 检查放在 no-change 短路之前——"内容相同"不等于"没人改过"。
    if (input.expectedVersion !== undefined && input.expectedVersion !== null) {
      const currentVersion = existing ? existing.version : 0
      if (input.expectedVersion !== currentVersion) {
        appendAudit({ op: 'stale-version', scopeId: input.scopeId, detail: 'expected=' + input.expectedVersion + ' current=' + currentVersion })
        throw new WorkStateVersionConflictError(currentVersion)
      }
    }
    const now = Date.now()
    const version = existing ? existing.version + 1 : 1

    const payload = {
      id,
      scope_id: input.scopeId,
      project_id: input.projectId ?? '',
      goal: input.goal ?? existing?.goal ?? '',
      status: input.status ?? existing?.status ?? 'planned',
      focus: input.focus !== undefined ? input.focus : existing?.focus ?? null,
      decisions: JSON.stringify(input.decisions ?? JSON.parse(existing?.decisions ?? '[]')),
      checkpoints: JSON.stringify(input.checkpoints ?? JSON.parse(existing?.checkpoints ?? '[]')),
      unresolved: JSON.stringify(input.unresolved ?? JSON.parse(existing?.unresolved ?? '[]')),
      next_steps: JSON.stringify(input.nextSteps ?? JSON.parse(existing?.next_steps ?? '[]')),
      next_meta: JSON.stringify(input.nextMeta ?? JSON.parse(existing?.next_meta ?? '[]')),
      artifacts: JSON.stringify(input.artifacts ?? JSON.parse(existing?.artifacts ?? '[]')),
      completed_steps: JSON.stringify(input.completedSteps ?? JSON.parse(existing?.completed_steps ?? '[]')),
      handoff: input.handoff !== undefined ? JSON.stringify(input.handoff) : (existing?.handoff ?? null),
      version,
      created_at: existing?.created_at ?? now,
      updated_at: now,
    }

    // 便宜门控（2026-09-02）：内容无变化就不写、不涨 version、不动 updated_at。
    // 借鉴外部实测——把"每次触发都付出成本"变成"只有真变化才付出成本"。
    if (existing) {
      const same = existing.goal === payload.goal
        && existing.status === payload.status
        && (existing.focus ?? null) === (payload.focus ?? null)
        && existing.decisions === payload.decisions
        && existing.checkpoints === payload.checkpoints
        && existing.unresolved === payload.unresolved
        && existing.next_steps === payload.next_steps
        && (existing.next_meta ?? '[]') === payload.next_meta
        && existing.artifacts === payload.artifacts
        && (existing.completed_steps ?? '[]') === payload.completed_steps
        && (existing.handoff ?? null) === (payload.handoff ?? null)
      if (same) {
        appendAudit({ op: 'skip-nochange', scopeId: input.scopeId, detail: 'no field changed' })
        return toWorkState(existing)
      }
    }

    // 写入围栏（2026-10-24，见 src/fence.mjs / docs/ops/weaver-workstate-fence-20261024.md）：
    // 默认「只留痕不阻塞」——先把违规记进 work_audit(op=fence)，等 fold 对账跑出基线、
    // 确认误报率之后再改默认。要立即拒写就设环境变量 WC_FENCE=block。
    try {
      if (existing) {
        const pj = (s) => { try { return JSON.parse(s ?? '[]') } catch { return [] } }
        const before = {
          decisions: pj(existing.decisions), nextSteps: pj(existing.next_steps),
          unresolved: pj(existing.unresolved), artifacts: pj(existing.artifacts),
        }
        const after = {
          decisions: pj(payload.decisions), nextSteps: pj(payload.next_steps),
          unresolved: pj(payload.unresolved), artifacts: pj(payload.artifacts),
        }
        const verdict = checkWrite({
          before, after,
          retired: Array.isArray(input.fenceRetired) ? input.fenceRetired : [],
          rewrites: Array.isArray(input.fenceRewrites) ? input.fenceRewrites : [],
          source: input.source,
        })
        if (!verdict.ok) {
          // detail 列只有 500 字符：v1 直接 slice JSON 会截成解析不了的半截（实测 104/127 条坏）。
          appendAudit({ op: 'fence', scopeId: input.scopeId, detail: summarizeViolations(verdict.violations) })
          const blocking = verdict.violations.filter(isBlocking)
          if (blocking.length && process.env.WC_FENCE === 'block') {
            throw new Error('WC_FENCE_BLOCKED: ' + blocking.map((b) => b.code + ':' + b.detail).join(' | '))
          }
        }
      }
    } catch (err) {
      if (String(err?.message || '').startsWith('WC_FENCE_BLOCKED')) throw err
      // 围栏自身失败不影响主流程（fail-open）
    }

    db.prepare(`
      INSERT OR REPLACE INTO work_state (
        id, scope_id, project_id, goal, status, focus, decisions, checkpoints,
        unresolved, next_steps, next_meta, artifacts, completed_steps, handoff, version, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      payload.id, payload.scope_id, payload.project_id, payload.goal, payload.status,
      payload.focus, payload.decisions, payload.checkpoints, payload.unresolved,
      payload.next_steps, payload.next_meta, payload.artifacts, payload.completed_steps, payload.handoff, payload.version,
      payload.created_at, payload.updated_at,
    )
    // 写入链（2026-10-24）：每次 save 记一条内容哈希 + 指向上一条，形成可校验的链。
    // 为什么不是「从 session 事件重放」：本环境里工具调用都包在 run_code 里，
    // tool/call 只有 run_code 一种，嵌套调用不是一等事件（2026-10-24 实测 297 条全是 run_code）。
    // 所以账本只能落在插件自己手上：哈希链能回答「DB 内容是否被旁路改过」。
    let prevHash = ''
    try {
      const prev = db.prepare("SELECT detail FROM work_audit WHERE op='save' AND scope_id=? AND detail LIKE '%h=%' ORDER BY id DESC LIMIT 1").get(input.scopeId)
      const m = prev && /h=([0-9a-f]{16})/.exec(prev.detail)
      if (m) prevHash = m[1]
    } catch { /* 老库没有该列形态时忽略 */ }
    const stateHash = createHash('sha256').update(JSON.stringify([
      payload.goal, payload.status, payload.focus, payload.decisions,
      payload.next_steps, payload.unresolved, payload.artifacts,
    ])).digest('hex').slice(0, 16)
    appendAudit({
      op: 'save',
      scopeId: input.scopeId,
      detail: 'version=' + payload.version + ' h=' + stateHash + ' prev=' + (prevHash || '-') + ' src=' + (input.source?.id || '-'),
    })
    return get({ scopeId: input.scopeId, projectId: input.projectId ?? '' })
  }

  /** P1-3：审计写入（自身失败不得影响主流程） */
  function appendAudit({ op, scopeId = '', detail = '' }) {
    try {
      db.prepare('INSERT INTO work_audit (ts, op, scope_id, detail) VALUES (?, ?, ?, ?)')
        .run(Date.now(), String(op), String(scopeId), String(detail).slice(0, 500))
    } catch { /* 审计失败不阻断 */ }
  }

  /** P1-3：全部 WorkState（stats 用） */
  function list() {
    return db.prepare('SELECT * FROM work_state ORDER BY updated_at DESC').all().map(toWorkState)
  }

  /** P1-3：审计统计（最近 N 天按 op 汇总） */
  function auditStats(days = 7) {
    const since = Date.now() - days * 86400000
    return db.prepare('SELECT op, COUNT(*) AS n FROM work_audit WHERE ts >= ? GROUP BY op ORDER BY n DESC')
      .all(since)
      .map((r) => ({ op: r.op, count: r.n }))
  }

  function close() { db.close() }

  return { db, dbPath, get, save, close, list, appendAudit, auditStats }
}

function toWorkState(row) {
  return {
    id: row.id,
    scopeId: row.scope_id,
    projectId: row.project_id,
    goal: row.goal,
    status: row.status,
    focus: row.focus,
    decisions: JSON.parse(row.decisions),
    checkpoints: JSON.parse(row.checkpoints),
    unresolved: JSON.parse(row.unresolved),
    nextSteps: JSON.parse(row.next_steps),
    nextMeta: JSON.parse(row.next_meta ?? '[]'),
    artifacts: JSON.parse(row.artifacts),
    completedSteps: JSON.parse(row.completed_steps ?? '[]'),
    handoff: row.handoff ? JSON.parse(row.handoff) : null,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}