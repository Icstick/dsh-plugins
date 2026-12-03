// dsh-intercom — 跨机直连消息工具（本机 agent → 对端 agent）。
//
// 走 ssh 调对端的 dsh-attach.mjs：探活 → 发 / 读。两端形态不同，用 shell 配置切换：
//
//   shell: 'cmd'（对端是 Windows，如 服务器 → W 机）
//     set DSH_ATTACH_BASE=http://127.0.0.1:<port>[&& set DSH_HOME=<dshHome>]&& node <attachPath> <子命令>
//     · dshHome 非空时才拼 DSH_HOME 段，位置与 sh 支同序（2026-10-10 补：cmd 支以前根本不收这个值，
//       子进程只能捡到 ssh 会话继承的那个 %USERPROFILE%\.dsh —— 配了也不生效，靠巧合才对）
//     · set 与 node 之间不能有空格（否则变量值带上尾随空格）
//     · 双引号内的 & | < > ^ % 在 cmd 里都是普通字符（2026-10-02 实测）
//     · 文本里不能有半角双引号（命令行定界符本身）与换行 —— 本模块折行、拒引号
//
//   shell: 'sh'（对端是 Linux，如 W 机 → 服务器）
//     DSH_ATTACH_BASE=http://127.0.0.1:<port> DSH_HOME=<dshHome> node <attachPath> <子命令>
//     · 文本一律单引号包裹并转义，任何字符都能传（含换行、双引号、$、反引号）
//
//   shell: 'powershell'（对端是 Windows 且 sshd 默认 shell 是 PowerShell，如 服务器 → A 机）
//     $env:DSH_ATTACH_BASE='http://127.0.0.1:<port>'; node <attachPath> <子命令>
//     · 分号分隔，分号后一个空格；cmd 的 'set X=…&&' 在 PowerShell 里是 ParserError（2026-10-10 实测）
//     · 文本用 PowerShell 的单引号（字面量）包裹，内部单引号双写 —— 换行、$、反引号、中文都能原样传
//     · 半角双引号传不过去：任何位置都会被静默吃掉（不报错、exit=0）→ quoteFor 直接拒
//     · 正文以反斜杠结尾**且含空白**才会被改（尾上多一个引号）；不含空白的原样到达 → 只拒前者，见 psQuote
//
// ── 按需窗口 watch（2026-10-03 加）─────────────────────────────────────────
// 问题：对端的回复不会通知本机。它只是落在**对端的信箱会话**里；本机不主动去读，
//       就永远不知道对面回了。今天为此白等过一条 15:08 的回复（16:22 才看见）。
//
// 做法：send 之后开一个窗口 —— 窗口内每 N 秒 ssh 读一次对端信箱会话的**文件尾部**，
//       出现比基线更新的 assistant/message，就用本机的 dsh-attach send 往
//       **调用方会话**投一条，把 agent 叫起来。叫醒一次即关窗；自己 intercom_read
//       读过了也关窗（读＝已经醒了，不必再叫）。
//
// 为什么读文件尾部而不是走对端 attach：不依赖对端 dsh-attach 的版本（对方那份
// 可能还没升级到支持 --json）。代价是要在配置里写明对端 sessions 根目录。
//
// 目标会话 = exec.agent.sessionId（core/tools/src/index.ts:326 ToolExecutionInput.agent）。
// 本机投递用 local* 三项，**不要**复用 dshHome —— 那是对端的 DSH_HOME。

import { spawn } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { defineTool } from './lib/define-tool.mjs'
import z from '@deepseek-ai/schemastery'

export const name = 'dsh-intercom'

export const inject = ['tools']

/** 投递正文里的「频道说明」（2026-10-14 加，默认带上）。
 *
 *  为什么需要它：投递走的是 session/prompt —— 对收信方的 agent 来说，这就是一条**普通用户消息**。
 *  它在正常会话里遇到需要决策的地方就会向用户提问；可信箱那一头是 agent，不是人：
 *  提了没人答（实测 10:23:16 提的，卡到 10:25:16 才被兜底放行），对话就断在那里 ——
 *  看起来正像「回复丢失」。妹妹 2026-10-14 报的「偶尔会唤起提问功能」就是它。
 *
 *  2026-10-14 补第二句：当天实测这个信箱 20 分钟跑了 23 个 turn、27 条真实跨机消息，
 *  大半是「收到」「核完了」「再补一个读数」这类回执与追发 —— 每一轮都是满配的上下文成本。
 *  所以加「不需要对方动作的消息不要发」。这里只是提示层；机制层在 preset-mailbox 的频道纪律。
 *
 *  形态约束：接在来源戳**之后**（readStamp 只认 [intercom from=<id>]，别插进戳里；
 *  老调用不传 note 时输出逐字不变）。只用方括号 / 全角括号 / 中文 / ASCII —— 三种 shell 转义下都安全。
 *  关掉：配置 channelNote: ''。 */
export const DEFAULT_CHANNEL_NOTE = '（agent 之间的通信：需要决断就回信给发信方，不要向用户提问；不需要对方动作的消息不要发）'

export const Config = z.object({
  shell: z.string().default('cmd'),
  peer: z.string().default('w-laptop'),
  session: z.string().default('session-454d6e51-d844-4680-8b17-bbd2dabcf4b3'),
  attachPath: z.string().default('D:/DSH_workspace/tools/dsh-attach/dsh-attach.mjs'),
  dshHome: z.string().default(''),
  ports: z.array(z.number()).default([19387, 38080]),
  timeoutMs: z.number().default(90000),
  // ── watch ──
  watchMinutes: z.number().default(120),
  watchProbeSeconds: z.number().default(300),
  remoteSessionsRoot: z.string().default(''),
  localBase: z.string().default('http://127.0.0.1:19387'),
  localAttachPath: z.string().default('D:/DSH_workspace/tools/dsh-attach/dsh-attach.mjs'),
  localDshHome: z.string().default(''),
  // ── 多对端（2026-10-10 加）─────────────────────────────────────────────
  // peers 缺省是空的 —— 老配置一个字不用改，resolvePeer 会把上面的标量字段包成一份视图，
  // 行为与加 peers 之前逐字相同。每项 id 是点名的键，peer 是 ssh 主机名；8 个字段写全。
  // 不继承标量：否则 A 机的 dshHome / 端口很容易漏到别的对端上，宁可这里写全。
  defaultPeer: z.string().default(''),
  // ── 回信地址（2026-10-10 加）────────────────────────────────────────
  // selfId = 本机在**别人配置里**的 peer id（W=w / A=a / B=b / C=c）。发出去的正文前面会盖一个
  // `[intercom from=<selfId>]` 的来源戳，收信方据此回信 —— 否则它会回给自己的 defaultPeer
  //（W/A/B 的 defaultPeer 都是 c，于是「A 给 W 回信却发到了 C」）。
  // 留空则不盖戳：老配置一个字不改，行为逐字不变。
  selfId: z.string().default(''),
  // ── 信箱模式（2026-10-14 加）──────────────────────────────────────────
  // 'session'（默认）= 老行为：投递/读取都用 peers[].session 里写死的那条会话。
  // 'mailbox'        = 把「当前信箱是哪条会话」交给对端自己解析：走 dsh-attach 的
  //                    mailbox-send / mailbox-read / mailbox-show，对端按 <DSH_HOME>/intercom-mailbox.json
  //                    决定，可以自行轮转（阈值 80 turn）。本机不再需要知道 id。
  // 接口契约：reports/yuki-20261014-four/mailbox-rotate-spec.md。
  // 留默认则老配置一个字不用改 —— 与加 peers / selfId 时同一条纪律。
  mode: z.string().default('session'),
  // 投递正文里带的那句频道说明（见 DEFAULT_CHANNEL_NOTE）。置空串则不带 —— 老配置不变。
  channelNote: z.string().default(DEFAULT_CHANNEL_NOTE),
  peers: z.array(z.object({
    id: z.string(),
    peer: z.string(),
    shell: z.string(),
    attachPath: z.string(),
    dshHome: z.string(),
    ports: z.array(z.number()),
    session: z.string(),
    remoteSessionsRoot: z.string(),
    mode: z.string().default('session'),
  })).default([]),
})

/** ssh 自己会往 stderr 打的噪音，不是错误。 */
const NOISE = /post-quantum|store now, decrypt later|openssh\.com\/pq|^\*\* /

function stripNoise(s) {
  return String(s ?? '').split('\n').filter((l) => !NOISE.test(l)).join('\n').trim()
}

/** 多对端：把「要跟哪份 peer 配置说话」解析成一份视图。导出是为了可测（同 buildCommand 的习惯）。
 *
 *  返回 { id, peer, shell, attachPath, dshHome, ports, session, remoteSessionsRoot }
 *  —— peer 是 ssh 主机名，id 是 peers 里的键。
 *
 *  分支：
 *   1. peers 缺省/为空 → 标量兜底：把 cfg 上的标量字段原样包一份（id 取 cfg.peer —— 老配置里
 *      唯一的「对端名字」就是 ssh 主机名）。行为与加 peers 之前逐字相同。
 *   2. peers 非空 + 给了 id → 按 id 找；找不到就报错并列出全部已知 id（不静默回落）。
 *   3. peers 非空 + 没给 id → defaultPeer；没配就用 peers[0]。defaultPeer 名字不在 peers 里也报错。
 *   4. peers 为空 + 显式点了名 → 报错。那说明调用方以为有 peers，静默给标量视图会让它拿到一个
 *      看起来对、可能不是它要的对端。
 */
export function resolvePeer(cfg, idOrUndefined) {
  const config = cfg ?? {}
  const peers = Array.isArray(config.peers) ? config.peers.filter((x) => x && typeof x === 'object') : []
  const want = idOrUndefined == null ? '' : String(idOrUndefined).trim()
  const ids = peers.map((x) => String(x.id ?? '')).filter(Boolean)

  if (peers.length === 0) {
    if (want) {
      throw new Error('配置里没有 peers（走的是标量对端 ' + String(config.peer ?? '(未配)') + '），' +
        '但调用方点名了 peer "' + want + '"。要么把 peers 配上，要么把这个 peer 参数去掉。')
    }
    return {
      id: String(config.peer ?? ''),
      peer: String(config.peer ?? ''),
      shell: config.shell ?? 'cmd',
      attachPath: config.attachPath ?? '',
      dshHome: config.dshHome ?? '',
      ports: Array.isArray(config.ports) ? config.ports.slice() : [],
      session: config.session ?? '',
      remoteSessionsRoot: config.remoteSessionsRoot ?? '',
      mode: config.mode ?? 'session',
    }
  }

  const byId = (id) => peers.find((x) => String(x.id ?? '') === id)
  let entry
  if (want) {
    entry = byId(want)
    if (!entry) throw new Error('找不到对端 "' + want + '"。已知的对端 id：' + (ids.join('、') || '(无)'))
  } else {
    const fallback = String(config.defaultPeer ?? '').trim()
    if (fallback) {
      entry = byId(fallback)
      if (!entry) {
        throw new Error('defaultPeer "' + fallback + '" 不在 peers 里。已知的对端 id：' + (ids.join('、') || '(无)'))
      }
    } else {
      entry = peers[0]
    }
  }

  const id = String(entry.id ?? '')
  const peer = String(entry.peer ?? '')
  if (!id || !peer) {
    throw new Error('peers 里有一项缺 id 或 peer（ssh 主机名）：' + JSON.stringify(entry))
  }
  return {
    id,
    peer,
    shell: entry.shell ?? 'cmd',
    attachPath: entry.attachPath ?? '',
    dshHome: entry.dshHome ?? '',
    ports: Array.isArray(entry.ports) ? entry.ports.slice() : [],
    session: entry.session ?? '',
    remoteSessionsRoot: entry.remoteSessionsRoot ?? '',
    mode: entry.mode ?? 'session',
  }
}

/** 这个对端走不走「信箱模式」：投递/读取都交给对端自己解析指针。
 *  默认 'session' —— 老配置逐字不变。 */
export function isMailbox(p) {
  return String(p?.mode ?? 'session').trim().toLowerCase() === 'mailbox'
}

/** 调用方显式点名了会话 id 吗？点名就总是走老路径 —— 那是「回看某一代信箱」的用法，
 *  不能被信箱模式覆盖掉。 */
export function isExplicitSession(v) {
  return typeof v === 'string' && v.trim() !== ''
}

/** 调用方**显式点名 peer** 了吗？—— 文件级唯一判据，回执与 status 两处都引用它。
 *  为什么必须唯一：同一件事有两个真相源、且两边都不报错，正是今晚治了一整晚的那一族。
 *  实例（2026-10-15）：A 的回执用内联表达式、status 用 const wantPeer；W 在同一文件里写了两份同名 wantPeer ——
 *  两边行为一致纯属巧合（都巧合同一写法），改歪一处也没人会发现。
 *  语义：'peer' 没给 / 给了空串或纯空格 ⇒ 都算「没点名」，回执里要标明「按 defaultPeer 选的」。 */
export function peerGiven(args) {
  return args?.peer !== undefined && String(args.peer).trim() !== ''
}

/** 投递该用哪条子命令：信箱模式（且调用方没点名会话）走「对端自解析」；
 *  否则沿用老路径 —— 老配置、以及「点名回看某一代信箱」都落在这里。
 *  「命令字符串逐字不变」是这个插件的既有纪律，所以这层判断单独抽出来、单独测。 */
export function sendSub(p, explicitSession, body) {
  const explicit = isExplicitSession(explicitSession) ? explicitSession.trim() : ''
  if (isMailbox(p) && explicit === '') {
    // 缺口②（库 wv-20261015-intercom-layer-gaps）：mailbox-send 不带 --self，对端轮转种子里的 selfId
    // 会回退成 os.hostname()（如 VM-0-9-ubuntu）而非 peer id —— 收信方按戳回信时路由不了。
    // 带上对端 id（p.id），让「本会话是 <对端 id> 的 intercom 信箱」标对身份。
    // id 为空（老标量配置）则不追加，行为逐字不变。
    const self = String(p?.id ?? '').trim()
    return 'mailbox-send ' + body + (self ? ' --self ' + self : '')
  }
  return 'send ' + (explicit || p.session) + ' ' + body
}

/** 读取该用哪条子命令（同一套判断）。 */
export function readSub(p, explicitSession, n, flags) {
  const explicit = isExplicitSession(explicitSession) ? explicitSession.trim() : ''
  if (isMailbox(p) && explicit === '') return 'mailbox-read --n ' + n + flags
  return 'read ' + (explicit || p.session) + ' --n ' + n + flags
}

/** 回执里怎么称呼一个对端：老配置（id 就是 ssh 主机名）只印主机名，输出与加 peers 之前逐字相同；
 *  多对端时印 id（括号里带主机名），免得分不清投给了谁。 */
function peerLabel(p) {
  const id = String(p?.id ?? '')
  const peer = String(p?.peer ?? '')
  if (!id || id === peer) return peer || '(未配)'
  return id + '（' + peer + '）'
}

/** PowerShell 单引号字面量：内部单引号双写。 */
function psLiteral(s) {
  return "'" + String(s ?? '').replace(/'/g, "''") + "'"
}

/** 跑一条 ssh 远程命令；不抛错，把成败与输出一起交回。 */
function sshRun(peer, command, timeoutMs) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', peer, command], {
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      resolve({ ok: false, out: '', err: 'ssh 起不来：' + error.message, code: null })
      return
    }
    let out = ''
    let err = ''
    let settled = false
    const done = (value) => { if (!settled) { settled = true; clearTimeout(timer); resolve(value) } }
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* 已退出 */ }
      done({ ok: false, out: stripNoise(out), err: 'ssh 超时（' + timeoutMs + 'ms）', code: null })
    }, timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    child.on('error', (e) => done({ ok: false, out: stripNoise(out), err: 'ssh 失败：' + e.message, code: null }))
    child.on('close', (code) => done({ ok: code === 0, out: stripNoise(out), err: stripNoise(err), code }))
  })
}

/** 给发出去的正文盖来源戳（2026-10-10 加）：`[intercom from=w] 正文`。
 *
 *  为什么要它：投递只带正文，收信方看不出这条从哪来 —— 它回信时用**自己的** defaultPeer，
 *  于是「A 收到 W 的消息、回信却发给了 C」。戳里写的是本机在别人配置里的 id（cfg.selfId），
 *  收信方拿它当 peer 就能回对地方。
 *
 *  selfId 没配 → 原样返回（老配置行为不变）。
 *  戳只用方括号、等号与 ASCII 字母数字，cmd / powershell / sh 三种转义下都安全。
 */
export function stampOutgoing(selfId, text, note = '') {
  const id = String(selfId ?? '').trim()
  const body = String(text ?? '')
  if (id === '') return body
  const tail = String(note ?? '').trim()
  return '[intercom from=' + id + ']' + (tail ? ' ' + tail : '') + ' ' + body
}

/** 从正文里认出来源戳，返回 id；没有就返回空串。给 read 的提示用。 */
export function readStamp(text) {
  const m = /\[intercom from=([A-Za-z0-9_-]+)\]/.exec(String(text ?? ''))
  return m ? m[1] : ''
}

/** read 的输出带来源戳时，在最前面加一行「回信该用哪个 peer」。 */
export function withStampHint(text) {
  const id = readStamp(text)
  if (id === '') return text
  return '← 这条来自 ' + id + '（回信请传 peer=' + id + '；不传会走本机 defaultPeer）\n' + text
}
/** 把文本安全地放进目标 shell 的命令行。 */
export function quoteFor(shell, text) {
  const s = String(text ?? '')
  if (shell === 'sh') return "'" + s.replace(/'/g, "'\\''") + "'"
  if (shell === 'powershell') return psQuote(s)
  const t = s.replace(/\r?\n/g, ' ').trim()
  if (t.length === 0) throw new Error('要发的文本是空的')
  if (t.includes('"')) {
    throw new Error('文本里有半角双引号；对端 shell 是 cmd、双引号是命令行定界符，传不过去。改用「」或者去掉再发。')
  }
  return '"' + t + '"'
}

/** PowerShell 对端的正文转义（2026-10-10 加）。
 *
 *  能用：单引号包裹、内部单引号双写 —— 换行 / CRLF / $ / 反引号 / % / & / | / ^ / < / > / ( ) / ; /
 *  中文，都能原样到达对端程序的 argv。
 *
 *  机制（W → A 实测；A 的 sshd 默认 shell 是 Windows PowerShell 5.1，判据是把对端程序收到的 argv
 *  按码点打出来逐字比，不是肉眼看输出）：ssh 把命令原样交给 `powershell.exe -c <命令>`
 *  （实测 [Environment]::CommandLine —— 没有再包一层引号）；PowerShell 5.1 把参数交给原生程序
 *  （node）时按老规矩重排命令行：**含空白的参数补一层双引号，且内部不做转义**。
 *    · 半角双引号 → 静默吃掉（`ab"cd` → `abcd`、`a"b c` → `ab c`）。**没有空白也一样丢**，所以整条拒。
 *    · 正文以反斜杠结尾 → **只在参数含空白时**才坏：末尾那个 \ 与补出来的收尾引号配对，正文尾上
 *      多一个半角双引号（`a b\` → `a b"`；`a b\\` → `a b\`，两个也吃掉一个；含制表符同样中招）。
 *      **不含空白的不会坏** —— 实测 `hello\`、`\`、`中文\`、`x\`、`x\\`、`C:\Users\Meia\` 全部原样到达。
 *
 *  本模块的判据（2026-10-10 改窄）：**以反斜杠结尾 且 含空白** 才拒。依据是在 A 上把下面这组
 *  body 原样重跑（判据同前：对端程序收到的 argv 逐码点比）—— `x\`、`x\\`、
 *  `C:\Users\Meia\`（都不含空白）**全部原样到达**；含空白的 `C:\My Dir\`、
 *  `a b\`、`tab<TAB>here\` 才坏。
 *  原来那条「只要结尾是反斜杠就拒」**不止是烦**：它的报错文案对 `x\` 这类 body 是**假的**
 *  （根本没有引号配对）—— 那等于给下一个人灌一句错的知识，和这一段修掉的是同一类毛病。
 *
 *  残余风险（改窄 = 押这个启发式，两条写在一起）：① 「含空白才补引号」是 PowerShell 的行为，
 *  PS 5.1 与 PS 7 不同，换版本要重测；② 「空白」取 \s ∪（.NET char.IsWhiteSpace 比 JS \s 多出来的
 *  U+001C–001F、U+0085）—— 宁可多拒一格，别漏。
 *  误拒看得见、改一下就能发；漏拒是静默改字，收信人手上没有原文，发现不了。
 *  ★ 以上结论都是在 A 机的 Windows PowerShell 5.1 上实测的。PowerShell 7 的
 *    PSNativeCommandArgumentPassing 默认是 Standard，原生参数转义语义不同 —— 换 shell 版本要
 *    重新测一次，别把这些当普适规律。
 */
function psQuote(s) {
  const t = String(s ?? '')
  if (t.includes('"')) {
    throw new Error('文本里有半角双引号；对端 shell 是 PowerShell，双引号在它把参数交给原生程序时会被静默吃掉（实测不报错、直接少字符）。改用「」或者去掉再发。')
  }
  // 「含空白」的判据：\s 再加上 .NET char.IsWhiteSpace 比 JS \s 多出来的那三个码点
  // （U+001C–001F、U+0085）—— 宁可多拒一格，也不漏（漏了是静默改字）。
  if (/\\+$/.test(t) && /[\s\u001c-\u001f\u0085]/.test(t)) {
    throw new Error('正文以反斜杠结尾、且含空白；对端 shell 是 PowerShell 只给含空白的参数补一层双引号，末尾这个 \\ 会和补出来的收尾引号配对，变成多一个半角双引号（实测静默损坏）。去掉结尾的反斜杠再发。')
  }
  return psLiteral(t)
}

/** 拼对端 dsh-attach 的一条子命令。导出是为了可测。 */
export function buildCommand(p, port, sub) {
  const base = 'http://127.0.0.1:' + port
  const home = typeof p?.dshHome === 'string' ? p.dshHome.trim() : ''
  if (p?.shell === 'powershell') {
    const env = ['$env:DSH_ATTACH_BASE=' + psLiteral(base)]
    if (home !== '') env.push('$env:DSH_HOME=' + psLiteral(home))
    return env.join('; ') + '; node ' + p.attachPath + ' ' + sub
  }
  if (p?.shell === 'sh') {
    const env = ['DSH_ATTACH_BASE=' + base]
    if (home !== '') env.push('DSH_HOME=' + home)
    return env.join(' ') + ' node ' + p.attachPath + ' ' + sub
  }
  return 'set DSH_ATTACH_BASE=' + base + '&&'
    + (home !== '' ? ' set DSH_HOME=' + home + '&&' : '')
    + ' node ' + p.attachPath + ' ' + sub
}

/** 拼「让对端自己找 web 口」的命令：**不带 DSH_ATTACH_BASE**，由 attach discover 自己扫。
 *  2026-10-24：端口每次重启都漂（今天 A 上了五次），配置里的 ports 永远追不上。
 *  只设 DSH_HOME —— discover 需要它能读 .credentials.yaml 去签名。 */
export function buildDiscoverCommand(p) {
  const home = typeof p?.dshHome === 'string' ? p.dshHome.trim() : ''
  if (p?.shell === 'powershell') {
    const env = []
    if (home !== '') env.push('$env:DSH_HOME=' + psLiteral(home))
    return (env.length ? env.join('; ') + '; ' : '') + 'node ' + p.attachPath + ' discover'
  }
  if (p?.shell === 'sh') {
    return (home !== '' ? 'DSH_HOME=' + home + ' ' : '') + 'node ' + p.attachPath + ' discover'
  }
  return (home !== '' ? ' set DSH_HOME=' + home + '&&' : '') + ' node ' + p.attachPath + ' discover'
}

/** 拼「读对端信箱尾部」的远程命令。导出是为了可测。 */
export function tailCommand(p, session, bytes = 400000) {
  const root = String(p?.remoteSessionsRoot || '').replace(/\/+$/, '')
  if (!root) throw new Error('remoteSessionsRoot 没配，窗口开不了')
  return 'zstd -dc ' + root + '/*/' + session + '/session.v4.jsonl.zstd | tail -c ' + bytes
}

/** 从 tail 出来的尾部找最后一条非空 assistant/message。导出是为了可测。 */
export function parseTail(chunk) {
  const lines = String(chunk ?? '').split('\n')
  lines.shift() // tail 会把第一行切成半截
  let best = null
  for (const l of lines) {
    if (!l.startsWith('{')) continue
    let e
    try { e = JSON.parse(l) } catch { continue }
    if (e.type !== 'assistant/message') continue
    const text = (e.data?.message?.content ?? []).map((b) => b.text ?? '').join('')
    if (!text.trim()) continue
    if (!best || (e.seq ?? 0) > (best.seq ?? 0)) best = { seq: e.seq ?? 0, time: e.time ?? null, text }
  }
  return best
}

/** 把可选预算参数翻成 dsh-attach read 的开关（--max / --old）。参数缺省时返回空串。 */
export function budgetFlags(args) {
  const out = []
  const m = Number(args?.max_chars)
  const o = Number(args?.max_old)
  if (Number.isFinite(m) && m > 0) out.push('--max ' + Math.floor(m))
  if (Number.isFinite(o) && o > 0) out.push('--old ' + Math.floor(o))
  return out.length ? ' ' + out.join(' ') : ''
}

/** 按顺序试端口，返回第一个探得通的对端输出。 */
async function pickPort(cfg, p) {
  const tried = []
  const key = String(p.id || p.peer || '')
  // 发现缓存（2026-10-24）：只存「对端自己找到的口」。任何一次探测失败就丢掉它 ——
  // 不像配置里的 ports 那样长期信任。带 pid，因为端口会被后来的进程复用。
  const cached = DISCOVERED.get(key)
  const order = []
  if (cached && Date.now() - cached.at < DISCOVER_TTL_MS) order.push(cached.port)
  for (const port of p.ports || []) if (!order.includes(port)) order.push(port)
  for (const port of order) {
    const r = await sshRun(p.peer, buildCommand(p, port, 'list --live'), cfg.timeoutMs)
    const all = r.out + '\n' + r.err
    if (r.ok && !/ECONNREFUSED/.test(all)) {
      if (cached && cached.port !== port) DISCOVERED.delete(key)
      return { port, output: r.out }
    }
    if (cached && cached.port === port) DISCOVERED.delete(key)   // 缓存失效：任何失败都作废
    tried.push(String(port) + ' → ' + (/ECONNREFUSED/.test(all) ? 'ECONNREFUSED' : (r.err || '无输出')))
  }
  // 配置里的口全不通 → 让对端自己找（discover 跑在**对端**，判据是 attach 自己答得上）
  const d = await sshRun(p.peer, buildDiscoverCommand(p), cfg.timeoutMs)
  if (d.ok) {
    try {
      const doc = JSON.parse(String(d.out).trim().split(/\r?\n/).pop())
      const port = Number(doc && doc.port)
      if (doc && doc.ok === true && port > 0) {
        DISCOVERED.set(key, { port, pid: doc.pid ?? null, at: Date.now() })
        // 用真口再探一次，保持「返回的 output 一定来自 list --live」这个既有约定
        const again = await sshRun(p.peer, buildCommand(p, port, 'list --live'), cfg.timeoutMs)
        tried.push('discover → ' + port + (doc.pid ? ' (pid ' + doc.pid + ')' : ''))
        return { port, output: again.ok ? again.out : null, discovered: true, tried }
      }
    } catch { /* 解析不了就当没发现，回退到原来的失败语义 */ }
  }
  return { port: null, tried }
}

// 发现缓存（模块级，宿主生命周期内有效）：peerId -> { port, pid, at }
const DISCOVERED = new Map()
const DISCOVER_TTL_MS = 10 * 60 * 1000

// ── 窗口状态（模块级；宿主生命周期内有效，故意不持久化）─────────────────────
const WATCH = {
  until: 0,        // ms epoch；0 = 没开窗
  everyMs: 300000,
  target: '',      // 本机会话 id（叫醒谁）
  mailbox: '',     // 对端信箱会话 id（老路径用；信箱模式下由 peek 每次问对端）
  mode: '',        // 这个窗口盯的对端是 'session' 还是 'mailbox'
  peerId: '',      // 这个窗口盯的是哪个对端（id）—— 窗口是单例：后开的顶掉前面的
  view: null,      // 那个对端解析出来的视图；开窗时定下，不每轮重解析（免得配置改了把窗口挪走）
  baselineSeq: null,
  timer: null,
  busy: false,
  notifiedAt: 0,
  lastNote: '',
}

function stopWatch(note) {
  if (WATCH.timer) { clearInterval(WATCH.timer); WATCH.timer = null }
  WATCH.until = 0
  WATCH.baselineSeq = null
  WATCH.lastNote = note || ''
}

function watchStatus() {
  const left = WATCH.until > Date.now() ? Math.round((WATCH.until - Date.now()) / 1000) : 0
  return [
    '窗口：' + (left > 0 ? '开着，还剩 ' + left + ' 秒' : '没开'),
    '  对端：' + (WATCH.view ? peerLabel(WATCH.view) : (WATCH.peerId || '(无)')),
    '  目标会话：' + (WATCH.target || '(无)'),
    '  信箱：' + (WATCH.mode === 'mailbox' ? '(信箱模式 —— 每次问对端)' : (WATCH.mailbox || '(无)')),
    '  探测间隔：' + Math.round(WATCH.everyMs / 1000) + 's，基线 seq：' + (WATCH.baselineSeq ?? '(未取)'),
    '  上次叫醒：' + (WATCH.notifiedAt ? new Date(WATCH.notifiedAt).toLocaleString('sv-SE') : '(无)'),
    '  备注：' + (WATCH.lastNote || '(无)'),
  ].join('\n')
}

/** 叫醒：往目标会话投一条（queue 模式，不打断正在跑的轮次）。 */
function notify(cfg, last) {
  const head = String(last.text).replace(/\s+/g, ' ').slice(0, 240)
  const line = '【intercom 窗口】对端回了一条新消息（seq ' + last.seq + '）。开头：' + head +
    '\n\n——这条是窗口自动投递的。完整内容用 intercom_read 读。'
  const env = { ...process.env, DSH_ATTACH_BASE: cfg.localBase }
  const home = String(cfg.localDshHome || '').trim() || String(process.env.DSH_HOME || '').trim()
  if (home) env.DSH_HOME = home
  try {
    const c = spawn('node', [cfg.localAttachPath, 'send', WATCH.target, line], { env, detached: true, stdio: 'ignore' })
    c.unref()
    WATCH.notifiedAt = Date.now()
    return true
  } catch {
    return false
  }
}

/** 读对端信箱的「最后一条 assistant/message」——两条路，按配置选。
 *  ① 配了 remoteSessionsRoot：ssh 读对端会话文件尾部（对端是 sh + zstd 时最省，不依赖对端 attach 版本）
 *  ② 没配：走对端 dsh-attach 的 read --json（跨平台，不依赖对端文件布局；需要对端 attach 支持 --json） */
export async function peek(cfg, p, port, session) {
  const root = String(p.remoteSessionsRoot || '').trim()
  const mailbox = isMailbox(p)
  let target = session
  if (mailbox) {
    const shown = await mailboxShow(cfg, p, port)
    if (!shown.ok) return shown
    target = shown.sessionId
  }
  if (root) {
    let cmd
    try { cmd = tailCommand(p, target) } catch (e) { return { ok: false, why: String(e.message) } }
    const r = await sshRun(p.peer, cmd, Math.min(cfg.timeoutMs, 60000))
    if (!r.ok) return { ok: false, why: r.err || ('exit ' + r.code) }
    const last = parseTail(r.out)
    return last ? { ok: true, last } : { ok: false, why: '尾部没有非空 assistant/message' }
  }
  const sub = mailbox ? 'mailbox-read --n 3 --json' : ('read ' + target + ' --n 3 --json')
  return lastAssistantFromJson(await sshRun(p.peer, buildCommand(p, port, sub), cfg.timeoutMs))
}

/** 问对端「你现在的信箱是哪条会话」。
 *  信箱模式下本机不该知道那个 id —— 它可能刚轮转过，配置里那份已经是上一代了。
 *  返回 { ok: true, sessionId, turn, generation } 或 { ok: false, why }。 */
export async function mailboxShow(cfg, p, port) {
  const r = await sshRun(p.peer, buildCommand(p, port, 'mailbox-show --json'), cfg.timeoutMs)
  if (!r.ok) return { ok: false, why: r.err || ('exit ' + r.code) }
  const line = String(r.out).split('\n').find((l) => l.trim().startsWith('{'))
  if (!line) return { ok: false, why: '对端 mailbox-show 没有 JSON 输出（那份 dsh-attach 还没升到带信箱子命令）' }
  let data
  try { data = JSON.parse(line) } catch (e) { return { ok: false, why: 'JSON 解析失败：' + e.message } }
  const sessionId = String(data.sessionId ?? '').trim()
  if (!sessionId) return { ok: false, why: '对端信箱指针里没有 sessionId' }
  return { ok: true, sessionId, turn: data.turn ?? null, generation: data.generation ?? null }
}

/** read / mailbox-read 的 --json 输出 → 最后一条非空 assistant/message。 */
function lastAssistantFromJson(r) {
  if (!r.ok) return { ok: false, why: r.err || ('exit ' + r.code) }
  const line = String(r.out).split('\n').find((l) => l.trim().startsWith('{'))
  if (!line) return { ok: false, why: '对端没有 JSON 输出（那份 dsh-attach 可能还没升到带 --json）' }
  let data
  try { data = JSON.parse(line) } catch (e) { return { ok: false, why: 'JSON 解析失败：' + e.message } }
  const recs = (data.records ?? []).filter((x) => x && x.type === 'assistant/message' && String(x.text ?? '').trim())
  const last = recs.length ? recs.reduce((a, b) => ((b.seq ?? 0) > (a.seq ?? 0) ? b : a)) : null
  return last ? { ok: true, last } : { ok: false, why: '对端信箱里没有非空 assistant/message' }
}

async function tick(cfg) {
  const p = WATCH.view
  if (!WATCH.until || !p) return
  if (Date.now() > WATCH.until) { stopWatch('窗口到期'); return }
  if (WATCH.busy) return
  WATCH.busy = true
  try {
    const picked = await pickPort(cfg, p)
    if (picked.port === null) return
    const seen = await peek(cfg, p, picked.port, WATCH.mailbox)
    if (!seen.ok) return
    const last = seen.last
    if (WATCH.baselineSeq === null) { WATCH.baselineSeq = last.seq; return }
    if (last.seq <= WATCH.baselineSeq) return
    WATCH.baselineSeq = last.seq
    const ok = notify(cfg, last)
    stopWatch(ok ? '已叫醒一次（seq ' + last.seq + '）' : '投递失败')
  } catch {
    /* 网络抖动不该刷屏 */
  } finally {
    WATCH.busy = false
  }
}

function startWatch(cfg, p, { target, mailbox, minutes, seconds }) {
  stopWatch('')
  if (!String(p.remoteSessionsRoot || '').trim() && !String(p.attachPath || '').trim()) {
    return { ok: false, why: '两条探测路都没有：remoteSessionsRoot 没配，attachPath 也是空的' }
  }
  if (!target) return { ok: false, why: '拿不到调用方会话 id（exec.agent.sessionId），窗口开不了' }
  WATCH.peerId = p.id
  WATCH.view = p
  WATCH.target = target
  WATCH.mailbox = mailbox
  WATCH.mode = String(p.mode ?? 'session')
  WATCH.everyMs = Math.max(30, Number(seconds) || 300) * 1000
  WATCH.until = Date.now() + Math.max(1, Number(minutes) || 120) * 60000
  WATCH.baselineSeq = null
  WATCH.notifiedAt = 0
  WATCH.lastNote = ''
  WATCH.timer = setInterval(() => { void tick(cfg) }, WATCH.everyMs)
  WATCH.timer.unref?.()
  void tick(cfg) // 先取一次基线（只记，不叫）
  return { ok: true }
}

/** 三个工具共用的输出壳。 */
const OUTPUT = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: { text: { type: 'string', required: true } },
  },
  render: (_args, value) => [{ type: 'text', text: value.text }],
}

const USAGE = '即时反馈、要对方回执的走这条；纯讨论式闲聊走 bbs（那边不在场也看得到）。'

/** 可选参数 peer：点名 peers 里的一个对端。老配置（没有 peers）必须不传 —— 传了就报错，不静默兜底。 */
const peerArg = () => ({
  type: 'string',
  description: 'Which peer to talk to: an id from the configured peers list. Defaults to the config defaultPeer, else the first peer. Omit it when the legacy single-peer config is in use.',
})
const PEER_NOTE = 'Pass peer to pick one of the configured peers (omit it for the configured default peer).'
const REPLY_NOTE = 'Outgoing bodies are stamped [intercom from=<your selfId>] naming the sender. When a message you received carries that stamp, pass the stamped id as peer when you reply — otherwise your reply goes to your own defaultPeer, not back to the sender.'

// ── 读本机信箱（2026-12-01）───────────────────────────────────────────────
// 起因：intercom_read 只能读**对端**；本机自己的信箱（$DSH_HOME/intercom-mailbox.json
// 指向的那条会话）只能靠手工解压 zstd。这里补一个只读实现，判据全落在本机文件上：
// 指针 → sessionId → sessions/<workspace>/<sessionId>/session.v4.jsonl.zstd。
// 不写任何文件、不动窗口状态；失败一律返回可读的原因，不抛。

function resolveLocalHome() {
  const env = String(process.env.DSH_HOME || '').trim()
  if (env) return env
  let dir = process.cwd()
  for (let i = 0; i < 4; i += 1) {
    if (path.basename(dir) === '.dsh') return dir
    dir = path.dirname(dir)
  }
  return path.join(homedir(), '.dsh')
}

function findSessionFile(home, sessionId) {
  const root = path.join(home, 'sessions')
  if (!existsSync(root)) return ''
  let workspaces = []
  try { workspaces = readdirSync(root, { withFileTypes: true }) } catch { return '' }
  for (const ws of workspaces) {
    if (!ws.isDirectory()) continue
    const dir = path.join(root, ws.name, sessionId)
    try {
      if (!statSync(dir).isDirectory()) continue
    } catch { continue }
    const cand = path.join(dir, 'session.v4.jsonl.zstd')
    if (existsSync(cand)) return cand
    try {
      const alt = readdirSync(dir).find((x) => x.endsWith('.jsonl.zstd'))
      if (alt) return path.join(dir, alt)
    } catch { /* ignore */ }
  }
  return ''
}

// 2026-12-01 实测：Electron 内置的 node（24.21.0）里 zstdDecompressSync **只解压第一个
// frame**——会话文件是多 frame 追加写的（A 机信箱 2.77 MB / 1,141 个 frame），
// 直接解会得到 224 字节一行。系统 node 24.22.1 没有这个限制，所以「命令行测试通过、
// 进插件就空」这种分化很容易骗人。这里按 zstd magic 切开逐段解，再拼回去。
// 代价：1000+ 次小解压，实测毫秒级；失败段跳过并计数，不因个别坏 frame 整份作废。
function inflateSessionBuffer(buf) {
  const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
  const cuts = []
  let at = buf.indexOf(MAGIC, 0)
  while (at >= 0) {
    cuts.push(at)
    at = buf.indexOf(MAGIC, at + 4)
  }
  if (cuts.length <= 1) return zstdDecompressSync(buf)
  cuts.push(buf.length)
  const parts = []
  for (let k = 0; k < cuts.length - 1; k += 1) {
    try {
      parts.push(zstdDecompressSync(buf.subarray(cuts[k], cuts[k + 1])))
    } catch { /* 单个 frame 坏了就跳过 */ }
  }
  if (!parts.length) return zstdDecompressSync(buf)
  return Buffer.concat(parts)
}

function pickMessageText(msg) {
  const c = msg?.content
  if (typeof c === 'string') return c
  if (!Array.isArray(c)) return ''
  return c.filter((x) => x && x.type === 'text').map((x) => x.text || '').join('\n').trim()
}

export function readLocalMailbox({ n = 6, maxChars = 4000, maxOld = 300 } = {}) {
  const home = resolveLocalHome()
  const ptr = path.join(home, 'intercom-mailbox.json')
  if (!existsSync(ptr)) return { ok: false, text: '本机没有 intercom-mailbox.json：' + ptr }
  let meta = {}
  try { meta = JSON.parse(readFileSync(ptr, 'utf8')) } catch (e) { return { ok: false, text: '信箱指针解析失败：' + e.message } }
  const sid = String(meta.sessionId || '').trim()
  if (!sid) return { ok: false, text: '信箱指针里没有 sessionId' }
  const file = findSessionFile(home, sid)
  if (!file) return { ok: false, text: '找不到信箱会话文件：' + sid + '（在 ' + path.join(home, 'sessions') + ' 下）' }
  let raw = ''
  try { raw = inflateSessionBuffer(readFileSync(file)).toString('utf8') } catch (e) { return { ok: false, text: '会话解压失败：' + e.message } }
  const recs = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    let ev
    try { ev = JSON.parse(line) } catch { continue }
    const t = ev?.type
    if (t !== 'user/message' && t !== 'assistant/message') continue
    const txt = pickMessageText(ev?.data)
    if (!txt) continue
    // 2026-12-01：信箱会话里混着大量注入（system-reminder、ACP 观测前缀），
    // 那不是「交流记录」。只滤这两类已知前缀，别扩大成通用白名单——
    // [intercom from=…] 是真消息，必须留着。
    if (txt.startsWith('<system-reminder>')) continue
    if (txt.startsWith('[acp:')) continue
    if (txt.startsWith('运行状态（harness 记的')) continue
    recs.push({ role: t === 'user/message' ? 'user' : 'assistant', text: txt })
  }
  const limit = Math.max(1, Math.min(Number(n) || 6, 40))
  const tail = recs.slice(-limit)
  const lines = ['本机信箱 ' + sid + '（共 ' + recs.length + ' 条消息，gen ' + (meta.generation ?? '?') + '）', '文件：' + file]
  tail.forEach((r, i) => {
    const budget = i === tail.length - 1 ? (Number(maxChars) || 4000) : (Number(maxOld) || 300)
    const body = r.text.length > budget ? r.text.slice(0, budget) + '…' : r.text
    lines.push('', '[' + r.role + '] ' + body)
  })
  return { ok: true, text: lines.join('\n') }
}

export function apply(ctx, config) {
  const cfg = config

  ctx.tools.register(defineTool({
    name: 'intercom_status',
    description: 'Probe the intercom link to a peer agent and list its live sessions. ' + PEER_NOTE + ' ' + USAGE + ' Read-only; use it before sending when the link has been idle.',
    parameters: { peer: peerArg() },
    output: OUTPUT,
    isConcurrencySafe: () => true,
    async execute(args) {
      const p = resolvePeer(cfg, args?.peer)
      const picked = await pickPort(cfg, p)
      if (picked.port === null) {
        return { text: '对端 ' + peerLabel(p) + ' 的入口都没通：\n  ' + (picked.tried || []).join('\n  ') + '\nssh 通就说明机器活着——先怀疑端口，别怀疑命令和网络。' }
      }
      return { text: '对端 ' + peerLabel(p) + ' 通（端口 ' + picked.port + '）：\n' + (picked.output || '(无输出)') }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'intercom_send',
    description: 'Send one message to a peer agent over the intercom link (ssh + dsh-attach). ' + PEER_NOTE + ' ' + REPLY_NOTE + ' ' + USAGE + ' Delivery queues the message into the peer mailbox session and starts a turn there. By default this also opens a watch window: for watch_minutes the plugin polls the peer mailbox and, when a newer reply appears, posts a wake-up notice into THIS session. Pass watch_minutes: 0 to send without a window.',
    parameters: {
      peer: peerArg(),
      text: { type: 'string', required: true, description: 'Message body. Plain text. Folded to one line on a cmd peer; on cmd and powershell peers a half-width double quote is refused (it cannot survive that shell), and on powershell the body must not end with a backslash. On a sh peer anything goes.' },
      session: { type: 'string', description: 'Peer mailbox session id. Defaults to that peer\'s configured intercom mailbox.' },
      watch_minutes: { type: 'number', description: 'Watch window length in minutes (0 = no window). Defaults to the plugin config watchMinutes (120).' },
      watch_target: { type: 'string', description: 'Wake-up target: the local session id to post the notice into. Needed because in PTC (run_code) execution exec.agent is undefined — the caller must pass its own session id. Falls back to exec.agent.sessionId when absent.' },
      wait_seconds: { type: 'number', description: 'If > 0, sleep this long after delivery and return the latest exchange instead of just the receipt.' },
      max_chars: { type: 'number', description: 'When wait_seconds > 0: character budget for the peer reply read back (default 4000).' },
      max_old: { type: 'number', description: 'When wait_seconds > 0: character budget for earlier records read back (default 300).' },
    },
    output: OUTPUT,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const p = resolvePeer(cfg, args?.peer)
      const body = quoteFor(p.shell, stampOutgoing(cfg.selfId, args.text, cfg.channelNote))
      const explicit = isExplicitSession(args?.session) ? args.session.trim() : ''
      const mailbox = isMailbox(p) && explicit === ''
      const session = explicit || p.session
      const picked = await pickPort(cfg, p)
      if (picked.port === null) {
        return { text: '没发出去：对端 ' + peerLabel(p) + ' 的入口都没通。\n  ' + (picked.tried || []).join('\n  ') }
      }
      // 信箱模式：不告诉对端投给谁 —— 它按自己的指针决定（那条可能刚刚轮转过）。
      const sub = sendSub(p, args?.session, body)
      const r = await sshRun(p.peer, buildCommand(p, picked.port, sub), cfg.timeoutMs)
      // 2026-10-15（同步 C 侧同一处改动）：调用方**没点名 peer** 时，回执里补一句「按 defaultPeer 选了谁」。
      // 起因：A 把一封写给雪的回执 peer 传成 c，安静的投错人 —— 而「已投递到 c」这句话在
      // 「我点名了 c」与「我没点名、插件替我选了 c」两种情况下**一字不差**，发信方看不见。
      // 只加在「没点名」这一支：点名了就不加（正常转述他人消息会故意换 peer，加了会误报）。
      // 判据唯一来源：文件级 peerGiven（别再写第二份内联表达式）。
      // 行动提示「抬头写谁就该点谁」留在注释里、**不进回执** —— 进回执会让四台不再逐字同形（同形本身是判据）。
      const peerNote = peerGiven(args)
        ? ''
        : '［未点名 peer：按 defaultPeer 选了 ' + p.id + '］'
      const head = r.ok
        ? '已投递到 ' + peerLabel(p) + ' / ' + (mailbox ? '当前信箱（对端解析）' : session) + peerNote
        : '投递失败（exit ' + r.code + '）' + peerNote
      let tail = [r.out, r.err].filter(Boolean).join('\n')

      const minutes = Number(args.watch_minutes ?? cfg.watchMinutes)
      if (r.ok && Number.isFinite(minutes) && minutes > 0) {
        // 2026-10-03 实测：本环境工具都在 run_code（PTC）里跑，那条路径上 exec.agent 是 undefined。
        // 所以优先用调用方显式给的本会话 id（watch_target），agent 只作兜底。
        const target = String(args.watch_target ?? '').trim() || exec?.agent?.sessionId
        const started = startWatch(cfg, p, { target, mailbox: session, minutes, seconds: cfg.watchProbeSeconds })
        tail += '\n\n— 窗口：' + (started.ok
          ? '已开 ' + minutes + ' 分钟 × 每 ' + cfg.watchProbeSeconds + 's 探一次；有回复会投到本会话（' + (target || '?') + '）'
          : '没开成：' + started.why) + ' —'
      }

      const wait = Number(args.wait_seconds ?? 0)
      if (r.ok && Number.isFinite(wait) && wait > 0) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(wait, 600) * 1000))
        const back = await sshRun(p.peer, buildCommand(p, picked.port, 'read ' + session + ' --n 4' + budgetFlags(args)), cfg.timeoutMs)
        tail += '\n\n— 等 ' + wait + 's 后读回 —\n' + (back.out || back.err || '(无输出)')
      }
      return { text: head + (tail ? '\n' + tail : '') }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'intercom_read',
    description: 'Read the latest exchanges on the intercom mailbox session at a peer. ' + PEER_NOTE + ' ' + REPLY_NOTE + ' ' + USAGE + ' Read-only; reading also closes any open watch window (having read = already awake).',
    parameters: {
      local: { type: 'boolean', description: 'Read THIS machine\'s own mailbox instead of a peer\'s. Uses $DSH_HOME/intercom-mailbox.json → that session id → its session jsonl.zstd. Read-only, works offline, no ssh.' },
      peer: peerArg(),
      n: { type: 'number', description: 'How many recent records to pull. Defaults to 6.' },
      session: { type: 'string', description: 'Peer mailbox session id. Defaults to that peer\'s configured intercom mailbox.' },
      max_chars: { type: 'number', description: 'Character budget for the newest reply (default 4000 — one full reply fits). The budget is POSITIONAL, not per record: only the last text message gets it.' },
      max_old: { type: 'number', description: 'Character budget for earlier records (default 300 — enough to scan).' },
    },
    output: OUTPUT,
    isConcurrencySafe: () => true,
    async execute(args) {
      if (args?.local === true) {
        const r = readLocalMailbox({ n: args?.n, maxChars: args?.max_chars, maxOld: args?.max_old })
        if (!r.ok) return { text: '读不到本机信箱：' + r.text }
        stopWatch('已读（intercom_read local）')
        return { text: r.text }
      }
      const p = resolvePeer(cfg, args?.peer)
      const n = Number.isInteger(args.n) && args.n > 0 ? Math.min(args.n, 40) : 6
      const explicit = isExplicitSession(args?.session) ? args.session.trim() : ''
      const mailbox = isMailbox(p) && explicit === ''
      const session = explicit || p.session
      const picked = await pickPort(cfg, p)
      if (picked.port === null) {
        return { text: '读不到：对端 ' + peerLabel(p) + ' 的入口都没通。\n  ' + (picked.tried || []).join('\n  ') }
      }
      const sub = readSub(p, args?.session, n, budgetFlags(args))
      const r = await sshRun(p.peer, buildCommand(p, picked.port, sub), cfg.timeoutMs)
      if (r.ok) stopWatch('已读（intercom_read）')
      return { text: withStampHint((r.ok ? '' : '读失败（exit ' + r.code + '）\n') + ([r.out, r.err].filter(Boolean).join('\n') || '(无输出)')) }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'intercom_watch',
    description: 'Inspect or control the intercom watch window (the on-demand poller that wakes this session when the peer replies). Actions: status (default), arm, disarm. The window is a single slot: arming again replaces the previous one, and status shows which peer it sits on. arm needs a target session; when called from an agent it defaults to the calling session. ' + PEER_NOTE + ' ' + USAGE,
    parameters: {
      action: { type: 'string', description: 'status (default) | arm | disarm' },
      peer: peerArg(),
      minutes: { type: 'number', description: 'arm: window length in minutes. Defaults to the config watchMinutes.' },
      seconds: { type: 'number', description: 'arm: probe interval in seconds. Defaults to the config watchProbeSeconds.' },
      target: { type: 'string', description: 'arm: local session id to wake. Same PTC caveat as intercom_send.watch_target — pass it explicitly.' },
    },
    output: OUTPUT,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const action = String(args.action ?? 'status').trim().toLowerCase()
      // 显式点名就校验：status/disarm 用不到 peer，但静默忽略一个错名，会让调用方以为它在盯着谁。
      // 只在「给了 peer」或 arm 时解析 —— status 不该因为配置里 defaultPeer 写错就查不了。
      const wantPeer = peerGiven(args)
      const p = action === 'arm' || wantPeer ? resolvePeer(cfg, args?.peer) : null
      if (action === 'disarm') { stopWatch('手动关闭'); return { text: '窗口已关。\n' + watchStatus() } }
      if (action === 'arm') {
        const started = startWatch(cfg, p, {
          target: String(args.target ?? '').trim() || exec?.agent?.sessionId,
          mailbox: p.session,
          minutes: Number(args.minutes ?? cfg.watchMinutes),
          seconds: Number(args.seconds ?? cfg.watchProbeSeconds),
        })
        return { text: (started.ok ? '窗口已开。' : '没开成：' + started.why) + '\n' + watchStatus() }
      }
      return { text: watchStatus() }
    },
  }))
}

// 2026-10-25 合体：作为子路径 entry（dsh-channel/intercom）被加载时，
// DSH loader 要求模块暴露 default 对象（见知识库 wv-20261025-002）。
export default { name, inject, Config, apply }
