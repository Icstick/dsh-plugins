// DSH 插件路由栅栏 —— 唯一真源（2026-10-25 立）
//
// 由来：同一件事曾经有 4 份互不等价的实现（diag-port 四道、voice-read 两段正则、
// fleet 无闸 + CORS *、resume-agent 无闸 + 误导性的 x-route-guard: 'local'）。
// 2026-10-25 查明第 4 道闸长期降级的真因后（知识库 software-config/wv-20261025-001），
// 抽成共享件。
//
// 路径约定：本文件在 <workspace>/_shared/guard.mjs，引用方在
// <workspace>/{plugins,my-plugins}/<pkg>/<sub>/<file>.mjs，故统一写 ../../../_shared/guard.mjs。
//
// 两种用法：
//   ① 有 res 的路由  → createGuard(ctx, { getConnection }) 返回 (req,res[,scope]) => 是否已拒绝
//   ② 只要一个布尔   → judgeRequest(req, { getConnection }) 返回 { allow, mark, code }

import { readFileSync, appendFileSync, mkdirSync, statSync, renameSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'

export const GUARD_HEADER = 'x-route-guard'
export const KEY_HEADER = 'x-local-ports-key'

// 共享密钥闸（2026-10-25 立）：
// 目的不是「防谁」，而是让这些路由在 GUI 挂掉那天**还能用** —— 没凭证的 curl 只能确认闸在、看不到内容；
// 带对密钥才能拿到东西。约束（与澪约定）：① 只在前三道闸之后判定，绝不让密钥绕过 deny-rebind/deny-origin；
// ② 密钥文件不进 _shared（那是 git 仓且推 cloud），落 %DSH_HOME%\run\local-ports.key；
// ③ 每次密钥放行都留一行日志（UA + 来源端口），绕过点本身就是账。
function defaultKeyFile () {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'run', 'local-ports.key')
}

// 日志落盘（2026-10-27 补）：DSH 是 GUI 进程，console.log 没有承接者 —— 宿主侧看不到任何一行。
// 于是密钥放行与 gate4 诊断这两类「必须留痕」的记录改走文件：
//   %DSH_HOME%\logs\local-ports-guard.log（环境变量 DSH_GUARD_LOG 可覆盖）
// 只在两类事件发生时写（每次密钥放行一次、每进程 gate4 一次），不做每请求写。
function guardLogFile () {
  if (process.env.DSH_GUARD_LOG) return process.env.DSH_GUARD_LOG
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'logs', 'local-ports-guard.log')
}

function emit (line) {
  const text = new Date().toISOString() + ' ' + line
  try { console.log(line) } catch {}
  try {
    const file = guardLogFile()
    mkdirSync(path.dirname(file), { recursive: true })
    try { if (statSync(file).size > 1024 * 1024) renameSync(file, file + '.1') } catch {}
    appendFileSync(file, text + '\n')
  } catch {}
}

let keyCache = { at: 0, file: null, value: null }
const KEY_TTL_MS = 5000

function readKey () {
  const file = process.env.DSH_LOCAL_PORTS_KEY_FILE || defaultKeyFile()
  const now = Date.now()
  // 缓存按文件路径分开：换路径必须立刻重读，否则测试与「改配置」都会拿到上一份。
  if (keyCache.file === file && now - keyCache.at < KEY_TTL_MS) return keyCache.value
  let v = null
  try { v = String(readFileSync(file, 'utf8')).trim() || null } catch { v = null }
  keyCache = { at: now, file, value: v }
  return v
}

function keyMatches (req) {
  const expected = readKey()
  if (!expected) return false
  const given = headerOf(req, KEY_HEADER)
  if (!given) return false
  return String(given).length === expected.length && String(given) === expected
}

function noteKeyBypass (req) {
  try {
    const ua = headerOf(req, 'user-agent') || '-'
    const port = (req && req.socket && req.socket.remotePort) || '-'
    emit('[guard] key bypass: ua=' + ua + ' srcPort=' + port + ' url=' + ((req && req.url) || '-'))
  } catch {}
}

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

export function isLoopbackHostname (h) {
  if (!h) return false
  const x = String(h).toLowerCase()
  if (x === 'localhost' || x === '[::1]') return true
  return LOOPBACK_HOSTNAMES.has(x)
}

export function headerOf (req, name) {
  try {
    const v = req && req.headers ? req.headers[name] : undefined
    return Array.isArray(v) ? v[0] : v
  } catch {
    return undefined
  }
}

// 第 4 道闸的归属诊断：**进程内只打一次**（不是每条请求）。
// 为什么需要：候选全空（没 inject）与候选拿到但没有 requestRejection（注入了但宿主没给）
// 在外部表现完全一样，都是 x-route-guard: local —— 但两者的补法不同。
let gate4Reported = false
function reportGate4 (tried, resolved) {
  if (gate4Reported) return
  gate4Reported = true
  try {
    emit('[guard] gate4 candidates=' + (tried.join(',') || 'none') + ' resolved=' + resolved)
  } catch {}
}

/**
 * 四道闸的纯判定（不碰 res）。
 * @returns {{ allow: boolean, mark: string, code?: number }}
 *   mark 取值：deny-host / deny-rebind / deny-origin / connection-deny / connection / local
 */
export function judgeRequest (req, opts = {}) {
  // 1) Host 存在且可解析
  const rawHost = headerOf(req, 'host')
  if (!rawHost) return { allow: false, mark: 'deny-host', code: 403 }
  let hostname = null
  let hostFull = null
  try {
    const u = new URL('http://' + rawHost)
    hostname = u.hostname
    hostFull = u.host
  } catch {}

  // 2) 回环名（挡 DNS rebinding）
  if (!isLoopbackHostname(hostname)) return { allow: false, mark: 'deny-rebind', code: 403 }

  // 3) Origin（给了就必须与 Host 同源；"null" 视为无 Origin）
  const origin = headerOf(req, 'origin')
  if (origin !== undefined && origin !== null && origin !== 'null') {
    try {
      if (new URL(origin).host.toLowerCase() !== String(hostFull).toLowerCase()) {
        return { allow: false, mark: 'deny-origin', code: 403 }
      }
    } catch {
      return { allow: false, mark: 'deny-origin', code: 403 }
    }
  }

  // 3.5) 共享密钥（带对就放行，mark=key；绝不绕过前三道）
  if (keyMatches(req)) {
    noteKeyBypass(req)
    return { allow: true, mark: 'key' }
  }

  // 4) 宿主认证（connection.requestRejection）
  //    ⚠ 候选必须惰性求值、各兜各的错：cordis 对「未 inject 的服务」调 ctx.get 会抛
  //    "cannot get property X without inject"，急切求值下这一抛会把前面拿到的服务全废掉。
  //    详见知识库 software-config/wv-20261025-001。
  try {
    const scope = opts.scope
    const ctx = opts.ctx
    const cands = []
    const tried = []   // 只记名字与结局：null / throw / ok
    const tryPush = (name, fn) => {
      try {
        const v = fn()
        if (v) { cands.push({ name, v }); tried.push(name + ':ok') } else { tried.push(name + ':null') }
      } catch { tried.push(name + ':throw') }
    }
    tryPush('getConnection', () => (typeof opts.getConnection === 'function' ? opts.getConnection() : null))
    tryPush('scope.connection', () => (scope && scope.connection))
    tryPush('scope.get(connection)', () => (scope && typeof scope.get === 'function' ? scope.get('connection') : null))
    tryPush('ctx.connection', () => (ctx && ctx.connection))
    tryPush('ctx.get(connection)', () => (ctx && typeof ctx.get === 'function' ? ctx.get('connection') : null))

    const hit = cands.find((c) => c.v && typeof c.v.requestRejection === 'function')
    const conn = hit && hit.v
    if (!conn) { reportGate4(tried, 'none'); return { allow: true, mark: 'local' } }
    reportGate4(tried, hit.name)
    const code = conn.requestRejection(req)
    if (code === undefined || code === null || code === false) return { allow: true, mark: 'connection' }
    return { allow: false, mark: 'connection-deny', code: typeof code === 'number' ? code : 403 }
  } catch {
    return { allow: true, mark: 'local' }
  }
}

/**
 * 有 res 的路由用这个。返回 true 表示已被拒绝，调用方直接 return。
 */
export function createGuard (ctx, opts = {}) {
  const warn = typeof opts.warn === 'function' ? opts.warn : console.warn
  let warned = false
  return function guard (req, res, scope) {
    const r = judgeRequest(req, { ...opts, ctx, scope })
    try { res.setHeader(GUARD_HEADER, r.mark) } catch {}
    if (r.allow) {
      if (r.mark === 'local' && !warned) {
        warned = true
        try { warn('[guard] connection.requestRejection 取不到 —— 只剩前三道闸（回环 + Origin）') } catch {}
      }
      return false
    }
    res.statusCode = r.code || 403
    res.end()
    return true
  }
}

/**
 * 单独 inject connection 并把引用存下来，返回 getter。
 * 为什么要单独 inject：顶层 inject 列 webServer 会让插件 pending（服务就绪得晚）；
 * 而只在 handler 里 ctx.get('connection') 又会在「未声明 inject」时抛错。
 */
export function attachConnection (ctx) {
  let ref = null
  if (ctx && typeof ctx.inject === 'function') {
    try { ctx.inject(['connection'], (c) => { ref = (c && (c.connection || c)) || null }) } catch {}
  }
  return () => ref
}

export function sendJson (res, obj, status = 200) {
  try {
    res.statusCode = status
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
  } catch {}
  res.end(JSON.stringify(obj, null, 1))
}
