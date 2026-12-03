// dsh-resume-agent —— B2：手动把一条死掉的 agent 会话接回来（探测版）
// 前提全部确认（见 SELFDEV-LOG 58）：服务名 agentLoop、签名 resume(ownerCtx, options)、样本 cbedacf0 在盘上。
// 这一版只探测，不真的 resume —— 先拿到运行时确认，再写真调用。

export const name = 'dsh-resume-agent'
export const inject = []

// 持有 resume 返回的 handle —— 2026-10-05 10:09 修。
// 为什么必须持有：handle 有 dispose（说明有生命周期）。第一次实测时我在 handler 里
// 拿到它就返回了，没人拿着 ⇒ 再探 agents.get 仍是 null。**有生命周期的东西要有人拿着。**
const HELD = new Map()

const CANDIDATES = ['agentLoop', 'sessionPersistence', 'agents', 'sessions']

export function apply(ctx) {
  ctx.inject(['tools'], (tctx) => {
    tctx.tools.register({
      name: 'resume_agent',
      description: 'B2 探测（只读）：报告 agentLoop / sessionPersistence 是否可达，以及一条会话能否被接回。不真的 resume。',
      parameters: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: '要探测的会话 id 前缀（可省略）' },
        },
      },
      async execute(args) {
        const out = ['## dsh-resume-agent 探测（只读）', '']
        for (const key of CANDIDATES) {
          let v = null
          try { v = tctx.get(key) } catch (e) { out.push('- ' + key + ' → get 抛错: ' + String(e.message).slice(0, 70)); continue }
          if (v === null || v === undefined) { out.push('- ' + key + ' → 不可达'); continue }
          let own = []
          try { own = Object.getOwnPropertyNames(Object.getPrototypeOf(v)) } catch (e) { own = [] }
          own = own.filter((k) => k !== 'constructor').slice(0, 16)
          out.push('- ' + key + ' → ' + typeof v + ' ｜ 方法: ' + own.join(', '))
        }
        if (args && args.sessionId) {
          out.push('')
          out.push('### 会话 ' + args.sessionId)
          try {
            const fs = await import('node:fs')
            const path = await import('node:path')
            const root = path.join(process.env.USERPROFILE, '.dsh', 'sessions')
            const hits = []
            const walk = (d, depth) => {
              if (depth > 3) return
              let ents = []
              try { ents = fs.readdirSync(d, { withFileTypes: true }) } catch (e) { return }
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
        out.push('')
        out.push('（本工具不改任何状态；拿到运行时确认后再做真的 resume）')
        return out.join(String.fromCharCode(10))
      },
    })
  })

  // ── 活体探针（2026-10-05 03:16 补，09:58 修正 API）────────────────
  // ⚠️ 两件事都是踩出来的：
  //   ① 这一版最初**根本没有路由**，而我两次重启都去探它，把 404 当成「没装载」的证据。
  //      —— 404 的信息量是零：没有路由和没装载长得一模一样。
  //   ② **API 也不对**：我写的是 `wctx.webServer.get(path, handler)`，
  //      正确用法是 `ws.register({ kind:'exact', path, handler })`（照 dsh-diag-port/index.mjs:124-142）。
  //      ⇒ 这是与对照组的**第四处差异**，也是 404 的真正原因所在。
  ctx.inject(['webServer'], (scope) => {
    try {
      const ws = (scope && scope.webServer) || scope
      if (!ws || typeof ws.register !== 'function') {
        console.warn('[dsh-resume-agent] webServer 作用域没有 register：' + (scope ? Object.keys(scope).slice(0, 12).join(',') : 'null'))
        return
      }
      ws.register({
        kind: 'exact',
        path: '/dsh-resume-agent/status',
        handler: async (req, res) => {
          res.statusCode = 200
          res.setHeader('content-type', 'application/json; charset=utf-8')
          res.setHeader('x-route-guard', 'local')
          res.end(JSON.stringify({ plugin: name, ok: true, at: new Date().toISOString() }))
        },
      })
      // 探测：把「服务可达性」直接暴露出来 —— 这样不必依赖工具调用（我调不到工具表里的东西）
      ws.register({
        kind: 'exact',
        path: '/dsh-resume-agent/probe',
        handler: async (req, res) => {
          const out = { plugin: name, at: new Date().toISOString(), services: {} }
          for (const key of ['agentLoop', 'sessionPersistence', 'agents', 'sessions']) {
            try {
              const v = ctx.get(key)
              if (v === null || v === undefined) { out.services[key] = '不可达'; continue }
              let own = []
              try { own = Object.getOwnPropertyNames(Object.getPrototypeOf(v)) } catch (e) { own = [] }
              out.services[key] = { type: typeof v, methods: own.filter((k) => k !== 'constructor').slice(0, 24) }
            } catch (e) { out.services[key] = 'get 抛错: ' + String((e && e.message) || e).slice(0, 80) }
          }
          res.statusCode = 200
          res.setHeader('content-type', 'application/json; charset=utf-8')
          res.setHeader('x-route-guard', 'local')
          res.end(JSON.stringify(out, null, 1))
        },
      })
      // ── 真的 resume（2026-10-05 10:05，方法表已实测）──────────────────────
      // 方法表来自本插件的 /probe（已实测）：
      //   agentLoop: prepare create createStoredSession resume resumeWith …
      //   agents:    get list resume create withInitiator …
      //   sessionPersistence: locate list readStoredLog readZstdPrefix acquireLease …
      // 用法：GET /dsh-resume-agent/resume?session=<id>&dry=1
      //   dry=1（默认）只查可达性，不改状态；不带 dry 才真的调 resume。
      ws.register({
        kind: 'exact',
        path: '/dsh-resume-agent/resume',
        handler: async (req, res) => {
          const url = new URL('http://x' + req.url)
          const id = url.searchParams.get('session') || ''
          const dry = url.searchParams.get('dry') !== '0'
          const out = { plugin: name, at: new Date().toISOString(), session: id, dry }
          res.setHeader('content-type', 'application/json; charset=utf-8')
          res.setHeader('x-route-guard', 'local')
          if (!id) { out.error = '缺 session 参数'; res.statusCode = 400; res.end(JSON.stringify(out, null, 1)); return }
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
            out.note = 'dry=1（默认）：只查可达性。要真调 resume 用 dry=0。'
            res.statusCode = 200
            res.end(JSON.stringify(out, null, 1))
            return
          }
          // ── 2026-10-24 安全闸（PLAN.md 0.2）────────────────────────────
          // 三条路由（/status /probe /resume）都没有任何认证：只无条件写 x-route-guard: 'local'，
          // 不查 Host / Origin / connection.requestRejection。而这里原本会真的调 loop.resume（拉起一条 agent）。
          // 在补上栅栏之前，写路径一律拒绝；只读探测（dry=1）不受影响。
          // 回滚：用 index.mjs.bak-20261024-security 覆盖本文件。
          res.statusCode = 403
          out.error = 'disabled: 真 resume 已在 2026-10-24 停用 — 本插件路由无认证。要恢复，先给三条路由加 Host/Origin/requestRejection 栅栏（照 dsh-diag-port index.mjs:75-113）。'
          res.end(JSON.stringify(out, null, 1))
          return
        },
      })
      console.log('[dsh-resume-agent] 已注册 3 条只读路由：/status /probe /resume')
    } catch (e) {
      console.warn('[dsh-resume-agent] 路由注册失败（不影响宿主）：' + ((e && e.message) || e))
    }
  })
}

// ⚠️ 必须有 default 导出（模块对象）—— 2026-10-05 03:15 从对照组 diff 出来的根因。
//    对照组 dsh-diag-port 的 default 是 { name, inject, apply }，而我没有 ⇒ 装载失败、路由 404。
//    这条其实**记过**：dev-lessons「ctx.plugin 必须收「模块形状」插件对象（{name, inject, Config, apply}）——
//    宿主 loader 吃模块所以生…」。**读了、记了，写的时候没用上**（今天第三次同类）。
export default { name, inject, apply }