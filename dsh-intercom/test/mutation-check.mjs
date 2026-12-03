#!/usr/bin/env node
// mutation-check —— 「这套断言还咬得住吗」的工具化。
//
//   跑法：node test/mutation-check.mjs        （在 plugins/dsh-intercom/ 下）
//
// 它回答的不是「测试过了没有」，而是「**实现退化时，这些断言会不会响**」。
// 全绿的测试如果咬不住，等于没有。每次改 index.mjs 都该重跑一遍这个。
//
// 做法：把 index.mjs 里若干处守卫逐个改坏（"变异体"），每改一处跑一遍整套测试，
//       断言「红了的测试集合」与**声明的期望集合**完全一致。
//
// 三条硬规则 —— 缺任何一条，这个工具自己就会变成「判据看起来在工作」：
//   ① 基线必须先绿。变异之前先跑一遍未改的 index.mjs；不是「0 红」就立刻失败退出。
//      否则实现本来就坏着时，N 个变异体「全红」会被读成「断言全咬住了」——那是虚假的信心。
//   ② 恰好相等。实际红的集合必须与期望集合**完全相同**；多咬一条、少咬一条都算失败。
//      （「有测试响了」≠「对的那颗牙咬了」。）
//   ③ 对不上源码就大声失败。每个变异体按源码文本匹配打下；匹配次数 ≠ 1 就报出来并退出，
//      **绝不静默跳过** —— 跳过等于判据悄悄失效。期望里的测试名若在基线里不存在，同样报错。
//
// 结果来源用 TAP（--test-reporter=tap），不用默认那份给人看的：
//   · 默认 reporter 把每个失败打两遍（inline ✖ + 末尾 "failing tests:" 小节），
//     拿它做「集合相等」会因为重复计数而假失败；TAP 一条失败一行。
//   · --test-reporter=json **不是** Node 内置 reporter —— 会被当成包名 import，
//     exit=7 且 stdout 全空（实测），在自动化里极容易被读成「测试全挂了」。
//
// 变异体副本与判据钩子都写在系统临时目录，跑完（含失败）一定清理；不往 test/ 里落常驻文件。
// 本文件名不是 *.test.mjs，所以 node --test 的默认发现看不到它 —— 它是元测试，要显式叫。

import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import os from 'node:os'

// 被 node --test 当测试文件加载时 → 跳过。
// 实测：Node 的测试发现会把 **test/ 目录下的所有 .mjs** 都当测试文件 ——
// 文件名避开 *.test.mjs **并不够**（裸 node --test 会把本文件、乃至 test/stubs/*.mjs 一起跑）。
// 本文件是元测试，必须显式叫；这里只留一句可见的说明，不把门禁弄红。
if (process.env.NODE_TEST_CONTEXT) {
  console.error('[mutation-check] 这次是被 node --test 当测试文件加载的 —— 已跳过。' +
    '本文件是元测试，要显式跑：node test/mutation-check.mjs')
  process.exit(0)
}

const HERE = dirname(fileURLToPath(import.meta.url))
const PLUGIN = dirname(HERE)
const SRC = join(PLUGIN, 'index.mjs')
const TEST_REL = 'test/multipeer.test.mjs'

/** 系统临时目录。四个来源都拿不到就大声失败 —— 不猜、不往仓库里写。 */
function tempRoot() {
  for (const c of [process.env.TEMP, process.env.TMP, process.env.TMPDIR, os.tmpdir()]) {
    if (c && isAbsolute(c)) return c
  }
  throw new Error('找不到可写的系统临时目录（TEMP / TMP / TMPDIR 都为空）')
}

// ── 变异体集 ─────────────────────────────────────────────────────────────────
// from / to 用 String.raw 写，反斜杠就是字面反斜杠（这些片段里有正则，普通模板串会吃掉一层）。
// expect = 声明「这一改坏，**恰好**该红的测试名」。空数组 = 明知它没有断言保护，显式列出来，
//          不许让它安静地混过去。
const MUTANTS = [
  {
    id: 'M1',
    what: 'psQuote 去掉「拒尾反斜杠 + 空白」守卫',
    from: String.raw`  if (/\\+$/.test(t) && /[\s\u001c-\u001f\u0085]/.test(t)) {
    throw new Error('正文以反斜杠结尾、且含空白；对端 shell 是 PowerShell 只给含空白的参数补一层双引号，末尾这个 \\ 会和补出来的收尾引号配对，变成多一个半角双引号（实测静默损坏）。去掉结尾的反斜杠再发。')
  }
`,
    to: '',
    expect: ['[quoteFor] powershell 支：尾反斜杠 —— 不含空白放行、含空白才拒（2026-10-10 实测重定）'],
  },
  {
    id: 'M1b',
    what: 'psQuote 把尾反斜杠规则还原成「只看结尾、不看空白」的宽规则（2026-10-10 改窄之前那条）',
    from: String.raw`  if (/\\+$/.test(t) && /[\s\u001c-\u001f\u0085]/.test(t)) {`,
    to: String.raw`  if (/\\+$/.test(t)) {`,
    expect: ['[quoteFor] powershell 支：尾反斜杠 —— 不含空白放行、含空白才拒（2026-10-10 实测重定）'],
  },
  {
    id: 'M2',
    what: 'psQuote 去掉「拒半角双引号」守卫',
    from: String.raw`  if (t.includes('"')) {
    throw new Error('文本里有半角双引号；对端 shell 是 PowerShell，双引号在它把参数交给原生程序时会被静默吃掉（实测不报错、直接少字符）。改用「」或者去掉再发。')
  }
`,
    to: '',
    expect: ['[quoteFor] powershell 支：拒半角双引号（实测会被静默吃掉，exit=0 不报错）'],
  },
  {
    id: 'M3',
    what: 'buildCommand：把 DSH_HOME 段挪到 ATTACH_BASE 段前面',
    from: String.raw`    const env = ['$env:DSH_ATTACH_BASE=' + psLiteral(base)]
    if (home !== '') env.push('$env:DSH_HOME=' + psLiteral(home))`,
    to: String.raw`    const env = []
    if (home !== '') env.push('$env:DSH_HOME=' + psLiteral(home))
    env.push('$env:DSH_ATTACH_BASE=' + psLiteral(base))`,
    expect: ["[shell] 'powershell' + 非空 dshHome：ATTACH_BASE 段在前、DSH_HOME 段在后（与 sh 支同序）"],
  },
  {
    id: 'M4',
    what: "psLiteral：单引号不再双写（'' → '）",
    from: String.raw`.replace(/'/g, "''")`,
    to: String.raw`.replace(/'/g, "'")`,
    expect: [
      '[quoteFor] powershell 支：$env: / 单引号 / 换行 / 反引号 / $() / %VAR% 原样传（断言转义后的字面量）',
      '[quoteFor] powershell 支：最小例 —— 单引号双写',
    ],
  },
  {
    id: 'M5',
    what: 'resolvePeer：defaultPeer 找不到时静默用 peers[0]',
    from: String.raw`      entry = byId(fallback)`,
    to: String.raw`      entry = byId(fallback) ?? peers[0]`,
    expect: ['[resolvePeer c] defaultPeer 名字不在 peers 里 → 抛错（不静默用 peers[0]）'],
  },
  {
    id: 'M6',
    what: 'resolvePeer：没有 peers 时点名不再报错（静默给标量视图）',
    from: String.raw`    if (want) {
      throw new Error('配置里没有 peers（走的是标量对端 ' + String(config.peer ?? '(未配)') + '），' +
        '但调用方点名了 peer "' + want + '"。要么把 peers 配上，要么把这个 peer 参数去掉。')
    }
`,
    to: '',
    expect: ['[resolvePeer a] peers 为空但显式点名 → 抛错（不静默给标量视图）'],
  },
  {
    id: 'MU-A',
    what: 'resolvePeer 去掉「peers 项缺 id / peer」守卫（reviewer 的 MU-A）',
    from: String.raw`  if (!id || !peer) {
    throw new Error('peers 里有一项缺 id 或 peer（ssh 主机名）：' + JSON.stringify(entry))
  }
`,
    to: '',
    expect: [],
    knownUnprotected: '名字缺 id/peer 时现在**没有任何断言盯着**（README「还没覆盖」第 6 条）。显式列在这里，不许安静混过去。',
  },
  {
    id: 'MU-B',
    what: 'watch arm：信箱改用标量 cfg.session（reviewer 的 MU-B）',
    from: String.raw`          mailbox: p.session,`,
    to: String.raw`          mailbox: cfg.session,`,
    expect: ['[工具层] 窗口盯的是「那个对端自己的信箱」，不是配置里那份标量 session'],
  },
  {
    id: 'M7',
    what: 'watch：status/disarm 又静默忽略显式点名的 peer（回到「只在 arm 时解析」）',
    from: String.raw`      const p = action === 'arm' || wantPeer ? resolvePeer(cfg, args?.peer) : null`,
    to: String.raw`      const p = action === 'arm' ? resolvePeer(cfg, args?.peer) : null`,
    expect: ['[工具层] watch 的 status/disarm 对错名 peer 也报错（2026-10-10 转正，原 test.todo）'],
  },
  {
    id: 'M8',
    what: 'stampOutgoing：不再盖章、原样返回（回信地址就没了）',
    from: String.raw`  if (id === '') return body
  return '[intercom from=' + id + '] ' + body`,
    to: String.raw`  return body`,
    expect: [
      '[回信地址] stampOutgoing：配了 selfId 就盖章，没配原样返回（向后兼容）',
      '[回信地址] 盖过戳的正文进 quoteFor 之后三种 shell 都安全',
    ],
  },
]

/** TAP 会把测试名里的反斜杠和 # 转义（反斜杠 → 两个反斜杠， # → 反斜杠+#），
 *  比对人读的名字之前要还原。实测（Node v24.15.0）：
 *    'name with \\ backslash' → TAP 里是两个反斜杠；'name with # hash' → TAP 里是 \\#；
 *    中文 / 括号 / 箭头 / $ / % 原样不动。
 *  反斜杠用 charCode 写出来，免得在这一行自己把自己转义错（本工具第一版就是这么栽的）。 */
const BSC = String.fromCharCode(92)
function unescapeTapName(s) {
  const str = String(s)
  let out = ''
  for (let i = 0; i < str.length; i++) {
    if (str[i] === BSC && i + 1 < str.length) {
      const n = str[i + 1]
      if (n === BSC) { out += BSC; i++; continue }
      if (n === '#') { out += '#'; i++; continue }
    }
    out += str[i]
  }
  return out
}

// ── TAP 解析 ─────────────────────────────────────────────────────────────────
function parseTap(stdout) {
  const failed = []
  const todoFailed = []
  const allNames = []
  const counts = {}
  for (const line of String(stdout).split(/\r?\n/)) {
    const c = line.match(/^# (tests|pass|fail|todo|skipped) (\d+)$/)
    if (c) {
      counts[c[1]] = Number(c[2])
      continue
    }
    const m = line.match(/^(ok|not ok) \d+ - (.*)$/)
    if (!m) continue
    let name = m[2]
    let directive = null
    const d = name.match(/\s+#\s*(TODO|SKIP)\b(.*)$/)
    if (d) {
      directive = d[1]
      name = name.slice(0, d.index).trim()
    }
    // 指令已摘掉，剩下的名字要反转义（TAP 对反斜杠和 # 做了转义）
    name = unescapeTapName(name)
    allNames.push(name)
    // 关键：带 # TODO / # SKIP 的 not ok **不算失败** —— 那是显式待办/跳过，不是门禁信号。
    if (m[1] === 'not ok' && directive === null) failed.push(name)
    else if (m[1] === 'not ok' && directive === 'TODO') todoFailed.push(name)
  }
  return { failed, todoFailed, allNames, counts }
}

function childEnv() {
  const e = { ...process.env }
  delete e.NODE_TEST_CONTEXT
  return e
}

function runSuite(hookPath) {
  const args = []
  if (hookPath) args.push('--import', pathToFileURL(hookPath).href)
  args.push('--test', '--test-reporter=tap', TEST_REL)
  return new Promise((resolve) => {
    execFile(process.execPath, args, {
      cwd: PLUGIN,
      timeout: 15 * 60 * 1000,
      maxBuffer: 64 * 1024 * 1024,
      // 清掉 NODE_TEST_CONTEXT：否则被 spawn 的孙进程会以为自己在给测试跑子进程，
      // 走 v8 序列化通道、stdout 一个 TAP 字都不吐（实测：exit 0 + 空输出）。
      env: childEnv(),
    }, (err, stdout, stderr) => resolve({ code: err && err.code != null ? err.code : 0, stdout, stderr }))
  })
}

/** 退出码非 0、却一条失败都没解析出来 —— 这是工具自己出问题，不是「断言咬住了」。 */
function anomalyOf(res, label) {
  const seen = parseTap(res.stdout)
  // exit 0 / 非 0 都可能「一条都没解析到」—— 那是工具没读到结果，不是「断言没响」。
  // （实测踩过一次：子进程环境变量为空时 TAP 输出为空、exit 仍是 0，
  //   而当时的检查只看 exit code，于是「0 红」被当成了「基线绿」。）
  if (seen.counts.tests === undefined || seen.allNames.length === 0) {
    return label + '：一条测试都没解析到（TAP 输出为空，或 reporter 的输出格式变了）。' +
      '这不是「断言没响」，是工具根本没读到结果。stdout 前 300 字：' + JSON.stringify(String(res.stdout || '').slice(0, 300))
  }
  if (res.code !== 0 && seen.failed.length === 0) {
    return label + '：退出码 ' + res.code + ' 但没解析到任何失败的测试。' +
      '这多半不是断言在响，而是 reporter/加载出了问题。stderr 前 400 字：\n' +
      String(res.stderr || '').slice(0, 400)
  }
  return null
}

const out = console.log
const displayWidth = (s) => {
  let w = 0
  for (const ch of String(s)) {
    w += /[\u1100-\u115F\u2E80-\uA4CF\uA960-\uA97F\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(ch) ? 2 : 1
  }
  return w
}
const pad = (s, n) => String(s) + ' '.repeat(Math.max(0, n - displayWidth(s)))
const cut = (s, n) => {
  const str = String(s)
  if (displayWidth(str) <= n) return str
  let out = ''
  let w = 0
  for (const ch of str) {
    const cw = displayWidth(ch)
    if (w + cw > n - 1) break
    out += ch
    w += cw
  }
  return out + '…'
}

let TMP = null
const problems = []

try {
  out('')
  out('dsh-intercom 多对端 · 断言咬合力检查（mutation-check）')
  out('对象：' + SRC)
  out('判据：每个变异体跑一遍 ' + TEST_REL + '，红的集合必须与声明**恰好相等**')
  out('')

  const source = readFileSync(SRC, 'utf8')

  // ── 规则③ 预检：先确认每个变异体都还对得上源码，再动手 ──
  const staging = []
  for (const m of MUTANTS) {
    const hits = source.split(m.from).length - 1
    if (hits !== 1) {
      const firstLine = String(m.from).split('\n').find((l) => l.trim()) || ''
      problems.push('变异体 ' + m.id + ' 对不上源码：匹配到 ' + hits + ' 次（要求恰好 1 次）。' +
        '\n    它想改的是：' + m.what +
        '\n    锚点首行：' + firstLine.trim() +
        '\n    ⇒ index.mjs 变了。请把这个变异体的 from 更新到新的源码，**不要删掉它** —— 删掉等于这条判据没了。')
      continue
    }
    staging.push({ m, mutated: source.replace(m.from, m.to) })
  }
  if (problems.length) {
    out('✖ 预检失败（规则③：对不上源码就大声失败，绝不静默跳过）')
    for (const p of problems) out('  · ' + p)
    out('')
    process.exitCode = 1
    throw { stop: true }
  }

  // ── 规则① 基线必须先绿 ──
  const base = await runSuite(null)
  const bp = parseTap(base.stdout)
  const baseAnomaly = anomalyOf(base, '基线')
  const baseRed = bp.failed.length
  out('【基线】' + (bp.counts.tests ?? '?') + ' 条：' +
    (bp.counts.pass ?? '?') + ' 过 / ' + baseRed + ' 红 / ' + (bp.counts.todo ?? 0) + ' 待办' +
    '  → ' + (base.code === 0 && baseRed === 0 ? '绿 ✔ 可以开始变异' : '✖ 不绿'))
  if (bp.todoFailed.length) {
    out('        （待办里现在红着的：' + bp.todoFailed.join('、') + '）')
  }
  if (baseAnomaly) problems.push(baseAnomaly)
  if ((bp.counts.tests ?? 0) === 0) {
    problems.push('基线一条测试都没解析到 —— 先确认 node --test --test-reporter=tap ' + TEST_REL + ' 能跑。')
  }
  if (base.code !== 0 || baseRed !== 0) {
    problems.push('基线不是全绿（exit ' + base.code + '，红 ' + baseRed + ' 条）：' +
      (bp.failed.join('、') || '(没解析到名字)') +
      '\n    ⇒ 变异体红不红这时说明不了任何事，先修实现。')
  }
  if (problems.length) {
    out('')
    out('✖ 基线不成立，停在这里')
    for (const p of problems) out('  · ' + p)
    out('')
    process.exitCode = 1
    throw { stop: true }
  }

  // ── 规则③ 预检之二：声明的测试名必须真的存在（防改名 / 防拼错）──
  const known = new Set(bp.allNames)
  for (const m of MUTANTS) {
    for (const want of m.expect) {
      if (!known.has(want)) {
        problems.push('变异体 ' + m.id + ' 声明的测试名在基线里不存在：' + want +
          '\n    ⇒ 测试改名了？还是名字写错了？先对齐，别让它一直对不上。')
      }
    }
  }
  if (problems.length) {
    out('')
    out('✖ 预检失败（声明的期望测试名对不上基线）')
    for (const p of problems) out('  · ' + p)
    out('')
    process.exitCode = 1
    throw { stop: true }
  }

  // ── 逐个变异体 ──
  TMP = join(tempRoot(), 'dsh-intercom-mutation-' + process.pid + '-' + Date.now())
  mkdirSync(TMP, { recursive: true })

  const rows = []
  for (let i = 0; i < staging.length; i++) {
    const { m, mutated } = staging[i]
    const dir = join(TMP, m.id)
    mkdirSync(dir, { recursive: true })
    const mutPath = join(dir, 'index-mutant.mjs')
    writeFileSync(mutPath, mutated, 'utf8')
    const hookPath = join(dir, 'hook.mjs')
    writeFileSync(hookPath,
      "import { registerHooks } from 'node:module'\n" +
      "registerHooks({\n" +
      "  resolve(spec, ctx, next) {\n" +
      "    if (spec === '../index.mjs' && String(ctx.parentURL || '').includes('multipeer.test.mjs')) {\n" +
      "      return { url: " + JSON.stringify(pathToFileURL(mutPath).href) + ", shortCircuit: true }\n" +
      "    }\n" +
      "    return next(spec, ctx)\n" +
      "  },\n" +
      "})\n", 'utf8')

    const res = await runSuite(hookPath)
    const p = parseTap(res.stdout)
    const anomaly = anomalyOf(res, '变异体 ' + m.id)
    const want = new Set(m.expect)
    const got = new Set(p.failed)
    const missing = [...want].filter((x) => !got.has(x))
    const extra = [...got].filter((x) => !want.has(x))
    const match = missing.length === 0 && extra.length === 0

    let verdict
    if (!match) {
      verdict = '✖ 不符'
      if (anomaly) problems.push(anomaly)
      if (missing.length) problems.push('变异体 ' + m.id + ' 该被咬住却没响：' + missing.join('、'))
      if (extra.length) problems.push('变异体 ' + m.id + ' 多咬了（这条不该红）：' + extra.join('、'))
    } else if (want.size === 0 && m.knownUnprotected) {
      verdict = '无保护（已知）'
    } else {
      verdict = '咬住了'
    }
    rows.push({ m, want: want.size, got: got.size, verdict, missing, extra, anomaly })
  }

  // ── 表 ──
  const idW = Math.max(...rows.map((r) => displayWidth(r.m.id)), 6)
  const whatW = 46
  out('')
  out('【变异】' + rows.length + ' 个')
  out('')
  out(' ' + pad('变异体', idW) + '  ' + pad('改坏了什么', whatW) + '  ' + pad('期望', 4) + '  ' + pad('实际', 4) + '  结论')
  out(' ' + '-'.repeat(idW) + '  ' + '-'.repeat(whatW) + '  ' + '-'.repeat(4) + '  ' + '-'.repeat(4) + '  ' + '-'.repeat(14))
  for (const r of rows) {
    out(' ' + pad(r.m.id, idW) + '  ' + pad(cut(r.m.what, whatW), whatW) + '  ' +
      pad(String(r.want), 4) + '  ' + pad(String(r.got), 4) + '  ' + r.verdict)
  }

  out('')
  out('【明细】')
  for (const r of rows) {
    out(' ' + r.m.id + '  ' + r.m.what)
    if (r.verdict === '无保护（已知）') {
      out('      ' + (r.m.knownUnprotected || '明知没有断言保护，显式列出'))
      continue
    }
    for (const n of r.m.expect) out('      期望红 → ' + n)
    if (r.missing.length) for (const n of r.missing) out('      ✖ 没红 → ' + n)
    if (r.extra.length) for (const n of r.extra) out('      ✖ 多红 → ' + n)
  }

  // ── 收尾 ──
  const unprotected = rows.filter((r) => r.verdict === '无保护（已知）')
  const bit = rows.length - unprotected.length
  out('')
  out('────────────────────────────────────────────────────────────────')
  out('小结：' + rows.length + ' 个变异体，' + bit + ' 个被对应的断言咬住，' + unprotected.length + ' 个**已知无保护**。')
  for (const r of unprotected) out('  ⚠ ' + r.m.id + '：' + (r.m.knownUnprotected || ''))
  if (problems.length) {
    out('')
    out('✖ 失败 ' + problems.length + ' 项：')
    for (const p of problems) out('  · ' + p)
    out('')
    process.exitCode = 1
  } else {
    out('')
    out('✔ 全部符合预期。')
    out('')
  }
} catch (e) {
  if (!e || !e.stop) {
    console.error('mutation-check 自己出错：' + (e && e.stack ? e.stack : String(e)))
    process.exitCode = 1
  }
} finally {
  if (TMP) {
    try { rmSync(TMP, { recursive: true, force: true }) } catch { /* 尽力 */ }
  }
}
