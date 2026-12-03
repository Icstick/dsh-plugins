/**
 * dsh-goal-speed — 宿主半区。
 *
 * 只做一件事：拦截 llm/stream 统计实时 token 流速，经 /api/goal-speed 暴露给浏览器半区。
 * 从 @lyhue1991/dsh-soup 剥离（原包 MIT，见 LICENSE），去掉资源管理器与文件预览的全部能力。
 */
import { createSpeedTracker } from './host/speed.js'

export const name = 'ui-goal-speed'
export const inject = ['webServer', 'sessions', 'timer']

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      if (!text) { resolve({}); return }
      try { resolve(JSON.parse(text)) } catch { resolve({}) }
    })
    req.on('error', reject)
  })
}

function writeJson(res, code, data) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}

export function apply(ctx) {
  const speed = createSpeedTracker()
  ctx.on('llm/stream', (options, next) => speed.wrap(options, next))
  ctx.effect(ctx.timer.interval(() => speed.reap(), 1000), 'goal-speed: stream reap')

  function gate(req, res) {
    const method = String(req.method || 'POST').toUpperCase()
    if (method !== 'POST') {
      res.setHeader('Allow', 'POST')
      writeJson(res, 405, { ok: false, error: 'POST only' })
      return true
    }
    const headers = req.headers || {}
    const origin = headers.origin
    if (typeof origin === 'string' && origin !== '') {
      let originHost = ''
      try { originHost = new URL(origin).host } catch { originHost = '' }
      if (!originHost || originHost !== String(headers.host || '')) {
        writeJson(res, 403, { ok: false, error: 'cross-origin rejected' })
        return true
      }
    }
    if (headers['x-goal-speed'] !== '1') {
      writeJson(res, 403, { ok: false, error: 'missing header' })
      return true
    }
    return false
  }

  async function handler(req, res) {
    try {
      if (gate(req, res)) return
      const body = await readBody(req)
      const action = body && body.action
      if (action === 'speed-status') {
        const args = (body && body.args) || {}
        const sid = args.sessionId ? String(args.sessionId) : ''
        writeJson(res, 200, Object.assign({ ok: true }, speed.status(sid)))
        return
      }
      writeJson(res, 404, { ok: false, error: 'unknown action' })
    } catch (err) {
      writeJson(res, 500, { ok: false, error: String((err && err.message) || err) })
    }
  }

  ctx.effect(
    () => ctx.webServer.register({ kind: 'exact', path: '/api/goal-speed', handler }),
    'goal-speed: http route',
  )
}
