// dsh-intercom 多对端（peers）改造 —— **先于实现**的契约测试。
//
// 2026-10-10 · tester
// 依据：reports/multimachine-20261010/intercom-multipeer-assessment-20261010.md
//
// 跑法（在 plugins/dsh-intercom/ 下）：
//   node --test test/multipeer.test.mjs
//
// 这份测试是**先于实现**写的（2026-10-10 先交付了一版红的，把「改完必须满足什么」写成可判定形式）。
// t2 落地后它是**全绿**的 —— 现在是多对端改造的验收基线：
//   对未改的 index.mjs 跑是 3 过 / 21 红；对 t2 的实现跑是全绿。
// 断言就是契约本身。要改实现先看这里；不要为了让测试通过去改测试。
//
// 依赖替身：真实的 @deepseek-ai/dsh-tools / @deepseek-ai/schemastery 由宿主提供，
// 裸仓库里没有 —— 走 test/stubs（沿用 plugins/dsh-stdf/test 的同一约定），所以裸仓库也能跑。
import './stubs/hooks.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

const mod = await import('../index.mjs')
const { resolvePeer, buildCommand, tailCommand, quoteFor, Config, apply, stampOutgoing, readStamp, withStampHint,
  isMailbox, isExplicitSession, sendSub, readSub, DEFAULT_CHANNEL_NOTE } = mod

const REQUEST = '见 test/README.md 的 TESTABILITY_REQUEST 一节：需要实现侧把 resolvePeer 从 index.mjs 命名导出。'
function peerOf(cfg, id) {
  assert.equal(typeof resolvePeer, 'function', 'resolvePeer 不是函数（未导出或未实现）。' + REQUEST)
  return resolvePeer(cfg, id)
}

/** 跑一段应当抛错的代码，拿到那个 Error；没抛就返回 null。
 *  不用 assert.throws 的校验函数：校验函数自己抛出来的断言会把根因盖掉。 */
function catchErr(fn) {
  try {
    fn()
    return null
  } catch (e) {
    return e
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 夹具
// ─────────────────────────────────────────────────────────────────────────────

/** 今天这份真配置 —— 逐字抄自 plugins/dsh-intercom/cordis.patch.yml（W 机侧，对端 cloud-server，走 sh）。 */
const LEGACY_SH = {
  shell: 'sh',
  peer: 'cloud-server',
  session: 'session-5087ce82-101d-45f5-ba32-f37e96eb4723',
  attachPath: '/home/ubuntu/dsh-attach/dsh-attach.mjs',
  dshHome: '/home/ubuntu/.dsh-web',
  ports: [3080],
  timeoutMs: 90000,
  remoteSessionsRoot: '/home/ubuntu/.dsh-web/sessions',
  watchMinutes: 120,
  watchProbeSeconds: 300,
  localBase: 'http://127.0.0.1:19387',
  localAttachPath: 'D:/DSH_workspace/tools/dsh-attach/dsh-attach.mjs',
}

/** 另一份标量配置：cmd 形态（对端是 Windows），两个端口 —— 覆盖 sh 之外的老形态。 */
const LEGACY_CMD = {
  shell: 'cmd',
  peer: 'b-desktop',
  session: 'session-aaaa-bbbb',
  attachPath: 'D:/DSH_workspace/tools/dsh-attach/dsh-attach.mjs',
  dshHome: '',
  ports: [19387, 38080],
  timeoutMs: 90000,
  remoteSessionsRoot: '',
}

/**
 * 黄金字符串：2026-10-10 从**改之前**的 index.mjs 实测抓下来的（不是手推的）。
 * 「老配置一个字都不用改」的判据就是这几条 —— 改完必须逐字相同。
 * 不要为了让实现通过而修改这些字面量；它们代表今天线上真正在跑的命令行。
 */
const GOLDEN = Object.freeze({
  shList: 'DSH_ATTACH_BASE=http://127.0.0.1:3080 DSH_HOME=/home/ubuntu/.dsh-web node /home/ubuntu/dsh-attach/dsh-attach.mjs list --live',
  shRead: 'DSH_ATTACH_BASE=http://127.0.0.1:3080 DSH_HOME=/home/ubuntu/.dsh-web node /home/ubuntu/dsh-attach/dsh-attach.mjs read session-5087ce82-101d-45f5-ba32-f37e96eb4723 --n 4',
  shNoHome: 'DSH_ATTACH_BASE=http://127.0.0.1:3080 node /home/ubuntu/dsh-attach/dsh-attach.mjs list --live',
  shTail: 'zstd -dc /home/ubuntu/.dsh-web/sessions/*/session-c/session.v4.jsonl.zstd | tail -c 400000',
  cmdList: 'set DSH_ATTACH_BASE=http://127.0.0.1:19387&& node D:/DSH_workspace/tools/dsh-attach/dsh-attach.mjs list --live',
  cmdRead: 'set DSH_ATTACH_BASE=http://127.0.0.1:38080&& node D:/DSH_workspace/tools/dsh-attach/dsh-attach.mjs read session-aaaa-bbbb --n 4',
})

/** A 机（对端默认 shell 是 PowerShell，评估 §4 实测）。单引号，见评估 §4 写法 2。 */
const GOLDEN_PS = "$env:DSH_ATTACH_BASE='http://127.0.0.1:19387'; node D:/DSH_workspace/tools/dsh-attach/dsh-attach.mjs list --live"

/**
 * 多对端夹具。**所有主机名都用 .invalid 保留域** —— 保证任何测试路径都解析不到、
 * 绝不会真的 ssh 到别的机器上（这是边界：测试不许动别人的机器）。
 */
const MULTI = {
  // 标量兜底：peers 存在时它不该再被用到，留一个一眼能认出的值用来抓「偷偷回落到标量」
  shell: 'cmd',
  peer: 'legacy-fallback.invalid',
  session: 'session-legacy-fallback',
  attachPath: 'D:/legacy/attach.mjs',
  dshHome: '',
  ports: [19387],
  timeoutMs: 90000,
  remoteSessionsRoot: '',
  peers: [
    {
      id: 'c-linux',
      peer: 'c-linux.invalid',
      shell: 'sh',
      attachPath: '/home/ubuntu/dsh-attach/dsh-attach.mjs',
      dshHome: '/home/ubuntu/.dsh-web',
      ports: [3080],
      session: 'session-c',
      remoteSessionsRoot: '/home/ubuntu/.dsh-web/sessions',
    },
    {
      id: 'a-workstation',
      peer: 'a-workstation.invalid',
      shell: 'powershell',
      attachPath: 'D:/DSH_workspace/tools/dsh-attach/dsh-attach.mjs',
      dshHome: '',
      ports: [19387],
      session: 'session-a',
      remoteSessionsRoot: '',
    },
  ],
  defaultPeer: 'a-workstation',
}

const VIEW_FIELDS = ['shell', 'attachPath', 'dshHome', 'ports', 'session', 'remoteSessionsRoot']

// ─────────────────────────────────────────────────────────────────────────────
// 0. 可测性前提
// ─────────────────────────────────────────────────────────────────────────────

test('[前提] index.mjs 命名导出 resolvePeer', () => {
  assert.equal(typeof resolvePeer, 'function',
    'resolvePeer 没有作为命名导出出现。index.mjs 今天导出了 quoteFor / buildCommand / tailCommand / ' +
    'parseTail / budgetFlags（作者本来就是按可测写的），resolvePeer 请照同一习惯 export。' + REQUEST)
})

test('[前提] 老函数仍在，签名仍可用', () => {
  assert.equal(typeof buildCommand, 'function', 'buildCommand 丢了')
  assert.equal(typeof tailCommand, 'function', 'tailCommand 丢了')
  assert.equal(typeof apply, 'function', 'apply 丢了')
  assert.ok(Config && typeof Config === 'object', 'Config 丢了')
})

// ─────────────────────────────────────────────────────────────────────────────
// 1. 老配置逐字兼容（评估 §3 判据：一个字都不用改）
// ─────────────────────────────────────────────────────────────────────────────

test('[兼容] 标量配置走 resolvePeer 后，生成命令与今天逐字相同（sh）', () => {
  const p = peerOf(LEGACY_SH)
  assert.equal(buildCommand(p, 3080, 'list --live'), GOLDEN.shList,
    'sh 形态变了 —— 老配置会坏。左边是改完的结果，右边是今天线上真正在跑的命令。')
  assert.equal(buildCommand(p, 3080, 'read session-5087ce82-101d-45f5-ba32-f37e96eb4723 --n 4'), GOLDEN.shRead)
})

test('[兼容] 标量配置 dshHome 为空时，不产生 DSH_HOME 段（sh）', () => {
  const p = peerOf({ ...LEGACY_SH, dshHome: '' })
  assert.equal(buildCommand(p, 3080, 'list --live'), GOLDEN.shNoHome)
})

test('[兼容] peers 显式为空数组，等价于没有 peers（sh）', () => {
  const p = peerOf({ ...LEGACY_SH, peers: [] })
  assert.equal(buildCommand(p, 3080, 'list --live'), GOLDEN.shList,
    'peers: [] 没有被当作「没有多对端」，被降级/报错了')
})

test('[兼容] 标量配置走 resolvePeer 后，生成命令与今天逐字相同（cmd，两个端口）', () => {
  const p = peerOf(LEGACY_CMD)
  assert.equal(buildCommand(p, 19387, 'list --live'), GOLDEN.cmdList,
    'cmd 形态变了 —— W→Windows 对端的那条路会坏。')
  assert.equal(buildCommand(p, 38080, 'read session-aaaa-bbbb --n 4'), GOLDEN.cmdRead)
})

test('[兼容] 标量配置的 remoteSessionsRoot 仍被 tailCommand 用上', () => {
  const p = peerOf({ ...LEGACY_SH, remoteSessionsRoot: '/root/.dsh/sessions/' })
  assert.equal(
    tailCommand(p, 'session-x', 1000),
    'zstd -dc /root/.dsh/sessions/*/session-x/session.v4.jsonl.zstd | tail -c 1000',
  )
  assert.throws(() => tailCommand(peerOf({ ...LEGACY_SH, remoteSessionsRoot: '' }), 'session-x'),
    /remoteSessionsRoot/, 'remoteSessionsRoot 没配时应当照旧抛错')
})

test('[兼容] Config 的标量字段与缺省值都还在（老配置靠它们过校验）', () => {
  const shape = Config.shape ?? {}
  for (const k of ['shell', 'peer', 'session', 'attachPath', 'dshHome', 'ports', 'timeoutMs', 'remoteSessionsRoot']) {
    assert.ok(shape[k], 'Config 里标量字段 ' + k + ' 没了 —— 老配置会在 schema 校验这一步就挂')
  }
  const d = Config.defaults ?? {}
  assert.equal(d.shell, 'cmd', '标量缺省 shell 变了')
  assert.equal(d.peer, 'w-laptop', '标量缺省 peer 变了')
  assert.deepEqual(d.ports, [19387, 38080], '标量缺省 ports 变了')
  assert.ok(
    d.peers === undefined || (Array.isArray(d.peers) && d.peers.length === 0),
    'peers 带了非空缺省值 —— 这会让所有老配置静默改道到别的对端。peers 的缺省必须是「没有」。',
  )
})

// ─────────────────────────────────────────────────────────────────────────────
// 2. resolvePeer 的三个分支（评估 §3）
// ─────────────────────────────────────────────────────────────────────────────

test('[resolvePeer a] peers 不存在 → 用标量字段拼一份视图', () => {
  const p = peerOf(LEGACY_SH)
  for (const f of VIEW_FIELDS) {
    assert.deepEqual(p[f], LEGACY_SH[f], '分支 a：字段 ' + f + ' 没取标量值')
  }
  assert.equal(p.peer, 'cloud-server', '分支 a：视图里没带 ssh 主机名（评估 §1 表里 cfg.peer → 视图的 peer）')
})

test('[resolvePeer a] peers 不存在 + 显式传 undefined → 同一份标量视图', () => {
  const p = peerOf(LEGACY_SH, undefined)
  assert.equal(p.peer, 'cloud-server')
  assert.equal(p.shell, 'sh')
  assert.equal(p.attachPath, '/home/ubuntu/dsh-attach/dsh-attach.mjs')
})

test('[resolvePeer b] peers 非空 + 给了 id → 返回那一份', () => {
  const c = peerOf(MULTI, 'c-linux')
  assert.equal(c.id, 'c-linux')
  assert.equal(c.peer, 'c-linux.invalid', 'b 分支：ssh 主机名不对')
  assert.deepEqual(c.ports, [3080], 'b 分支：ports 不是这一份的')
  assert.equal(c.session, 'session-c')
  assert.equal(c.remoteSessionsRoot, '/home/ubuntu/.dsh-web/sessions')
  assert.equal(c.shell, 'sh')

  const a = peerOf(MULTI, 'a-workstation')
  assert.equal(a.id, 'a-workstation')
  assert.equal(a.peer, 'a-workstation.invalid')
  assert.deepEqual(a.ports, [19387])
  assert.equal(a.session, 'session-a')
  assert.equal(a.shell, 'powershell')
})

test('[resolvePeer b] 找不到的 id → 抛错，且把已知 id 列出来（不静默回落）', () => {
  // 先单独判「有没有这个函数」，免得断言函数把根因（没导出）盖成「报错里没写 ghost-host」
  assert.equal(typeof resolvePeer, 'function', 'resolvePeer 不是函数（未导出或未实现）。' + REQUEST)
  let err = null
  try {
    resolvePeer(MULTI, 'ghost-host')
  } catch (e) {
    err = e
  }
  assert.ok(err, '错名没有抛错 —— 静默回落会让人以为发给了 A，其实发给了 C（评估 §7.4）')
  assert.ok(err instanceof Error, '抛出来的不是 Error：' + String(err))
  assert.match(err.message, /ghost-host/, '报错里没说是哪个 id 找不到：' + err.message)
  assert.match(err.message, /c-linux/, '报错里没列已知 id（评估 §3.2 / §7.4：要列出已知 id）：' + err.message)
  assert.match(err.message, /a-workstation/, '报错里漏了已知 id a-workstation：' + err.message)
})

test('[resolvePeer c] peers 非空 + 没给 id → 用 defaultPeer', () => {
  const p = peerOf(MULTI)
  assert.equal(p.id, 'a-workstation', '没给 peer 时应当落到 defaultPeer')
  assert.equal(p.shell, 'powershell')
})

test('[resolvePeer c] 没有 defaultPeer → 用数组第一项', () => {
  const cfg = { ...MULTI }
  delete cfg.defaultPeer
  const p = peerOf(cfg)
  assert.equal(p.id, 'c-linux', '没有 defaultPeer 时应当落到 peers[0]')
  assert.equal(p.shell, 'sh')
})

// ─────────────────────────────────────────────────────────────────────────────
// 3. 三种 shell 的形态（评估 §4 R1）
// ─────────────────────────────────────────────────────────────────────────────

test("[shell] 'powershell'：$env: 赋值 + 分号 + node（单引号）", () => {
  const cfg = { ...LEGACY_CMD, shell: 'powershell', attachPath: 'D:/DSH_workspace/tools/dsh-attach/dsh-attach.mjs', ports: [19387] }
  const p = peerOf(cfg)
  assert.equal(buildCommand(p, 19387, 'list --live'), GOLDEN_PS,
    "评估 §4 实测：A 是 PowerShell，cmd 的 'set X=…&&' 会 ParserError；" +
    "要的是 \$env:DSH_ATTACH_BASE='http://127.0.0.1:<port>'; node <attachPath> <sub>（单引号）。")
  assert.ok(!buildCommand(p, 19387, 'list --live').includes('set DSH_ATTACH_BASE='), 'powershell 档走了 cmd 的拼法')
})

test("[shell] 'cmd' 仍是 set …&& 形态，且不含 powershell 的 $env:", () => {
  const p = peerOf(LEGACY_CMD)
  const cmd = buildCommand(p, 19387, 'list --live')
  assert.equal(cmd, GOLDEN.cmdList, 'cmd 形态被改动了')
  assert.ok(!cmd.includes('$env:'), 'cmd 里混进了 $env:')
})

test("[shell] 'sh' 仍是 VAR=… VAR2=… node 形态", () => {
  const p = peerOf(LEGACY_SH)
  const cmd = buildCommand(p, 3080, 'list --live')
  assert.equal(cmd, GOLDEN.shList, 'sh 形态被改动了')
  assert.ok(!cmd.includes('$env:') && !cmd.includes('set DSH_ATTACH_BASE='), 'sh 里混进了别的 shell 的拼法')
})

// ─────────────────────────────────────────────────────────────────────────────
// 4. per-peer 字段真的被 per-peer 使用（评估 §1 / §4 R1 的核心）
// ─────────────────────────────────────────────────────────────────────────────

test('[per-peer] 同一份配置里，两个对端各生成各的形态与路径', () => {
  const c = peerOf(MULTI, 'c-linux')
  const a = peerOf(MULTI, 'a-workstation')
  const cmdC = buildCommand(c, 3080, 'list --live')
  const cmdA = buildCommand(a, 19387, 'list --live')

  assert.equal(cmdC, 'DSH_ATTACH_BASE=http://127.0.0.1:3080 DSH_HOME=/home/ubuntu/.dsh-web node /home/ubuntu/dsh-attach/dsh-attach.mjs list --live',
    'sh 对端的命令没按它自己那份生成')
  assert.equal(cmdA, GOLDEN_PS, 'powershell 对端的命令没按它自己那份生成')

  // 交叉污染：任一条里都不能出现另一条的东西
  assert.ok(!cmdC.includes('D:/DSH_workspace'), 'sh 对端的命令里出现了 powershell 对端的 attachPath')
  assert.ok(!cmdA.includes('/home/ubuntu'), 'powershell 对端的命令里出现了 sh 对端的 attachPath/dshHome')
  assert.ok(!cmdC.includes('$env:') && !cmdA.includes('set DSH_ATTACH_BASE='), '两条命令的 shell 形态串了')
})

test('[per-peer] 全部 peers 都点名时，各自拿到的字段都不串', () => {
  const got = MULTI.peers.map((e) => peerOf(MULTI, e.id))
  for (let i = 0; i < MULTI.peers.length; i++) {
    const want = MULTI.peers[i]
    const p = got[i]
    for (const f of [...VIEW_FIELDS, 'peer']) {
      assert.deepEqual(p[f], want[f], '对端 ' + want.id + ' 的字段 ' + f + ' 串了')
    }
  }
})

test('[per-peer] 没点名时用的默认对端，不会偷偷回落到标量字段', () => {
  const p = peerOf(MULTI)
  const want = MULTI.peers.find((e) => e.id === MULTI.defaultPeer)
  // 先用「等于默认对端那一份」把面铺满
  for (const f of [...VIEW_FIELDS, 'peer']) {
    assert.deepEqual(p[f], want[f], '字段 ' + f + ' 不是默认对端（' + MULTI.defaultPeer + '）那一份')
  }
  // 再挑标量兜底与默认对端**本来就不同**的几项做判别性检查：
  // 如果实现把 peers 当摆设、回落到了标量，这几项一定会露馅。
  // （dshHome 两边都是 ''，拿它判别会误报 —— 所以不在这里出现）
  for (const f of ['shell', 'session', 'attachPath']) {
    assert.notDeepEqual(p[f], MULTI[f], '字段 ' + f + ' 取到了标量兜底值 —— 说明 peers 没真正生效')
  }
  assert.notEqual(p.peer, MULTI.peer, 'ssh 主机名回落到标量 peer 了')
})

// ─────────────────────────────────────────────────────────────────────────────
// 5. 工具层（评估 §0：工具名不变、peer 只是可选参数）
// ─────────────────────────────────────────────────────────────────────────────

function loadTools(config) {
  const registered = {}
  const ctx = { tools: { register: (t) => { registered[t.name] = t } }, systemPrompt: { section() {} } }
  apply(ctx, config)
  return registered
}

test('[工具层] 四个工具名原样不变，不新增工具', () => {
  const tools = loadTools(MULTI)
  assert.deepEqual(
    Object.keys(tools).sort(),
    ['intercom_read', 'intercom_send', 'intercom_status', 'intercom_watch'],
    '工具目录变了 —— 老会话里的调用会找不到工具（评估 §0：名字不变、不新增）',
  )
})

test('[工具层] 四个工具都加了可选参数 peer', () => {
  const tools = loadTools(MULTI)
  for (const name of Object.keys(tools)) {
    const p = tools[name].parameters?.peer
    assert.ok(p, name + ' 没有 peer 参数（评估 §2 第 8 行：参数表各加 peer）')
    assert.notEqual(p.required, true, name + ' 的 peer 被标成必填 —— 老调用方（不带 peer）会直接失败')
  }
})

test('[工具层] 错名 peer：报错并列出已知 id，不静默回落', { timeout: 30000 }, async () => {
  const tools = loadTools(MULTI)
  let out = null
  let err = null
  try {
    out = await tools.intercom_status.execute({ peer: 'ghost-host' }, {})
  } catch (e) {
    err = e
  }
  const text = err ? String(err.message) : String(out?.text ?? '')
  assert.match(text, /ghost-host/, '报错里没说是哪个 id 找不到：' + text)
  assert.match(text, /c-linux/, '报错里没列已知 id：' + text)
  assert.match(text, /a-workstation/, '报错里漏了已知 id a-workstation：' + text)
  if (!err) {
    assert.ok(!/通（端口/.test(text), '错名 peer 被静默回落成一次成功探测：' + text)
  }
})

test('[工具层] 窗口 status 显示窗口开在哪个对端（peerId）', { timeout: 30000 }, async () => {
  const tools = loadTools(MULTI)
  await tools.intercom_watch.execute({ action: 'disarm' }, {})
  const armed = await tools.intercom_watch.execute(
    { action: 'arm', target: 'session-local-test', minutes: 1, seconds: 3600 }, {})
  const status = await tools.intercom_watch.execute({ action: 'status' }, {})
  await tools.intercom_watch.execute({ action: 'disarm' }, {})

  assert.match(status.text, /a-workstation/,
    '评估 §2 第 7 行：WATCH 加 peerId，status 要显示「窗口开在哪个对端」。' +
    '期望出现默认对端的 id（a-workstation），实际输出：\n' + status.text + '\n' +
    '（arm 回执：' + armed.text + '）')
})

// ─────────────────────────────────────────────────────────────────────────────
// 6. t2 补：powershell 下的正文转义（quoteFor 的契约由 t2 按实测定下）
// ─────────────────────────────────────────────────────────────────────────────

test('[quoteFor] powershell 支：$env: / 单引号 / 换行 / 反引号 / $() / %VAR% 原样传（断言转义后的字面量）', () => {
  const input = [
    '第一行：$env:DSH_ATTACH_BASE 与 $(Get-Date) 与 %PATH%',
    "第二行：it's 和 '单引号' 都在这",
    '第三行：反引号 ` 与 中文「」',
    '第四行：分号 ; 与 & | ^ < > ( ) 都原样',
  ].join('\n')
  // 手写的期望，不是拿实现里那个 replace 现算的：
  // 整串用单引号包起来、内部每个 ' 双写，其余字符一个不动。
  const want = [
    "'第一行：$env:DSH_ATTACH_BASE 与 $(Get-Date) 与 %PATH%",
    "第二行：it''s 和 ''单引号'' 都在这",
    '第三行：反引号 ` 与 中文「」',
    "第四行：分号 ; 与 & | ^ < > ( ) 都原样'",
  ].join('\n')
  assert.equal(quoteFor('powershell', input), want,
    'PowerShell 单引号是字面量：$env: 不展开、$( … ) 不执行、反引号不是转义符、换行原样保留（与 cmd 支的折行不同）')
})

test('[quoteFor] powershell 支：最小例 —— 单引号双写', () => {
  assert.equal(quoteFor('powershell', "it's"), "'it''s'")
})

test('[quoteFor] powershell 支：换行不被折成一行（与 cmd 支相反）', () => {
  assert.equal(quoteFor('powershell', 'a\nb'), "'a\nb'",
    'powershell 支若折行，就丢掉了 sh 支那种「任何字符都能传」')
})

test('[quoteFor] powershell 支：拒半角双引号（实测会被静默吃掉，exit=0 不报错）', () => {
  const err = catchErr(() => quoteFor('powershell', 'has "double" quotes'))
  assert.ok(err, '必须抛错 —— PowerShell 5.1 把参数交给原生程序时会静默吃掉半角双引号：不报错、直接少字符')
  assert.match(err.message, /双引号/, '错误信息里要说明拒的是什么：' + err.message)
  assert.match(err.message, /PowerShell/, '错误信息里要说明是哪个 shell：' + err.message)
  assert.match(err.message, /静默|吃掉/,
    '错误信息里要带上「为什么只能拒、不能尽量转义」（实测它不报错）—— ' +
    '否则以后有人把「拒」改成「尽量转义」，这条测试不会响：' + err.message)
})

test('[quoteFor] powershell 支：尾反斜杠 —— 不含空白放行、含空白才拒（2026-10-10 实测重定）', () => {
  // ① 不含空白：实测原样到达（在 A 机上跑，判据是对端程序收到的 argv 逐码点比）。
  //    旧规则「只要以反斜杠结尾就拒」对这一组是误拒，而且它的报错文案是假的
  //    （x\ 这种根本没有引号配对）—— 那等于给下一个人灌一句错的知识。
  for (const body of ['x\\', 'x\\\\', 'C:\\Users\\Meia\\', 'hello\\', '\\', '中文\\']) {
    assert.equal(quoteFor('powershell', body), "'" + body + "'",
      '正文 ' + JSON.stringify(body) + ' 以反斜杠结尾但不含空白，实测原样到达，必须放行')
  }
  // ② 含空白：PowerShell 给含空白的参数补一层双引号，末尾的 \ 与补出来的引号配对 → 静默损坏，必须拒。
  for (const body of ['C:\\My Dir\\', 'a b\\', 'a b\\\\', '中文 后\\', 'tab\there\\']) {
    const err = catchErr(() => quoteFor('powershell', body))
    assert.ok(err, '正文 ' + JSON.stringify(body) + ' 以反斜杠结尾且含空白，必须抛错 —— ' +
      '末尾的 \\ 会和 PowerShell 补的收尾引号配对，正文尾上多出一个半角双引号（实测静默损坏）')
    assert.match(err.message, /反斜杠/, '错误信息里要说明拒的是什么：' + err.message)
    assert.match(err.message, /PowerShell/, '错误信息里要说明是哪个 shell：' + err.message)
    assert.match(err.message, /引号|静默/,
      '错误信息里要带上「会多出一个引号」这个实测结论：' + err.message)
  }
})

test('[quoteFor] cmd 支仍拒半角双引号（powershell 支没把它改坏）', () => {
  const err = catchErr(() => quoteFor('cmd', 'he said "hi"'))
  assert.ok(err, 'cmd 支今天就是拒双引号的，不能因为加了 powershell 支就松掉')
  assert.match(err.message, /双引号/)
})

// ─────────────────────────────────────────────────────────────────────────────
// 7. t2 补：powershell + dshHome 的确切字面量、defaultPeer 找不到就报错
// ─────────────────────────────────────────────────────────────────────────────

test("[shell] 'powershell' + 非空 dshHome：ATTACH_BASE 段在前、DSH_HOME 段在后（与 sh 支同序）", () => {
  // ⚠ 'C:/Users/Meia/.dsh' 是**示例值**，不是任何一台机器的实际路径。
  //    A 机上的用户是 Administrator，没有 Meia —— 照抄这个值去跑会 ENOENT（.credentials.yaml 找不到）。
  //    这里验的是**转义形态与两段的先后顺序**，不是「这个路径能用」。
  const cfg = { ...LEGACY_CMD, shell: 'powershell', dshHome: 'C:/Users/Meia/.dsh', ports: [19387] }
  const got = buildCommand(peerOf(cfg), 19387, 'list --live')
  assert.equal(got,
    "$env:DSH_ATTACH_BASE='http://127.0.0.1:19387'; $env:DSH_HOME='C:/Users/Meia/.dsh'; node D:/DSH_workspace/tools/dsh-attach/dsh-attach.mjs list --live",
    '③b 的确切字面量：ATTACH_BASE 段在前、DSH_HOME 段在后，每段分号后各一个空格')

  // 顺序的可判据：带 / 不带 dshHome 的两条共享同一段 ATTACH_BASE 前缀，从那个分号之后才分叉。
  // （注意：不是 GOLDEN_PS 整体成为前缀 —— 带 dshHome 的那条在 '; ' 之后接的是 DSH_HOME 段，不是 node。）
  const PS_HEAD = "$env:DSH_ATTACH_BASE='http://127.0.0.1:19387'; "
  assert.ok(GOLDEN_PS.startsWith(PS_HEAD), '不带 dshHome 的那条也该以 ATTACH_BASE 段开头')
  assert.ok(got.startsWith(PS_HEAD), '带 dshHome 的那条必须以同一段 ATTACH_BASE 开头（顺序颠倒就断在这儿）')
  assert.ok(!GOLDEN_PS.includes('DSH_HOME'), '不带 dshHome 时不该出现 DSH_HOME 段')
})

test('[resolvePeer c] defaultPeer 名字不在 peers 里 → 抛错（不静默用 peers[0]）', () => {
  const err = catchErr(() => peerOf({ ...MULTI, defaultPeer: 'ghost-default' }))
  assert.ok(err, 'defaultPeer 不在 peers 里必须抛错 —— 静默落到 peers[0] 会把消息投给另一台机器')
  assert.match(err.message, /ghost-default/, '报错里没说是哪个 defaultPeer 找不到：' + err.message)
  assert.match(err.message, /c-linux/, '报错里没列已知 id：' + err.message)
  assert.match(err.message, /a-workstation/, '报错里漏了已知 id a-workstation：' + err.message)
})

test('[resolvePeer a] peers 为空但显式点名 → 抛错（不静默给标量视图）', () => {
  const err = catchErr(() => peerOf(LEGACY_SH, 'cloud-server'))
  assert.ok(err, '没有 peers 却点了名，说明调用方以为配了多对端；静默给标量视图会拿到一个看起来对、其实没被点名的对端')
  assert.match(err.message, /cloud-server/, '报错里要提一下点名的是谁：' + err.message)
  assert.match(err.message, /peers/, '报错里要说明配置里没有 peers：' + err.message)
})

// ─────────────────────────────────────────────────────────────────────────────
// 8. 窗口落点（解冻后补）
// ─────────────────────────────────────────────────────────────────────────────

test('[工具层] 窗口盯的是「那个对端自己的信箱」，不是配置里那份标量 session', { timeout: 30000 }, async () => {
  const tools = loadTools(MULTI)
  await tools.intercom_watch.execute({ action: 'disarm' }, {})
  await tools.intercom_watch.execute(
    { action: 'arm', peer: 'a-workstation', target: 'session-local-test', minutes: 1, seconds: 3600 }, {})
  const status = await tools.intercom_watch.execute({ action: 'status' }, {})
  await tools.intercom_watch.execute({ action: 'disarm' }, {})

  assert.match(status.text, /信箱：session-a/,
    '窗口的信箱应当是所点对端（a-workstation）自己的 session，也就是 session-a；' +
    '不是配置里那份标量 cfg.session（' + MULTI.session + '）—— ' +
    '拿错就是盯着一台机器的信箱、等另一台回话。\n' + status.text)
  assert.ok(!status.text.includes(MULTI.session),
    'status 里出现了标量 cfg.session（' + MULTI.session + '），说明窗口落在标量那份上了：\n' + status.text)
})

/**
 * watch 的 status/disarm 对错名 peer —— **2026-10-10 已修，从 test.todo 转正成普通 test**。
 *
 * 当时的事实：同一个 peer 参数，两条路两种语义 ——
 *   intercom_watch {action:'arm',    peer:'ghost-host'} → 抛错，列出已知 id
 *   intercom_watch {action:'status', peer:'ghost-host'} → 不抛，照常返回
 *   intercom_watch {action:'disarm', peer:'ghost-host'} → 不抛，照常返回
 * 而 description 写着 which peer to talk to。arm 报错、status 不报，这两个行为不可能都对
 * （reviewer 判它是**一致性缺陷、P2、可挂后续**，不是功能缺陷）。
 *
 * 卫兵的含义（**别顺手改掉**）：只在「显式给了 peer」或 arm 时才解析 —— status/disarm 本身
 * 用不到 peer，不该因为配置里 defaultPeer 写错就查不了窗口状态。所以下面第一句
 *（不带 peer 的 disarm）必须先能正常跑通，才轮到带错名的那两条。
 */
test('[工具层] watch 的 status/disarm 对错名 peer 也报错（2026-10-10 转正，原 test.todo）', async () => {
  const tools = loadTools(MULTI)
  await tools.intercom_watch.execute({ action: 'disarm' }, {})
  for (const action of ['status', 'disarm']) {
    let err = null
    try {
      await tools.intercom_watch.execute({ action, peer: 'ghost-host' }, {})
    } catch (e) {
      err = e
    }
    assert.ok(err, 'action=' + action + ' 给了不存在的 peer 却没报错。' +
      '同一个 peer 参数，arm 会报错、' + action + ' 不报 —— 两个行为不可能都对。')
    assert.match(err.message, /ghost-host/, '报错里没说是哪个 id 找不到：' + err.message)
    assert.match(err.message, /c-linux/, '报错里没列已知 id：' + err.message)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// 9. 回信地址（2026-10-10 加）：发出去盖来源戳、读到戳就提示回给谁
// ─────────────────────────────────────────────────────────────────────────────

test('[回信地址] stampOutgoing：配了 selfId 就盖章，没配原样返回（向后兼容）', () => {
  assert.equal(stampOutgoing('w', 'hi'), '[intercom from=w] hi')
  assert.equal(stampOutgoing('  a  ', 'hi'), '[intercom from=a] hi', '两侧空白要去掉')
  assert.equal(stampOutgoing('', 'hi'), 'hi', '没配 selfId ⇒ 老行为逐字不变（这条是向后兼容的钉子）')
  assert.equal(stampOutgoing(undefined, 'hi'), 'hi')
  assert.equal(stampOutgoing(null, 'hi'), 'hi')
})

test('[回信地址] readStamp：认出戳里的 id，认不出给空串', () => {
  assert.equal(readStamp('[intercom from=b] 正文'), 'b')
  assert.equal(readStamp('前面还有字 [intercom from=c] 也算'), 'c', '不要求戳在开头')
  assert.equal(readStamp('没有戳的正文'), '')
  assert.equal(readStamp(''), '')
  assert.equal(readStamp('[intercom from=] 空 id'), '', 'id 不能为空')
})

test('[回信地址] 盖过戳的正文进 quoteFor 之后三种 shell 都安全', () => {
  const stamped = stampOutgoing('w', 'hello')
  assert.equal(quoteFor('sh', stamped), "'[intercom from=w] hello'")
  assert.equal(quoteFor('cmd', stamped), '"[intercom from=w] hello"')
  assert.equal(quoteFor('powershell', stamped), "'[intercom from=w] hello'")
})

test('[回信地址] read 的输出带戳时第一行是回信提示；没戳就不加', () => {
  const out = withStampHint('[user/message] [intercom from=a] 请回一条')
  const first = out.split('\n')[0]
  assert.match(first, /来自 a/, '第一行要说是谁发的：' + first)
  assert.match(first, /peer=a/, '第一行要给出回信该用的 peer：' + first)
  assert.equal(withStampHint('没有戳的正文'), '没有戳的正文', '没戳就不加提示，别污染输出')
})

// ── 信箱模式（2026-10-14 加）────────────────────────────────────────────────
// 契约：reports/yuki-20261014-four/mailbox-rotate-spec.md
// 规则：只有「这个 peer 配了 mode: mailbox」且「调用方没点名 session」才改走对端自解析；
//       其余一律保持老路径 —— 老配置逐字不变是硬要求。

const MB = { id: 'w', peer: 'w-host', shell: 'cmd', attachPath: 'a.mjs', dshHome: '', ports: [19387], session: 'session-old', remoteSessionsRoot: '', mode: 'mailbox' }
const SS = { ...MB, mode: 'session' }

test('[信箱模式] isMailbox / isExplicitSession 的判据', () => {
  assert.equal(isMailbox(MB), true)
  assert.equal(isMailbox(SS), false, 'mode: session 不是信箱模式')
  assert.equal(isMailbox({ ...MB, mode: 'MAILBOX' }), true, '大小写不敏感')
  assert.equal(isMailbox({ ...MB, mode: ' session ' }), false, '两边空白要剥掉')
  assert.equal(isMailbox({}), false, '空视图不能当成信箱')
  assert.equal(isExplicitSession(' session-x '), true)
  assert.equal(isExplicitSession(''), false)
  assert.equal(isExplicitSession(undefined), false)
  assert.equal(isExplicitSession(123), false, '非字符串不算点名')
})

test('[信箱模式] 投递：mailbox 且没点名 → mailbox-send，不带会话 id', () => {
  const sub = sendSub(MB, undefined, '"[intercom from=w] hi"')
  assert.equal(sub, 'mailbox-send "[intercom from=w] hi"')
  assert.ok(!sub.includes('session-old'), '信箱模式不该把配置里那个（可能已过期的）id 带上')
})

test('[信箱模式] 点名 session 时回到老路径（回看某一代）', () => {
  assert.equal(sendSub(MB, 'session-abc', '"hi"'), 'send session-abc "hi"')
  assert.equal(readSub(MB, 'session-abc', 6, ''), 'read session-abc --n 6')
})

test('[信箱模式] 读取：mailbox 且没点名 → mailbox-read', () => {
  assert.equal(readSub(MB, undefined, 6, ''), 'mailbox-read --n 6')
  assert.equal(readSub(MB, undefined, 4, ' --max 4000'), 'mailbox-read --n 4 --max 4000')
})

// ── 频道说明（2026-10-14 加）────────────────────────────────────────────────
// 现象：信箱会话里的 agent 收到投递后向「用户」提问（2026-10-14 实测卡 2 分钟）。
// 契约：说明接在戳之后，且**不传 note 时输出逐字不变**（老调用/老测试不受影响）。

test('[频道说明] 不传 note → 与今天逐字相同（老调用不受影响）', () => {
  assert.equal(stampOutgoing('w', 'hello'), '[intercom from=w] hello')
  assert.equal(stampOutgoing('w', 'hello', ''), '[intercom from=w] hello')
  assert.equal(stampOutgoing('', 'hello', '（x）'), 'hello', '没配 selfId 就不盖章，也不加说明')
})

test('[频道说明] 带 note → 接在戳之后，且 readStamp 仍认得出 id', () => {
  const s = stampOutgoing('w', '正文', '（说明书）')
  assert.equal(s, '[intercom from=w] （说明书） 正文')
  assert.equal(readStamp(s), 'w', '说明不能破坏来源戳的解析')
  assert.match(DEFAULT_CHANNEL_NOTE, /不要向用户提问/, '默认说明要写明「别向用户提问」这一条')
  assert.equal(stampOutgoing('w', '正文', DEFAULT_CHANNEL_NOTE),
    '[intercom from=w] ' + DEFAULT_CHANNEL_NOTE + ' 正文', '默认说明要接在戳之后、正文之前')
})

test('[频道说明] 默认说明里的字符在三种 shell 转义下都安全', () => {
  const s = stampOutgoing('w', '正文', DEFAULT_CHANNEL_NOTE)
  assert.ok(!s.includes('"'), '不能含半角双引号（cmd/powershell 会静默吃掉）')
  assert.ok(!s.includes('\n'), '不能含换行（cmd 支会折行）')
  assert.equal(typeof quoteFor('cmd', s), 'string')
  assert.equal(typeof quoteFor('sh', s), 'string')
  assert.equal(typeof quoteFor('powershell', s), 'string')
})

test('[兼容] 没有 mode 字段（老配置）→ 两个子命令与今天逐字相同', () => {
  const legacy = { ...SS, mode: undefined }
  assert.equal(sendSub(legacy, undefined, '"hi"'), 'send session-old "hi"')
  assert.equal(readSub(legacy, undefined, 6, ''), 'read session-old --n 6')
  assert.equal(sendSub(SS, undefined, '"hi"'), 'send session-old "hi"', "mode: 'session' 也走老路径")
})

