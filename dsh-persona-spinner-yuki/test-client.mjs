#!/usr/bin/env node
// dsh-persona-spinner-yuki —— 浏览器半侧的离线测试（不需要宿主、不需要浏览器）。
// 覆盖：加载契约 / 表规模与去重 / 命中替换 / 透传 / 防重入 / 轮换 / 还原 / 注入优先级。

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const PKG = 'dsh-persona-spinner-yuki'
const PERSONA = 'yuki'
const GLOBAL = '__DSH_PERSONA_SPINNER_YUKI__'
const EXPECTED_COUNT = 52

let failed = 0
function check(name, ok, detail) {
  if (ok) { console.log('  ok   ' + name) } else { failed += 1; console.log('  FAIL ' + name + (detail === undefined ? '' : '  → ' + detail)) }
}
function eq(name, actual, expected) {
  check(name, actual === expected, 'actual=' + JSON.stringify(actual) + ' expected=' + JSON.stringify(expected))
}

console.log(PKG + ' · client')

const source = readFileSync(join(here, 'client.js'), 'utf8')
let captured = null
const fakeWindow = { __ModuleLoader__: { load: (entry) => { captured = entry } } }
new Function('window', source)(fakeWindow)

check('client.js 调用了 __ModuleLoader__.load', captured !== null)
eq('entry id = 包名', captured === null ? null : captured.id, PKG)
if (captured === null) { console.log('无法继续'); process.exit(1) }

const mod = captured.factory(() => { throw new Error('client bundle 不该 require 任何东西') })
eq('exports.name', mod.name, PKG)
check('注入 locale 服务', Array.isArray(mod.inject) && mod.inject.includes('locale'))

const table = mod.debug.phrases()
check('短语表非空', table.length > 0)
eq('短语表句数', table.length, EXPECTED_COUNT)
eq('短语无重复', new Set(table).size, table.length)
eq('debug.persona', mod.debug.persona, PERSONA)
eq('debug.configGlobal', mod.debug.configGlobal, GLOBAL)

function makeLocale() {
  return {
    translate(ns, key) { return key === 'chat.deepDiving' ? '深度求索中...' : 'x:' + key },
  }
}
function makeCtx(locale) {
  const effects = []
  return {
    effects,
    ctx: {
      get: (name) => (name === 'locale' ? locale : undefined),
      // 与 cordis 一致：effect 回调立刻执行，返回的才是 disposer。
      effect: (fn) => { const dispose = fn(); if (typeof dispose === 'function') effects.push(dispose); return () => {} },
    },
  }
}

const locale = makeLocale()
const { ctx, effects } = makeCtx(locale)
delete globalThis[GLOBAL]
mod.apply(ctx, {})
const rendered = locale.translate('chat', 'chat.deepDiving')
check('命中 chat.deepDiving 时不再返回原文', rendered !== '深度求索中...', rendered)
check('返回的是本包自己那套表里的句子', table.includes(rendered), rendered)
eq('其它 key 原样透传', locale.translate('chat', 'other.key'), 'x:other.key')
const afterFirst = locale.translate
mod.apply(ctx, {})
check('重复 apply 不叠包裹（防重入）', locale.translate === afterFirst)

// 轮换：时间片取模，同一片内稳定、跨片必换。
const realNow = Date.now
const interval = 3500
try {
  Date.now = () => 1000 * interval + 5
  const first = mod.debug.phraseAt(table, interval)
  Date.now = () => 1000 * interval + 10
  eq('同一时间片内稳定', mod.debug.phraseAt(table, interval), first)
  Date.now = () => 1001 * interval + 5
  check('跨时间片必换', mod.debug.phraseAt(table, interval) !== first)
} finally { Date.now = realNow }

for (const dispose of effects) dispose()
eq('卸载后还原原文', locale.translate('chat', 'chat.deepDiving'), '深度求索中...')

// 注入优先级：persona 不匹配的注入一律忽略。
globalThis[GLOBAL] = { persona: 'someone-else', key: 'chat.deepDiving', intervalMs: 60000 }
eq('别的 persona 的注入被忽略', mod.debug.readInjected().persona, undefined)
globalThis[GLOBAL] = { persona: PERSONA, key: 'chat.custom', intervalMs: 60000 }
eq('自家 persona 的注入被采纳', mod.debug.readInjected().key, 'chat.custom')

const locale2 = makeLocale()
const second = makeCtx(locale2)
mod.apply(second.ctx, {})
check('注入的 key 生效：新 key 被替换', table.includes(locale2.translate('chat', 'chat.custom')))
check('注入的 key 生效：旧 key 转为透传', locale2.translate('chat', 'chat.deepDiving') === '深度求索中...')
for (const dispose of second.effects) dispose()
delete globalThis[GLOBAL]

console.log(failed === 0 ? PKG + ' · client 全部通过' : PKG + ' · client 失败 ' + String(failed) + ' 项')
process.exit(failed === 0 ? 0 : 1)
