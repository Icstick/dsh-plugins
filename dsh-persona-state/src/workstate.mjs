/**
 * 只读读 work_state（dsh-work-continuity 的 SQLite）。fail-open：任何故障返回 null，绝不抛。
 * 用 node:sqlite 的 readOnly 打开，不写、不加锁竞争。
 * @module dsh-persona-state/workstate
 */

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { normalizeWorkRow } from "./state.mjs"

/** 默认库路径：显式配置 → DSH_HOME → ~/.dsh（DSH_HOME 不可靠，见 dev-lessons 环境与路径 1）。 */
export function defaultDbPath(env = process.env) {
  const home = env && env.DSH_HOME ? env.DSH_HOME : path.join(os.homedir(), ".dsh")
  return path.join(home, "dsh-work-continuity", "work.db")
}

/** 读一行 work_state。读不到（不存在/无表/加锁/无 sqlite）一律 null。 */
export function readWorkState(dbPath, scopeId) {
  try {
    const p = dbPath && fs.existsSync(dbPath) ? dbPath : defaultDbPath()
    if (!fs.existsSync(p)) return null
    const sqlite = require_sqlite()
    if (!sqlite) return null
    const db = new sqlite.DatabaseSync(p, { readOnly: true })
    try {
      const row = scopeId
        ? db.prepare("SELECT * FROM work_state WHERE scope_id = ? ORDER BY updated_at DESC LIMIT 1").get(scopeId)
        : db.prepare("SELECT * FROM work_state ORDER BY updated_at DESC LIMIT 1").get()
      return normalizeWorkRow(row ?? null)
    } finally { db.close() }
  } catch {
    return null
  }
}

/** node:sqlite 在旧 Node 上不存在——用同步 require 探测，拿不到就降级。 */
function require_sqlite() {
  try {
    // eslint-disable-next-line
    return globalThis.__dshPersonaStateSqlite ?? (globalThis.__dshPersonaStateSqlite = createRequireSqlite())
  } catch { return null }
}

function createRequireSqlite() {
  try {
    const mod = process.getBuiltinModule ? process.getBuiltinModule("node:sqlite") : null
    return mod && mod.DatabaseSync ? mod : null
  } catch { return null }
}