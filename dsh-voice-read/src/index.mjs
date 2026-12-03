// dsh-voice-read —— 只做朗读的语音骨架（v0）
//
// 范围（2026-10-24 妹妹拍板的三选一 ①）：**单向朗读**，不做 ASR、不碰麦克风、
// 不做回声门控与双工打断。链路：assistant/message 事件 → 清洗+切句 → epoch 队列
// → Windows SAPI（离线）逐句朗读。
//
// 不做的事（明确划线）：
//   · 不接 Edge 云端 TTS（未公开接口，voice-mode 作者自己也不推荐）
//   · 不下载任何模型（v0 只要「能读」）
//   · 不朗读代码块、表格、URL（清洗层负责）
//
// 打断语义：新的一轮用户消息（user/message）→ queue.bump() + speaker.cancel()。
// 同一轮里助手分多条消息时按顺序读，不互相打断。

import z from '@deepseek-ai/schemastery'
import { writeFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { splitSentences } from './segment.mjs'
import { SpeechQueue } from './queue.mjs'
import { createSpeaker } from './speaker.mjs'

export const name = 'voice-read'
export const inject = ['sessions', 'webServer']

export const Config = z.object({
  enabled: z.boolean().default(false),
  // 默认**不自动朗读**：只在消息操作栏点「朗读」按钮时念（2026-10-24 妹妹要求）。
  // 想回到「每条回复都念」就把这个设成 true。
  autoRead: z.boolean().default(false),
  // 后端：edge = edge-tts（自然，需联网）；sapi = 本机系统音色（离线，机械）
  engine: z.union([z.const('edge'), z.const('sapi')]).default('edge'),
  edgeVoice: z.string().default('zh-CN-XiaoxiaoNeural'),
  edgeRate: z.string().default('+0%'),
  // 语速（仅 sapi）：-10..10，0 是正常
  rate: z.number().step(1).min(-10).max(10).default(0),
  // 音色名（留空 = 系统默认）。可用 listVoices() 查
  voice: z.string().default(''),
  // 单条消息最多读多少字（防长回复把扬声器占满）
  maxChars: z.number().step(10).min(20).max(5000).default(600),
  // 连续失败多少次后放弃本轮的剩余句子
  maxFailures: z.number().step(1).min(1).max(10).default(3),
})

/** 从 assistant/message 事件里取纯文本（content 可能是 string 或 block 数组）。 */
export function assistantTextOf(event) {
  const c = event?.data?.message?.content
  if (typeof c === 'string') return c
  if (Array.isArray(c)) {
    // 只读 type==='text' 的块（2026-10-24 修）：assistant/message 里通常还带
    // type==='reasoning' 的思维链块，它们**也带 .text 字段**——按「有 text 就念」
    // 会把整段思考过程读出来；'tool-call' 块同理不属于要念的内容。
    return c
      .filter((b) => b && b.type === 'text')
      .map((b) => String(b.text ?? ''))
      .join('\n')
  }
  return ''
}

export function apply(ctx, config) {
  const cfg = config || {}
  // 加载自证（2026-10-24 加）：桌面版 DSH 没有主日志，插件有没有被装载看不出来。
  // 落一个 marker 文件，重启后只看文件在不在，就不用靠「听没听见」来调试。
  try {
    const home = process.env.DSH_HOME || join(homedir(), '.dsh')
    mkdirSync(home, { recursive: true })
    writeFileSync(join(home, 'voice-read.loaded.json'), JSON.stringify({
      at: new Date().toISOString(), enabled: cfg.enabled === true, voice: cfg.voice ?? '', pid: process.pid,
    }, null, 1), 'utf8')
  } catch { /* marker 失败不影响朗读 */ }
  if (!cfg.enabled) {
    ctx.logger?.info?.('[voice-read] disabled (config.enabled=false)')
    return
  }
  const speaker = createSpeaker({
    engine: cfg.engine ?? 'edge',
    rate: cfg.rate ?? 0,
    voice: cfg.voice ?? '',
    edgeVoice: cfg.edgeVoice ?? 'zh-CN-XiaoxiaoNeural',
    edgeRate: cfg.edgeRate ?? '+0%',
  })
  const recent = new Map()
  // v1（2026-10-25）：只读当前会话 + 运行期开关
  let activeSessionId = ''
  let readingEnabled = true
  const queue = new SpeechQueue({
    speak: (t) => speaker.speak(t),
    maxFailures: cfg.maxFailures ?? 3,
    onError: (err) => ctx.logger?.warn?.('[voice-read] speak failed: ' + (err?.message || err)),
  })

  const off = ctx.on('session/event', (session, event) => {
    try {
      if (session && session.id) activeSessionId = String(session.id)
      if (!event || typeof event.type !== 'string') return
      if (event.type === 'user/message') {
        // 新一轮开始：作废排队中的句子并掐掉正在播的那句
        queue.bump()
        speaker.cancel()
        return
      }
      if (event.type !== 'assistant/message') return
      const text = assistantTextOf(event)
      if (!text.trim()) return
      // 缓存「消息 id → 正文」：客户端按钮只发 messageId，正文由宿主这边取，
      // 免得前端去 DOM 里刮文字（结构一变就废）。
      const mid = event?.data?.message?.id
      if (mid) {
        recent.set(String(mid), { sid: activeSessionId, text })
        if (recent.size > 200) recent.delete(recent.keys().next().value)
      }
      if (!cfg.autoRead) return
      const sentences = splitSentences(text).slice(0, 20)
      if (!sentences.length) return

      // 单条消息的字数上限：超出就截到最后一个完整句子
      let total = 0
      const kept = []
      for (const s of sentences) {
        if (total + s.length > (cfg.maxChars ?? 600)) break
        kept.push(s)
        total += s.length
      }
      for (const s of kept) queue.push(s)
      ctx.logger?.debug?.('[voice-read] queued ' + kept.length + ' sentence(s)')
    } catch (err) {
      // fail-open：朗读坏了不能影响对话
      ctx.logger?.warn?.('[voice-read] hook error: ' + (err?.message || err))
    }
  })

  // HTTP 入口：消息操作栏的「朗读」按钮 → POST /voice-read/speak { messageId | text }
  // 信任栅栏：插件自建路由默认无认证（见 weaver wv-20260918-007），所以这里自己卡住——
  // 只接受回环地址，Origin 若存在也必须是本机。
  let routeState = 'skipped'
  try {
    ctx.inject(['webServer'], (httpCtx) => {
      routeState = 'pending'
      httpCtx.effect(() => httpCtx.webServer.register({
        kind: 'exact',
        path: '/voice-read/speak',
        handler: async (req, res) => {
          const send = (code, obj) => {
            try { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)) } catch {}
          }
          try {
            const addr = String(req.socket?.remoteAddress || '')
            if (!/^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(addr)) return send(403, { ok: false, error: 'loopback only' })
            const origin = String(req.headers?.origin || '')
            if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return send(403, { ok: false, error: 'bad origin' })
            if (req.method !== 'POST') return send(405, { ok: false, error: 'POST only' })
            let raw = ''
            for await (const chunk of req) {
              raw += chunk
              if (raw.length > 200000) return send(413, { ok: false, error: 'too large' })
            }
            const body = raw ? JSON.parse(raw) : {}
            // v1：同一入口支持 state / on / off（开关是运行期状态，重启回到 true）
            if (body.action === 'state') return send(200, { ok: true, readingEnabled, activeSessionId, cached: recent.size })
            if (body.action === 'on' || body.action === 'off') {
              readingEnabled = body.action === 'on'
              if (!readingEnabled) { try { queue.bump(); speaker.cancel() } catch {} }
              return send(200, { ok: true, readingEnabled })
            }
            if (!readingEnabled) return send(409, { ok: false, error: 'reading disabled' })
            let text = body.text ? String(body.text) : ''
            if (!text && body.messageId) {
              const entry = recent.get(String(body.messageId))
              if (!entry) return send(404, { ok: false, error: 'message not cached' })
              if (entry.sid && activeSessionId && entry.sid !== activeSessionId) {
                return send(409, { ok: false, error: 'not-current-session' })
              }
              text = entry.text
            }
            if (!text) return send(404, { ok: false, error: 'message not cached（只记得本次运行期间出现的消息）' })
            queue.bump()
            speaker.cancel()
            const sentences = splitSentences(text).slice(0, 20)
            for (const s of sentences) queue.push(s)
            return send(200, { ok: true, sentences: sentences.length })
          } catch (err) {
            return send(500, { ok: false, error: String(err?.message || err).slice(0, 200) })
          }
        },
      }), 'dsh-voice-read: POST /voice-read/speak')
      routeState = 'registered'
    })
  } catch (err) {
    routeState = 'error: ' + String(err?.message || err).slice(0, 160)
    ctx.logger?.warn?.('[voice-read] route not registered: ' + (err?.message || err))
  }
  try {
    const home = process.env.DSH_HOME || join(homedir(), '.dsh')
    writeFileSync(join(home, 'voice-read.route.json'), JSON.stringify({ at: new Date().toISOString(), routeState, pid: process.pid }, null, 1), 'utf8')
  } catch {}

  ctx.effect?.(() => () => { try { off?.() } catch {} ; speaker.close() })

  // 调试入口（headless 下也能看状态）
  globalThis.__voiceRead = { queue, speaker }
}
