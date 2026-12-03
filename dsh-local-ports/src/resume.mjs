// dsh-local-ports/resume —— 会话可达性探测（原 dsh-resume-agent，entry id 沿用 dsh-resume-agent）
//
// 与原来相比的三处改动，都是 PLAN.md 0.2 的落地：
//   1. 三条路由统一过 guard.mjs 的四道闸（原来只无脑写 x-route-guard: 'local'，没有任何认证）。
//   2. 真 resume 写路径默认硬拒（403）。原来的 2026-10-24 补丁就是这么干的，这里把它做成
//      显式开关 allowRealResume（默认 false），而不是一句写死的错误 —— 将来放行时有据可依。
//   3. 工具 resume_agent 原样保留（只读探测）。
//
// 教训别丢：
//   · 必须有 default 导出（模块形状 { name, inject, apply }），否则装载失败、路由 404。
//   · handle 有 dispose 就有生命周期 —— 拿到要有人持有（HELD），否则再探 agents.get 仍是 null。

import { createGuard, sendJson } from './guard.mjs'

export const name = 'dsh-local-ports/resume'
export const inject = []

const HELD = new Map()
const CANDIDATES = ['agentLoop', 'sessionPersistence', 'agents', 'sessions']

export function apply (ctx, config = {}) {
  const allowRealResume = config.allowRealResume === true
  // 2026-10-25 · 第 4 道闸修好：connection 单独捕获，与路由注册解耦。
  // 背景：顶层 inject 里列 connection 会让插件 pending（见文件头 ①）；只 inject ['webServer']
  // 又会在 handler 里取不到它 —— 于是第 4 道闸长期是降级态（x-route-guard: local）。
  // 两者解耦后：路由照旧只等 webServer，connection 何时到位就何时记下来给 guard 用。
  let connRef = null
  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection'], (c) => {
      connRef = (c && (c.connection || c)) || null
      try { console.log('[dsh-local-ports/resume] connection 服务到位，第 4 道闸启用') } catch {}
    })
  }
  const guard = createGuard(ctx, { getConnection: () => connRef })

  ctx.inject(['tools'], (tctx) => {
    tctx.tools.register({
      name: 'resume_agent',
      description: '本机探测（只读）：报告 agentLoop / sessionPersistence 是否可达，以及一条会话能否被接回。不真的 resume。',
      parameters: {
        type: 'object',
        properties: { sessionId: { type: 'string', description: '要探测的会话 id 前缀（可省略）' } },
      },
      async execute (args) {
        const out = ['## dsh-local-ports/resume 探测（只读）', '']
        for (const key of CANDIDATES) {
          let v = null
          try { v = tctx.get(key) } catch (e) { out.push('- ' + key + ' → get 抛错: ' + String(e.message).slice(0, 70)); continue }
          if (v === null || v === undefined) { out.push('- ' + key + ' → 不可达'); continue }
          let own = []
          try { own = Object.getOwnPropertyNames(Object.getPrototypeOf(v)) } catch { own = [] }
          own = own.filter((k) => k !== 'constructor').slice(0, 16)
          out.push('- ' + key + ' → ' + typeof v + ' ｜ 方法: ' + own.join(', '))
        }
        if (args && args.sessionId) {
          out.push('', '### 会话 ' + args.sessionId)
          try {
            const fs = await import('node:fs')
            const path = await import('node:path')
            const root = path.join(process.env.USERPROFILE, '.dsh', 'sessions')
            const hits = []
            const walk = (d, depth) => {
              if (depth > 3) return
              let ents = []
              try { ents = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
              for (const e of ents) {
                const p = path.join(d, e.name)
                if (e.isDirectory()) {
                  if (e.name.startsWith(args.sessionId)) hits.push(p)
                  else walk(p, depth + 1)
                }
              }
            }
            walk(root, 0)
            if (!hits.length) out.push('- 没找到匹配的会话目录')
            for (const h of hits) {
              const f = fs.readdirSync(h).filter((x) => x.endsWith('.zstd'))[0]
              const st = f ? fs.statSync(path.join(h, f)) : null
              out.push('- ' + path.basename(h))
              out.push('  - 日志 ' + (st ? Math.round(st.size / 1024) + ' KB，改于 ' + st.mtime.toISOString() : '无'))
            }
          } catch (e) { out.push('- 探测出错: ' + String(e.message).slice(0, 80)) }
        }
        out.push('', '（本工具不改任何状态）')
        return out.join(String.fromCharCode(10))
      },
    })
  })

  ctx.inject(['webServer'], (scope) => {
    try {
      const ws = (scope && scope.webServer) || scope
      if (!ws || typeof ws.register !== 'function') {
        console.warn('[dsh-local-ports/resume] webServer 作用域没有 register：' + (scope ? Object.keys(scope).slice(0, 12).join(',') : 'null'))
        return
      }

      const mk = (routePath, handler) => ws.register({
        kind: 'exact',
        path: routePath,
        handler: async (req, res) => {
          if (guard(req, res, scope)) return
          try {
            sendJson(res, await handler(req))
          } catch (err) {
            const code = err && typeof err.status === 'number' ? err.status : 500
            sendJson(res, { ok: false, error: String((err && err.message) || err) }, code)
          }
        },
      })

      mk('/dsh-resume-agent/status', async () => ({ plugin: name, ok: true, at: new Date().toISOString() }))

      mk('/dsh-resume-agent/probe', async () => {
        const out = { plugin: name, at: new Date().toISOString(), services: {} }
        for (const key of CANDIDATES) {
          try {
            const v = ctx.get(key)
            if (v === null || v === undefined) { out.services[key] = '不可达'; continue }
            let own = []
            try { own = Object.getOwnPropertyNames(Object.getPrototypeOf(v)) } catch { own = [] }
            out.services[key] = { type: typeof v, methods: own.filter((k) => k !== 'constructor').slice(0, 24) }
          } catch (e) {
            out.services[key] = 'get 抛错: ' + String((e && e.message) || e).slice(0, 80)
          }
        }
        return out
      })

      mk('/dsh-resume-agent/resume', async (req) => {
        const url = new URL('http://x' + req.url)
        const id = url.searchParams.get('session') || ''
        const dry = url.searchParams.get('dry') !== '0'
        const out = { plugin: name, at: new Date().toISOString(), session: id, dry }
        if (!id) { out.error = '缺 session 参数'; throw Object.assign(new Error(out.error), { status: 400 }) }
        const agents = ctx.get('agents')
        const loop = ctx.get('agentLoop')
        out.checks = {}
        try {
          if (agents && typeof agents.get === 'function') {
            const a = agents.get(id)
            out.checks.agentsGet = a ? 'found: ' + typeof a : 'null（当前没有活的 agent）'
          } else out.checks.agentsGet = 'agents.get 不可用'
        } catch (e) { out.checks.agentsGet = '抛错: ' + String(e && e.message).slice(0, 90) }
        try {
          if (loop && typeof loop.resume === 'function') out.checks.loopResume = 'function ✓'
          else out.checks.loopResume = 'agentLoop.resume 不可用'
        } catch (e) { out.checks.loopResume = '抛错: ' + String(e && e.message).slice(0, 90) }
        out.checks.held = HELD.has(id) ? '已在持有中 ✓' : '未持有'

        if (dry) {
          out.note = 'dry=1（默认）：只查可达性。要真调 resume 需 allowRealResume=true 且 dry=0。'
          return out
        }
        if (!allowRealResume) {
          out.error = 'disabled: 真 resume 写路径默认关闭（config.allowRealResume != true）。' +
            '本插件路由历史上无认证；恢复前先确认栅栏已经在每次请求上生效。'
          out.status = 403
          const err = new Error(out.error)
          err.status = 403
          throw err
        }
        const a = agents && typeof agents.resume === 'function' ? await agents.resume(id) : null
        if (a && typeof a.dispose === 'function') HELD.set(id, a)
        out.resumed = !!a
        out.held = HELD.has(id)
        return out
      })

      console.log('[dsh-local-ports/resume] 已注册 3 条路由：/status /probe /resume（写路径 ' + (allowRealResume ? '开启' : '默认拒绝') + '）')
    } catch (e) {
      console.warn('[dsh-local-ports/resume] 路由注册失败（不影响宿主）：' + ((e && e.message) || e))
    }
  })
}

export default { name, inject, apply }
