// src/load-mark.mjs — 装配打点（B20 收尾，2026-11-20）
//
// 为什么需要：maid 有过两次「entry 在、disabled=false、无 fiber、界面无感」的静默失败
// （B16 依赖树断裂、B19 契约降级）。两次共同的难点是**分不清挂在哪个阶段**：
// 模块解析阶段挂了，apply 根本没被调用；apply 进来了但中途抛了，同样是「没反应」。
// 一行落盘就能把这两件事分开：有这行 = apply 进来了；没有 = 更早。
//
// 纪律：只追加一行 JSONL，任何异常都吞掉 —— 装配期不能因为日志把整个插件炸掉。

import fs from 'node:fs'
import path from 'node:path'

export const LOAD_LOG_NAME = 'load.log'

/**
 * 追加一条装载打点。成功返回 true，任何失败返回 false（不抛）。
 * @param {string} auditDir - 已经算好的审计目录（与 maid.db 同层）
 * @param {Record<string, unknown>} [meta] - 额外字段（entry / version / enabled / degraded 等）
 * @returns {boolean}
 */
export function markLoad(auditDir, meta = {}) {
  try {
    if (!auditDir) return false
    fs.mkdirSync(auditDir, { recursive: true })
    const line = JSON.stringify({
      t: new Date().toISOString(),
      pid: process.pid,
      ...meta,
    })
    fs.appendFileSync(path.join(auditDir, LOAD_LOG_NAME), line + '\n')
    return true
  } catch {
    return false
  }
}

export default { LOAD_LOG_NAME, markLoad }
