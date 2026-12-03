// test/prestep-contract.test.mjs — agent/pre-step 交付契约护栏（P1 · 2026-10-02）
//
// 钉住什么：本插件的 listener 挂在 cordis waterfall `agent/pre-step` 上。上游语义
// （D:\deepseek-harness\vendor\cordis\src\events.ts:225-243）：
//   · 每条 listener 拿到 (payload, next)；**不调 next() 就是否决**（下游与本链的内建行为都不跑）；
//   · 整条链的返回值 = 最外层 listener 的返回值 —— 旁观者一旦返回 undefined，
//     调用方拿到的是非法决策（不是 `{kind:'enter',messages}` 也不是 `{kind:'reject'}`）。
//
// 护栏三条（每个分支都过一遍）：
//   ① 返回值要么是合法 PreStepDecision，要么是 next() 返回值原样 —— 本插件自己绝不凭空造值；
//   ② 每次调用都调过 next()（旁观者不得否决下游）；
//   ③ 注入路径任何故障只降级日志、不抛（fail-open；AGENTS.md 铁律 1）。
//
// 为什么需要它：本仓 test/ 原本只有纯函数用例（clock.test.mjs），主链路的 listener 一条都没有。
//
// 依赖解析（不是装依赖，是找本机已有的真副本）：本仓**没有 node_modules**，
// src/index.mjs 顶部的两个 peer 依赖（@deepseek-ai/dsh-llm / @deepseek-ai/schemastery）
// 自然解析不到。这里用 node:module 的 registerHooks 把裸包名指向本机已有的真实副本：
// 先看本仓 node_modules，再在兄弟仓的 pnpm store 里找（字典序最大的版本，确定性）。
// 一个都找不到 → 整个文件 skip 并打印找过哪里（不伪造）。
//
// 跑法：node --test test/*.test.mjs（或 node --test test/prestep-contract.test.mjs）

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

const REPO = path.dirname(fileURLToPath(new URL('../package.json', import.meta.url)))
const SIBLINGS = path.dirname(REPO)

/** 读包目录的入口文件（exports['.'].default → main → lib/index.js）。 */
function packageEntry(pkgDir) {
  const pj = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8'))
  const ex = pj.exports && pj.exports['.']
  const rel = (typeof ex === 'string' ? ex : ex && ex.default) || pj.main || 'lib/index.js'
  return path.join(pkgDir, rel)
}

/** 找本机已有的 @deepseek-ai/<name> 真副本；找不到返回 null。 */
function findPeer(name) {
  const local = path.join(REPO, 'node_modules', '@deepseek-ai', name)
  if (existsSync(local)) return packageEntry(local)
  const hits = []
  let siblings = []
  try { siblings = readdirSync(SIBLINGS) } catch { return null }
  for (const sib of siblings) {
    const pnpm = path.join(SIBLINGS, sib, 'node_modules', '.pnpm')
    if (!existsSync(pnpm)) continue
    for (const entry of readdirSync(pnpm)) {
      if (!entry.startsWith('@deepseek-ai+' + name + '@')) continue
      const cand = path.join(pnpm, entry, 'node_modules', '@deepseek-ai', name)
      if (existsSync(cand)) hits.push(cand)
    }
  }
  if (hits.length === 0) return null
  hits.sort() // 字典序最大 = 版本最新（本机副本名都带版本号）
  return packageEntry(hits[hits.length - 1])
}

const PEERS = { '@deepseek-ai/dsh-llm': findPeer('dsh-llm'), '@deepseek-ai/schemastery': findPeer('schemastery') }
const MISSING = Object.entries(PEERS).filter(([, v]) => !v).map(([k]) => k)
if (MISSING.length === 0) {
  registerHooks({
    resolve(spec, ctx, next) {
      if (PEERS[spec]) return { url: pathToFileURL(PEERS[spec]).href, shortCircuit: true }
      return next(spec, ctx)
    },
  })
}

let apply = null
let loadError = ''
if (MISSING.length === 0) {
  try {
    ;({ apply } = await import(new URL('../src/index.mjs', import.meta.url).href))
  } catch (err) {
    loadError = err instanceof Error ? err.message : String(err)
  }
}
const SKIP = loadError
  ? 'src/index.mjs 装不起来：' + loadError
  : MISSING.length > 0
    ? '未取到 peer 依赖 ' + MISSING.join(', ') + '（找过：' + path.join(REPO, 'node_modules') + ' 与 ' + path.join(SIBLINGS, '*', 'node_modules', '.pnpm') + '）'
    : false

// ---- 与仓内既有用例同款的最小 ctx（对照 dsh-work-continuity/test/work.test.mjs 的 mockCtx）----

function mockCtx() {
  const listeners = {}
  const warns = []
  return {
    on(name, cb) { (listeners[name] ??= []).push(cb); return () => {} },
    logger: { warn: (...a) => warns.push(a.map(String).join(' ')) },
    __listeners: listeners,
    __warns: warns,
  }
}

/** 装一次插件，拿回唯一的 agent/pre-step listener。 */
function mount(config) {
  const ctx = mockCtx()
  apply(ctx, config)
  const handlers = ctx.__listeners['agent/pre-step'] ?? []
  assert.equal(handlers.length, 1, 'apply 应恰好注册一个 agent/pre-step listener')
  return { ctx, handler: handlers[0] }
}

// ---- 构造器 ----

const realUser = (text = '现在几点') => ({ role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } })
const injected = { role: 'user', content: [{ type: 'text', text: '[acp] 注入' }], source: { kind: 'plugin', plugin: 'dsh-adaptive-context' } }
const enter = (...messages) => ({ kind: 'enter', messages })
const reject = () => ({ kind: 'reject', reason: 'test' })
const payload = (step, sessionId = 'sess-guard') => ({ step, agent: { session: { id: sessionId } } })

/** 合法 PreStepDecision 判定（与平台契约一致：enter 带 messages / reject）。 */
function isLegalDecision(v) {
  if (v === null || typeof v !== 'object') return false
  if (v.kind === 'reject') return true
  return v.kind === 'enter' && Array.isArray(v.messages)
}

/** 每个分支都过这一遍：返回合法决策（或原样透传）、调过 next、没抛。 */
async function callGuard(handler, pl, next) {
  let nextCalls = 0
  const countingNext = async (...args) => { nextCalls += 1; return next(...args) }
  const result = await handler(pl, countingNext)
  assert.equal(nextCalls, 1, '每次调用必须调过 next()（旁观者不得否决下游）')
  // 严格：next() 已给出合法决策时，返回值必须还是合法决策。
  // 这里**不能**放行 undefined —— 漏写 return next() 与「下游本来就返回 undefined」
  // 在返回值上长得一样，一旦放行，最危险的那条坏法（漏 return）就被护栏自己放过。
  // 「下游返回 undefined / 抛错」两种边界另有专门用例，不走本助手。
  assert.ok(isLegalDecision(result), '返回值必须是合法 PreStepDecision；实收=' + JSON.stringify(result))
  return result
}

// ---- 用例：每个 return 路径 ----

test('step≠1：原样透传决策，不注入', { skip: SKIP }, async () => {
  const { handler } = mount({})
  const decision = enter(realUser())
  const result = await callGuard(handler, payload(2), async () => decision)
  assert.equal(result, decision, '原样透传（同一对象）')
  assert.ok(isLegalDecision(result), '返回值必须是合法 PreStepDecision')
  assert.equal(result.messages.length, 1, 'step≠1 不注入')
})

test('决策非 enter（reject）：原样透传', { skip: SKIP }, async () => {
  const { handler } = mount({})
  const decision = reject()
  const result = await callGuard(handler, payload(1), async () => decision)
  assert.equal(result, decision)
  assert.ok(isLegalDecision(result))
})

test('下游返回 undefined：原样透传（链已断，本插件不制造也不掩盖）', { skip: SKIP }, async () => {
  const { handler } = mount({})
  let nextCalls = 0
  // 不走 callGuard：那条助手的判据是「next 给了合法决策 → 返回也得合法」，
  // 这条是另一回事——下游自己就断了链，本插件只做透传。
  const result = await handler(payload(1), async () => { nextCalls += 1; return undefined })
  assert.equal(nextCalls, 1, '仍然调过 next()')
  assert.equal(result, undefined, '透传下游的返回值；护栏要求的是本插件不成为 undefined 的产地')
})

test('下游抛错：向上传播，不吞（fail-open 的边界）', { skip: SKIP }, async () => {
  const { handler } = mount({})
  await assert.rejects(
    () => handler(payload(1), async () => { throw new Error('downstream boom') }),
    /downstream boom/,
    'next() 在 try 之外 —— 下游故障照常传播，不被降级日志吞掉',
  )
})

test('决策里没有真实用户消息（只有注入）：不注入', { skip: SKIP }, async () => {
  const { handler } = mount({})
  const decision = enter(injected)
  const result = await callGuard(handler, payload(1), async () => decision)
  assert.equal(result, decision)
  assert.equal(result.messages.length, 1)
})

test('step=1 + 真实用户消息：追加一条带 source 标记的插件消息', { skip: SKIP }, async () => {
  const { handler } = mount({ prefix: '当前时间：', timeZone: 'UTC' })
  const decision = enter(realUser())
  const result = await callGuard(handler, payload(1), async () => decision)
  assert.equal(result, decision)
  assert.ok(isLegalDecision(result))
  assert.equal(result.messages.length, 2, '注入恰好一条')
  const pushed = result.messages[1]
  assert.equal(pushed.role, 'user')
  // 2026-11-30：v4 会话的来源校验不再接受裸 'plugin'（见 5f23bf7），
  // 现在是 kind='plugin:<包名>' 的单字段形态。断言跟着代码走，不是反过来。
  assert.deepEqual(pushed.source, { kind: 'plugin:dsh-time-ink' }, 'AGENTS.md 铁律 3：必须带 source 标记')
  assert.match(pushed.content[0].text, /^当前时间：\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
})

test('同会话同分钟：第二次不重复注入（时钟冻结，消除分钟边界 flake）', { skip: SKIP }, async () => {
  const { handler } = mount({ prefix: '', timeZone: 'UTC' })
  const RealDate = globalThis.Date
  const FIXED = RealDate.parse('2026-10-02T07:51:00Z')
  class FrozenDate extends RealDate {
    constructor(...args) { if (args.length === 0) super(FIXED); else super(...args) }
    static now() { return FIXED }
  }
  globalThis.Date = FrozenDate
  try {
    const decision = enter(realUser())
    await callGuard(handler, payload(1), async () => decision)
    assert.equal(decision.messages.length, 2, '第一次注入')
    assert.equal(decision.messages[1].content[0].text, '2026-10-02 07:51')
    await callGuard(handler, payload(1), async () => decision)
    assert.equal(decision.messages.length, 2, '同一分钟内第二次被节流，不再注入')
  } finally {
    globalThis.Date = RealDate
  }
})

test('注入路径抛错：降级日志 + 返回原决策（fail-open）', { skip: SKIP }, async () => {
  const { ctx, handler } = mount({})
  const messages = new Proxy([], {
    get(target, key, receiver) {
      if (key === 'some') throw new Error('inject boom')
      return Reflect.get(target, key, receiver)
    },
  })
  const decision = { kind: 'enter', messages }
  const result = await callGuard(handler, payload(1), async () => decision)
  assert.equal(result, decision, '故障只降级，不阻断回合')
  assert.ok(isLegalDecision(result))
  assert.ok(ctx.__warns.some((w) => w.includes('[time-ink] inject degraded')), '降级日志应含 [time-ink] inject degraded；实收=' + JSON.stringify(ctx.__warns))
})
