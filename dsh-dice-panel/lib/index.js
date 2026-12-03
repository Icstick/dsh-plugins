/**
 * dsh-dice-panel —— 宿主半侧。
 *
 * 只干一件事：面板在浏览器里掷完一颗骰子，把**完整结果**（明骰、暗骰都含出目）
 * POST 到 /dsh-dice-panel/roll，宿主把它追加进 rpg/dice.log。
 *
 * 为什么是 webServer 自建 HTTP 路由（而不是 connection / 自定义 service）：
 *   - 面板是浏览器侧代码，唯一两端都通、又不新增服务的东西就是宿主自己的 HTTP 路由；
 *     本工作区已有同形先例：dsh-chibi-decor 的 /dsh-chibi/diag（页面 → 宿主 → appendFileSync）。
 *   - connection 是浏览器侧包、注册在 web 子作用域，bundle 作用域拿不到，也不该写进 inject；
 *     自定义 service 更跨不过浏览器/宿主这条线。
 *   - 这条路由不新增依赖、不新增常驻对象，宿主侧不到 200 行。
 *
 * 落盘格式（与 dice.log 里既有的两种写法对齐：<ISO 时间><两空格><tag><正文>）：
 *   明骰  2026-10-01T22:05:00.123+08:00  [骰盘·玩家掷] 侦查 1D100 = 14　目标 55 → 困难成功
 *   暗骰  2026-10-01T22:05:00.123+08:00  [骰盘·KP暗骰] 聆听 1D100 = 4　目标 50 → 暴击　｜ blind
 *   时间：本地 ISO 带 +08:00 偏移（跟 log 里 [骰盘·玩家掷] 那批同族）；
 *   换行：LF（跟 roll.mjs 的宿主写入口径一致）；
 *   暗骰标记：tag 换 [骰盘·KP暗骰] + 行尾 　｜ blind，两种检索都能命中。
 *
 * ⚠ 生效方式：宿主半侧代码只在 DSH 启动时 import 一次 —— 改这个文件必须重启 DSH web。
 *   （client.js 不一样，那个走热更新。）
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

export const name = 'dsh-dice-panel'

/** 面板 → 宿主的投递口。 */
export const ROLL_PATH = '/dsh-dice-panel/roll'

/** 默认落盘位置；profile patch 里给 config.logPath 就用那个。 */
export const DEFAULT_LOG = 'D:/DSH_workspace/rpg/dice.log'

/** 一条掷骰结果能有多大 —— 超过就不是掷骰结果。 */
const MAX_BODY = 16 * 1024

/** 成功等级的封闭集合：宿主不认识的字，一律不写进 log。 */
const GRADES = ['暴击', '极难成功', '困难成功', '普通成功', '失败', '大失败']

/** 本地 ISO 8601 带偏移：2026-10-01T22:05:00.123+08:00 */
export function localIso(d) {
  const p = (n, w) => String(n).padStart(w || 2, '0')
  const off = -d.getTimezoneOffset()
  const abs = Math.abs(off)
  return p(d.getFullYear(), 4) + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
    'T' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) +
    '.' + p(d.getMilliseconds(), 3) +
    (off < 0 ? '-' : '+') + p(Math.floor(abs / 60)) + ':' + p(abs % 60)
}

/**
 * 清掉会破坏行结构的东西：换行、控制符、方括号、竖线（竖线是 blind 标记的分隔符）。
 * 面板送来的检定名是自由文本，不能让它把一行 log 拆成两行。
 */
export function clean(v, max) {
  return String(v === null || v === undefined ? '' : v)
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .replace(/[［］【】{|}｜]/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

const intIn = (v, lo, hi) => {
  const n = typeof v === 'number' ? v : NaN
  return Number.isInteger(n) && n >= lo && n <= hi ? n : null
}

/** 校验面板送来的那一条：字段不全/越界一律不收。 */
export function parseRoll(text) {
  let body
  try { body = JSON.parse(text) } catch { return null }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
  const target = intIn(body.target, 1, 100)
  const v = intIn(body.v !== undefined ? body.v : body.value, 1, 100)
  if (target === null || v === null) return null
  if (GRADES.indexOf(body.level) < 0) return null
  const dice = (typeof body.dice === 'string' && /^[0-9]{1,2}D[0-9]{1,3}$/i.test(body.dice.trim()))
    ? body.dice.trim().toUpperCase() : '1D100'
  return {
    label: clean(body.label, 24),
    target: target,
    v: v,
    grade: body.level,
    blind: body.blind === true || body.mode === 'blind',
    tag: (body.tag === '奖励骰' || body.tag === '惩罚骰') ? body.tag : '',
    dice: dice,
    note: clean(body.note, 40),
  }
}

/** 正文：跟面板上显示的那一行逐字一致（明骰面板显示什么，log 就是什么）。 */
export function lineOf(roll) {
  return (roll.label ? roll.label + ' ' : '') + roll.dice + ' = ' + roll.v +
    (roll.tag ? '（' + roll.tag + '）' : '') +
    '　目标 ' + roll.target + ' → ' + roll.grade +
    (roll.note ? '（' + roll.note + '）' : '')
}

/** 整行：时间 + tag + 正文（＋暗骰标记）。 */
export function formatLine(roll, at) {
  return localIso(at || new Date()) +
    '  ' + (roll.blind ? '[骰盘·KP暗骰]' : '[骰盘·玩家掷]') + ' ' + lineOf(roll) +
    (roll.blind ? '　｜ blind' : '')
}

/** 回环判断：只有本机的连接能写这个口。 */
export function isLoopback(addr) {
  const a = String(addr || '')
  return a === '::1' || a === '::ffff:127.0.0.1' || /^127\./.test(a)
}

/** Host / Origin 里取主机名（去端口、去 IPv6 方括号）。 */
export function hostNameOf(value) {
  const h = String(value || '').trim().toLowerCase()
  if (h.charAt(0) === '[') {
    const i = h.indexOf(']')
    return i < 0 ? h : h.slice(1, i)
  }
  const c = h.lastIndexOf(':')
  return c < 0 ? h : h.slice(0, c)
}

const isLocalName = (host) => host === 'localhost' || isLoopback(host)

/**
 * 信任栅栏（照 wv-20260918-007 的本地兜底两条）：
 *   1. 对端必须回环 —— TCP 层事实，远端伪造不了；
 *   2. Host 必须回环或 localhost —— 挡 DNS rebinding（那样对端也会是回环）；
 *   3. Origin 给了就必须回环 —— 挡别站的页面借浏览器发 CSRF（curl/自测没有 Origin，放行）。
 * 这里**不**要求浏览器认证：connection 在 bundle 作用域拿不到，而且这是 fire-and-forget 的
 * 一次本地写入，401 只会让它静默失败。回环 + Host + Origin 三道已经足够。
 */
export function fence(req) {
  const sock = req && req.socket
  const peer = sock && (sock.remoteAddress || (typeof sock.address === 'function' && sock.address() && sock.address().address))
  if (!isLoopback(peer)) return { status: 403, code: 'peer', message: '只接受本机（回环）连接' }
  const headers = (req && req.headers) || {}
  if (!isLocalName(hostNameOf(headers.host))) return { status: 403, code: 'host', message: 'Host 不是本机' }
  if (headers.origin) {
    let ohost = ''
    try { ohost = new URL(String(headers.origin)).hostname } catch { return { status: 403, code: 'origin', message: 'Origin 无法解析' } }
    if (!isLocalName(ohost)) return { status: 403, code: 'origin', message: 'Origin 不是本机' }
  }
  return undefined
}

/** 有界读体；超上限就是 hostile（官方 open-in-app 同款）。 */
async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) { req.resume(); return null }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size).toString('utf8')
}

function send(res, status, payload, extraHeaders) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  if (extraHeaders) for (const k of Object.keys(extraHeaders)) res.setHeader(k, extraHeaders[k])
  res.end(payload === undefined ? '' : JSON.stringify(payload))
}

/** 追加一行；目录不在就先建（log 被别人搬走/删掉也不至于写不进去）。 */
export function appendLine(file, line) {
  mkdirSync(dirname(file), { recursive: true })
  appendFileSync(file, line + '\n', 'utf8')
}

/**
 * 造 handler。opts.logPath（串或函数）/ opts.now / opts.write 是给自测用的口子。
 * 响应体里**不回**出目：暗骰的纪律延伸到线上 —— 面板不需要，就不给。
 */
export function createHandler(opts) {
  const o = opts || {}
  const logPath = typeof o.logPath === 'function' ? o.logPath : () => (o.logPath || DEFAULT_LOG)
  const now = typeof o.now === 'function' ? o.now : () => new Date()
  const write = typeof o.write === 'function' ? o.write : appendLine

  return async function handler(req, res) {
    if (req.method !== 'POST') {
      send(res, 405, { code: 'method', message: '只接受 POST' }, { allow: 'POST' })
      return
    }
    const bad = fence(req)
    if (bad) { send(res, bad.status, { code: bad.code, message: bad.message }); return }

    let text
    try { text = await readBody(req) } catch { text = null }
    if (text === null) { send(res, 413, { code: 'too-large', message: '请求体过大' }); return }

    const roll = parseRoll(text)
    if (roll === null) { send(res, 400, { code: 'bad-roll', message: '不是一条合法的掷骰结果' }); return }

    const at = now()
    const line = formatLine(roll, at)
    try {
      write(logPath(), line)
    } catch (err) {
      send(res, 500, { code: 'write-failed', message: String((err && err.message) || err).slice(0, 200) })
      return
    }
    send(res, 200, { ok: true, blind: roll.blind, at: at.toISOString() })
  }
}

export function apply(ctx, config) {
  const configured = config && typeof config.logPath === 'string' ? config.logPath.trim() : ''
  const handler = createHandler({ logPath: configured || DEFAULT_LOG })
  // cordis 的 inject 纪律：服务没声明过就直接读 ctx.webServer 会在 apply 期抛，整台宿主起不来。
  ctx.inject(['webServer'], (httpCtx) => {
    httpCtx.effect(
      () => httpCtx.webServer.register({ kind: 'exact', path: ROLL_PATH, handler }),
      'dsh-dice-panel: POST ' + ROLL_PATH,
    )
  })
}
