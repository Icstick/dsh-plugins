// dsh-local-ports 的栅栏与路由自检（不需要 DSH 宿主：用假 ctx / 假 res 驱动真实 handler）
import test from 'node:test'
import assert from 'node:assert/strict'
import diagModule from '../src/diag.mjs'
import resumeModule from '../src/resume.mjs'

function makeCtx (services = {}) {
  const routes = new Map()
  const tools = []
  const ctx = {
    get: (k) => services[k] ?? null,
    inject (names, cb) {
      const scope = {}
      if (names.includes('webServer')) scope.webServer = { register: (r) => routes.set(r.path, r.handler) }
      if (names.includes('tools')) scope.tools = { register: (t) => tools.push(t) }
      // 2026-10-25：支持 connection —— 新代码在 apply 里单独 ctx.inject(['connection']) 捕获它
      if (names.includes('connection')) scope.connection = services.connection ?? null
      cb(scope)
    },
    tools: { register: (t) => tools.push(t) },
  }
  return { ctx, routes, tools }
}

function makeRes () {
  return {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader (k, v) { this.headers[k.toLowerCase()] = v },
    end (chunk) { if (chunk !== undefined) this.body += String(chunk) },
  }
}

function makeReq ({ host = '127.0.0.1:63868', origin, url = '/', noHost = false } = {}) {
  const headers = {}
  if (!noHost && host !== undefined) headers.host = host
  if (origin !== undefined) headers.origin = origin
  return { headers, url }
}

async function call (handler, req) {
  const res = makeRes()
  await handler(req, res)
  return res
}

test('diag：无 Host → 403 deny-host（且栅栏留下痕迹）', async () => {
  const { ctx, routes } = makeCtx()
  diagModule.apply(ctx, {})
  const res = await call(routes.get('/dsh-diag/ping'), makeReq({ noHost: true }))
  assert.equal(res.statusCode, 403)
  assert.equal(res.headers['x-route-guard'], 'deny-host')
})

test('diag：Host 非回环 → 403 deny-rebind', async () => {
  const { ctx, routes } = makeCtx()
  diagModule.apply(ctx, {})
  const res = await call(routes.get('/dsh-diag/ping'), makeReq({ host: 'evil.example:80' }))
  assert.equal(res.statusCode, 403)
  assert.equal(res.headers['x-route-guard'], 'deny-rebind')
})

test('diag：Origin 跨源 → 403 deny-origin', async () => {
  const { ctx, routes } = makeCtx()
  diagModule.apply(ctx, {})
  const res = await call(routes.get('/dsh-diag/ping'), makeReq({ host: '127.0.0.1:63868', origin: 'http://evil.example' }))
  assert.equal(res.statusCode, 403)
  assert.equal(res.headers['x-route-guard'], 'deny-origin')
})

test('diag：回环 + 同源 + 无 connection 服务 → 放行，且标记 local', async () => {
  const { ctx, routes } = makeCtx()
  diagModule.apply(ctx, {})
  const res = await call(routes.get('/dsh-diag/ping'), makeReq({ host: '127.0.0.1:63868', origin: 'http://127.0.0.1:63868' }))
  assert.equal(res.statusCode, 200)
  assert.equal(res.headers['x-route-guard'], 'local')
  assert.equal(JSON.parse(res.body).ok, true)
})

test('diag：宿主 requestRejection 返 401 → 401 connection-deny', async () => {
  const services = { connection: { requestRejection: () => 401 } }
  const { ctx, routes } = makeCtx(services)
  diagModule.apply(ctx, {})
  const res = await call(routes.get('/dsh-diag/ping'), makeReq({}))
  assert.equal(res.statusCode, 401)
  assert.equal(res.headers['x-route-guard'], 'connection-deny')
})

test('diag：宿主放行（requestRejection 返 null）→ 200 connection', async () => {
  const services = { connection: { requestRejection: () => null } }
  const { ctx, routes } = makeCtx(services)
  diagModule.apply(ctx, {})
  const res = await call(routes.get('/dsh-diag/ping'), makeReq({}))
  assert.equal(res.statusCode, 200)
  assert.equal(res.headers['x-route-guard'], 'connection')
})

test('resume：dry=1 只读探测 200；dry=0 默认 403', async () => {
  const services = { agents: { get: () => null }, agentLoop: { resume: async () => null } }
  const { ctx, routes } = makeCtx(services)
  resumeModule.apply(ctx, {})
  const dry = await call(routes.get('/dsh-resume-agent/resume'), makeReq({ url: '/dsh-resume-agent/resume?session=abc&dry=1' }))
  assert.equal(dry.statusCode, 200)
  assert.equal(JSON.parse(dry.body).dry, true)

  const real = await call(routes.get('/dsh-resume-agent/resume'), makeReq({ url: '/dsh-resume-agent/resume?session=abc&dry=0' }))
  assert.equal(real.statusCode, 403)
  assert.match(JSON.parse(real.body).error, /allowRealResume/)
})

test('resume：缺 session → 400；栅栏先于业务（非回环 Host 直接 403）', async () => {
  const { ctx, routes } = makeCtx({})
  resumeModule.apply(ctx, {})
  const noParam = await call(routes.get('/dsh-resume-agent/resume'), makeReq({ url: '/dsh-resume-agent/resume' }))
  assert.equal(noParam.statusCode, 400)

  const rebind = await call(routes.get('/dsh-resume-agent/probe'), makeReq({ host: '192.168.1.9:63868' }))
  assert.equal(rebind.statusCode, 403)
  assert.equal(rebind.headers['x-route-guard'], 'deny-rebind')
})

test('resume：工具 resume_agent 已注册且只读（不改状态）', async () => {
  const { ctx, tools } = makeCtx({})
  resumeModule.apply(ctx, {})
  const tool = tools.find((t) => t.name === 'resume_agent')
  assert.ok(tool, 'resume_agent 工具应已注册')
  assert.equal(tool.parameters.type, 'object')
})

test('两条 entry 的 package 形状：name / inject / apply / default', async () => {
  // 用命名空间导入核对"模块形状"：DSH 的 loader 吃的是模块对象，缺 default 就装载失败、路由 404
  // （原 dsh-resume-agent 2026-10-05 踩过，见其 index.mjs 末尾注释）。
  for (const path of ['../src/diag.mjs', '../src/resume.mjs']) {
    const ns = await import(path)
    assert.equal(typeof ns.name, 'string')
    assert.deepEqual([...ns.inject], [])
    assert.equal(typeof ns.apply, 'function')
    assert.equal(typeof ns.default.apply, 'function')
    assert.equal(ns.default.name, ns.name)
  }
})

test('diag：ctx.get 拿不到、但独立 inject 到位 → 第 4 道闸仍然启用（真实宿主形态）', async () => {
  // 真实 DSH 里 handler 执行时 ctx.get('connection') 返回 null（服务不在那个 scope 上），
  // 只有 apply 期间的 inject(['connection']) 回调拿得到。2026-10-25 之前这里一直是降级态
  // （x-route-guard: local），这条测试钉住修复。
  const conn = { requestRejection: () => 401 }
  const routes = new Map()
  const ctx = {
    get: () => null,
    inject (names, cb) {
      const scope = {}
      if (names.includes('webServer')) scope.webServer = { register: (r) => routes.set(r.path, r.handler) }
      if (names.includes('connection')) scope.connection = conn
      cb(scope)
    },
  }
  diagModule.apply(ctx, {})
  const res = await call(routes.get('/dsh-diag/status'), makeReq({ origin: 'http://127.0.0.1:63868' }))
  assert.equal(res.statusCode, 401)
  assert.equal(res.headers['x-route-guard'], 'connection-deny')
})
