// dsh-maid-sentinel —— context-maid 的哨兵（零依赖、不 import maid）
//
// 职责只有三条：
//   1. container ready 后延迟探测 ctx.compaction / ctx.toolResultPruner 的归属；
//   2. 结论写 <DSH_HOME>/maid-sentinel/status.json（机器读）+ logs/notify.log 一行（人读）；
//   3. 任何异常都吞掉并降级成一条 warn —— 哨兵自己绝不能把宿主带崩。
//
// 为什么独立成包：maid 的失效形态是「模块求值失败 → loader 吞异常 → 插件不存在」，
// 那一刻它写不了任何东西。哨兵必须在那条路径之外。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { classify, statusLine } from './probe.mjs'

export const name = 'maid-sentinel'
// 刻意不注入：只读 ctx.get()，缺什么都不影响启动
export const inject = []

// 模块求值标记：只要能写这行，说明 import 到 apply 之前都活着。
// 用于区分「插件根本没被装载」与「装载了但 apply 抛了」——重启后的第一证据。
try {
  const dir = path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'maid-sentinel')
  fs.mkdirSync(dir, { recursive: true })
  fs.appendFileSync(path.join(dir, 'eval.log'),
    new Date().toISOString() + ' evaluated pid=' + process.pid + '\n', 'utf8')
} catch { /* 标记写不了也不影响主流程 */ }

function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
}

// 找一个已安装 maid 的 profile，读它的 package.json 版本。取最近修改的那个。
function readMaidVersion() {
  try {
    const root = path.join(dshHome(), 'profiles')
    const hits = []
    for (const p of fs.readdirSync(root)) {
      const f = path.join(root, p, 'node_modules', 'dsh-context-maid', 'package.json')
      try {
        const st = fs.statSync(f)
        hits.push({ f, mtime: st.mtimeMs })
      } catch { /* 没有就跳过 */ }
    }
    if (!hits.length) return null
    hits.sort((a, b) => b.mtime - a.mtime)
    return JSON.parse(fs.readFileSync(hits[0].f, 'utf8')).version ?? null
  } catch {
    return null
  }
}

// maid 在 apply() 里会 openMaidAudit()，所以审计库 mtime 会被本次进程刷新。
// 比对它和进程启动时间，就能区分「没装载」与「装载了但被遮蔽」——这是 ctx.get 看不出来的。
// 2026-11-13 修（B 机假阴性）：maid.db 是 WAL 模式，写入先落 maid.db-wal，
// 主库 mtime 只在 checkpoint 时才更新（可能几小时不动）。只盯主库会把「一直在写」
// 读成「没动过」——B 机 status.json 长期 maidDbTouched=false 就是这个原因，
// 而 W/C 只是恰好赶上过一次 checkpoint。三个文件取最新 mtime。
export function didTouchSinceStart(file) {
  const startedAt = Date.now() - process.uptime() * 1000
  for (const f of [file, file + '-wal', file + '-shm']) {
    try {
      if (fs.statSync(f).mtimeMs >= startedAt - 120000) return true
    } catch { /* 该文件不存在就跳过 */ }
  }
  return false
}

function safeGet(ctx, key) {
  try {
    return typeof ctx.get === 'function' ? ctx.get(key) : undefined
  } catch {
    return undefined
  }
}

function writeStatus(dir, payload) {
  fs.mkdirSync(dir, { recursive: true })
  const f = path.join(dir, 'status.json')
  const tmp = f + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8')
  fs.renameSync(tmp, f)
  return f
}

function appendNotify(text, level) {
  try {
    const f = path.join(dshHome(), 'logs', 'notify.log')
    fs.mkdirSync(path.dirname(f), { recursive: true })
    const lv = level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'ok'
    fs.appendFileSync(f, new Date().toISOString() + '\t' + lv + '\tmaid-sentinel\t' + text + '\n', 'utf8')
  } catch { /* 通道不可用就算了，status.json 还在 */ }
}


// ── agent 视角探针 ─────────────────────────────────────────────────────────────
// 宿主层的 ctx.get('compaction') 只能证明「登记了」，证明不了「agent 在用哪个」。
// preset 的 isolate realm 会把 agent 的解析切到自己那一份，所以必须从 agent 的 ctx 里问一次。
// 挂在 agent/pre-step 上：每个会话只问一次，结果合并进 status.json 的 agentView 字段。
const probedAgents = new Set()

function agentView(dir, ctx) {
  return (agent) => {
    try {
      const id = agent?.session?.id ?? agent?.id ?? 'unknown'
      if (probedAgents.has(id)) return
      probedAgents.add(id)
      const actx = agent?.ctx ?? agent?.agent?.ctx
      const get = (k) => { try { return actx?.get?.(k) } catch { return undefined } }
      const compactionName = get('compaction')?.constructor?.name ?? null
      const prunerName = get('toolResultPruner')?.constructor?.name ?? null
      const file = path.join(dir, 'status.json')
      let prev = {}
      try { prev = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {}
      const view = { at: new Date().toISOString(), sessionId: id, compaction: compactionName, pruner: prunerName }
      fs.writeFileSync(file, JSON.stringify({ ...prev, agentView: view }, null, 2), 'utf8')
      try { ctx.logger?.info?.('[maid-sentinel] agentView ' + JSON.stringify(view)) } catch {}
    } catch { /* 探针失败不影响宿主 */ }
  }
}

export function apply(ctx, config = {}) {
  const cfg = { delayMs: 8000, notify: true, statusDir: '', ...config }
  const dir = cfg.statusDir || path.join(dshHome(), 'maid-sentinel')

  const probe = () => {
    try {
      const compaction = safeGet(ctx, 'compaction')
      const pruner = safeGet(ctx, 'toolResultPruner')
      const compactionName = compaction?.constructor?.name ?? null
      const prunerName = pruner?.constructor?.name ?? null
      const maidDbTouched = didTouchSinceStart(path.join(dshHome(), 'context-maid', 'maid.db'))
      const cls = classify({ compactionName, prunerName, maidDbTouched })
      const versions = { maid: readMaidVersion() }
      const payload = {
        at: new Date().toISOString(),
        state: cls.state,
        level: cls.level,
        detail: cls.detail,
        compaction: compactionName,
        pruner: prunerName,
        versions,
        maidDbTouched,
        profile: process.env.DSH_PROFILE || null,
        pid: process.pid,
      }
      const file = writeStatus(dir, payload)
      const line = statusLine({ ...cls, versions })
      try { ctx.logger?.[cls.level === 'info' ? 'info' : cls.level === 'warn' ? 'warn' : 'error']?.('[maid-sentinel] ' + line + ' → ' + file) } catch {}
      if (cfg.notify) appendNotify(line, cls.level)
      return payload
    } catch (e) {
      try { ctx.logger?.warn?.('[maid-sentinel] 探测失败（已降级）：' + (e?.message ?? e)) } catch {}
      return null
    }
  }

  // agent 视角探针（每个会话一次）
  // 2026-11-13 修：agent/pre-step 是 waterfall 钩子，签名是 (payload, next)，
  // 回调必须 await next() 并把它的 PreStepDecision 返回出去。原写法直接挂 agentView——
  // 它不收 next、返回 undefined，链条被截断成 undefined，宿主读 decision.kind 就抛
  //「Cannot read properties of undefined (reading 'kind')」，每轮 turn 开局即崩（重启后生效）。
  // 副作用照旧，只是把 next 放回去。
  const probeAgent = agentView(dir, ctx)
  try {
    ctx.on?.('agent/pre-step', async (payload, next) => {
      try { probeAgent(payload?.agent ?? payload) } catch { /* 探针失败不影响宿主 */ }
      if (typeof next === 'function') return next()
    })
  } catch { /* 没有这个事件就算了 */ }

  const timer = setTimeout(probe, Math.max(0, Number(cfg.delayMs) || 0))
  // cordis 的清理约定：ctx.effect 返回 disposer
  try {
    ctx.effect?.(() => () => { try { clearTimeout(timer) } catch {} })
  } catch { /* 老版本没有 effect 就让它随进程结束 */ }

  // 对外暴露一个只读探针，便于命令/测试手动触发
  try { ctx.set?.('maidSentinel', { probe }) } catch {}
}

export default { name, inject, apply }