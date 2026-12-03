// dsh-local-ports/diag —— 只读诊断口（原 dsh-diag-port，entry id 沿用 dsh-diag-port）
//
// 移植说明：业务逻辑照搬原实现，唯一改动是把自包含的 guard 换成 ../src/guard.mjs。
// 三条硬教训（原样保留，都是装了三四轮才装上的）：
//   ① 路由注册只等 webServer：顶层 inject 里带 webServer 时服务就绪得晚，插件一直 pending、路由 404 且静默。
//      正解：inject = []，apply 里 ctx.inject(['webServer'], cb)。
//      ⚠ 2026-10-25 更正：「顶层 inject 列 connection 会 pending」是**错的**——
//      host 侧 open-in-app/src/index.ts:47 就写着 export const inject = ['webServer','connection','subprocess']，
//      跑得好好的。当初那条结论把两件事混在了一起（真正让它 pending 的是 webServer 那一项）。
//   ④ 第 4 道闸取 connection 必须**惰性**求值：cordis 在未 inject 的服务上调 ctx.get 会抛
//      "cannot get property X without inject"。数组急求值下，这条一抛就把前面已拿到的服务全废了。
//   ② package.json 缺 exports / dsh.bundle.patch → DSH 不当它是 bundle，还是 404。
//   ③ 栅栏放行时也要写 x-route-guard，否则从响应头看不出栅栏走没走到。

import { spawnSync } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import { createGuard, sendJson } from './guard.mjs'

const CACHE_MS = 30000
let cache = { at: 0, body: null }

function findDoctor () {
  const cands = [
    path.join(process.env.DSH_WORKSPACE || 'D:\\DSH_workspace', '.tooling', 'scripts', 'dsh-doctor.mjs'),
    path.join(process.cwd(), '.tooling', 'scripts', 'dsh-doctor.mjs'),
  ]
  for (const p of cands) {
    try { if (fs.existsSync(p)) return p } catch {}
  }
  return null
}

function runDoctor (full) {
  const now = Date.now()
  if (cache.body && now - cache.at < CACHE_MS) return { ...cache.body, cached: true }
  const script = findDoctor()
  if (!script) return { ok: false, error: '找不到 dsh-doctor.mjs' }
  const args = [script, '--json']
  if (full) args.push('--full')
  // 宿主进程里未必有 LOCALAPPDATA（实测 doctor 会报 "读 app.asar 失败: ENOENT"），显式补回去。
  const env = { ...process.env }
  if (!env.LOCALAPPDATA && process.env.USERPROFILE) {
    env.LOCALAPPDATA = path.join(process.env.USERPROFILE, 'AppData', 'Local')
  }
  if (!env.DSH_WORKSPACE) env.DSH_WORKSPACE = 'D:\\DSH_workspace'
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 180000, env })
  let parsed = null
  try { parsed = JSON.parse(r.stdout || '') } catch {}
  const body = {
    ok: true, exit: r.status, ranFull: !!full, at: new Date().toISOString(), report: parsed,
    raw: parsed ? undefined : String(r.stdout || r.stderr || '').slice(0, 2000),
  }
  cache = { at: now, body }
  return body
}

// 单飞：/status 与 /full 都会 spawn 一次 dsh-doctor（超时 180s）。
// 同一时刻只允许一个在跑；第二个直接 409，body 里带在跑的 pid + startedAt，便于一眼看出卡在哪。
export function createSingleFlight () {
  let running = null
  return {
    async run (what, fn) {
      if (running) return { __status: 409, body: { ok: false, error: 'already running', running } }
      running = { what, pid: process.pid, startedAt: new Date().toISOString() }
      try { return await fn() } finally { running = null }
    },
    get current () { return running },
  }
}

export const name = 'dsh-local-ports/diag'
export const inject = []

export function apply (ctx, config = {}) {
  const basePath = config.path || '/dsh-diag'
  // 2026-10-25 · 第 4 道闸修好：connection 单独捕获，与路由注册解耦。
  // 背景：顶层 inject 里列 connection 会让插件 pending（见文件头 ①）；只 inject ['webServer']
  // 又会在 handler 里取不到它 —— 于是第 4 道闸长期是降级态（x-route-guard: local）。
  // 两者解耦后：路由照旧只等 webServer，connection 何时到位就何时记下来给 guard 用。
  let connRef = null
  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection'], (c) => {
      connRef = (c && (c.connection || c)) || null
      try { console.log('[dsh-local-ports/diag] connection 服务到位，第 4 道闸启用') } catch {}
    })
  }
  const guard = createGuard(ctx, { getConnection: () => connRef })

  if (typeof ctx.inject !== 'function') {
    try { console.warn('[dsh-local-ports/diag] 无 ctx.inject，路由跳过') } catch {}
    return
  }

  ctx.inject(['webServer'], (scope) => {
    try {
      const ws = (scope && scope.webServer) || scope
      if (!ws || typeof ws.register !== 'function') {
        try { console.warn('[dsh-local-ports/diag] webServer 作用域没有 register：' + (scope ? Object.keys(scope).slice(0, 12).join(',') : 'null')) } catch {}
        return
      }
      const mk = (routePath, handler) => ws.register({
        kind: 'exact',
        path: routePath,
        handler: async (req, res) => {
          if (guard(req, res, scope)) return
          try {
            const out = await handler(req)
            if (out && out.__status) sendJson(res, out.body, out.__status)
            else sendJson(res, out)
          } catch (err) {
            sendJson(res, { ok: false, error: String((err && err.message) || err) }, 500)
          }
        },
      })
      const gate = createSingleFlight()
      mk(basePath + '/status', () => gate.run('doctor', () => runDoctor(false)))
      mk(basePath + '/full', () => gate.run('doctor-full', () => runDoctor(true)))
      mk(basePath + '/ping', async () => ({ ok: true, at: new Date().toISOString() }))
      try { console.log('[dsh-local-ports/diag] 已注册 3 条只读路由 @ ' + basePath) } catch {}
    } catch (e) {
      try { console.warn('[dsh-local-ports/diag] 路由注册失败（不影响宿主）：' + ((e && e.message) || e)) } catch {}
    }
  })
}

export default { name, inject, apply }
