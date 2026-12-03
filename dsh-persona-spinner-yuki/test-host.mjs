#!/usr/bin/env node
// dsh-persona-spinner-yuki —— 宿主半侧的离线测试（不需要真的起宿主）。
// 覆盖：人格描述文件 / 依赖纪律（无服务时不得抛错）/ 注入行形状 / 姊妹 section 内容与体积
// / 探针路由与返回体 / 装配自检。

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const PKG = 'dsh-persona-spinner-yuki'
const PERSONA = 'yuki'
const GLOBAL = '__DSH_PERSONA_SPINNER_YUKI__'
const PROBE = '/plugins/' + PKG + '/state'
const EXPECTED_COUNT = 52
const EXPECTED_SISTERS = ["akari","mio"]

let failed = 0
function check(name, ok, detail) {
  if (ok) { console.log('  ok   ' + name) } else { failed += 1; console.log('  FAIL ' + name + (detail === undefined ? '' : '  → ' + detail)) }
}
function eq(name, actual, expected) {
  check(name, actual === expected, 'actual=' + JSON.stringify(actual) + ' expected=' + JSON.stringify(expected))
}

console.log(PKG + ' · host')

const mod = await import(pathToFileURL(join(here, 'lib', 'index.js')).href)
eq('export name = 包名', mod.name, PKG)
check('导出 sistersSection', typeof mod.sistersSection === 'function')
check('导出 phrases', typeof mod.phrases === 'function')

// ── persona.json ────────────────────────────────────────────────────────────
const persona = JSON.parse(readFileSync(join(here, 'persona.json'), 'utf8'))
eq('persona.id', persona.id, PERSONA)
check('persona.displayName 非空', typeof persona.displayName === 'string' && persona.displayName !== '')
check('persona.age 是数字', typeof persona.age === 'number')
check('persona.role 是一句话', typeof persona.role === 'string' && persona.role.length > 8)
check('persona.motif 非空', typeof persona.motif === 'string' && persona.motif.length > 4)
check('persona.slot 有 machine/hostname', typeof persona.slot?.machine === 'string' && typeof persona.slot?.hostname === 'string')
check('persona.whatSheManages 非空数组', Array.isArray(persona.whatSheManages) && persona.whatSheManages.length > 0)
eq('persona.signaturePhrases 五句', Array.isArray(persona.signaturePhrases) ? persona.signaturePhrases.length : -1, 5)
check('persona.sisters 恰好两位', Array.isArray(persona.sisters) && persona.sisters.length === 2)
eq('persona.sisters 的 id 集合', JSON.stringify((persona.sisters ?? []).map(s => s.id).sort()), JSON.stringify(EXPECTED_SISTERS))
const table = mod.phrases()
eq('phrases() 句数', table.length, EXPECTED_COUNT)

// ── 姊妹 section ───────────────────────────────────────────────────────────
const section = mod.sistersSection(persona)
const sectionLines = section.split('\n')
check('section 行数 ≤ 14（一节十来行）', sectionLines.length <= 14, String(sectionLines.length))
check('section 体积 ≤ 1200 字符（不塞完整人设）', section.length <= 1200, String(section.length))
for (const sister of persona.sisters ?? []) {
  check('section 提到 ' + sister.id + ' 的名字', section.includes(sister.displayName))
  check('section 给出 ' + sister.id + ' 所在机器', section.includes(String(sister.where)))
}
check('section 不包含自己的完整人设正文', !section.includes('戏外契约') && !section.includes('安全词'))
check('section 有分工行', section.includes('分工') || section.includes('管人'))

// ── 依赖纪律：没有任何服务的裸 ctx 不能抛 ────────────────────────────────────
const bare = {
  logger: { warn() {}, error() {}, info() {} },
  on() { return () => {} },
}
let bareThrew = null
try { mod.apply(bare, undefined) } catch (error) { bareThrew = error }
check('无 webServer/systemPrompt 的裸 ctx 下 apply 不抛错', bareThrew === null, bareThrew === null ? '' : String(bareThrew))

// ── 有服务时：注入行 + section + 探针 ──────────────────────────────────────
const liveTable = []
const handlers = new Map()
const routes = []
let registeredSection = null
const promptSections = []
const scopeCtx = {
  logger: { warn() {}, error() {}, info() {} },
  effect: (fn) => { fn(); return () => {} },
  webServer: {
    collectIndexInjections: () => liveTable,
    register: (route) => { routes.push(route); return () => {} },
  },
  systemPrompt: {
    section: (entry) => { registeredSection = entry; promptSections.push({ name: entry.name, text: entry.text }); return () => {} },
    assemble: async () => ({ sections: promptSections.slice(), contexts: [], tools: [], variables: {} }),
  },
}
const ctx = {
  logger: { warn() {}, error() {}, info() {} },
  on: (name, fn) => { handlers.set(name, fn); return () => {} },
  inject: (deps, callback) => {
    const available = deps.every((dep) => scopeCtx[dep] !== undefined)
    if (available) callback(scopeCtx)
  },
}
mod.apply(ctx, { key: 'chat.deepDiving', intervalMs: 3500 })
check('注册了 webserver/index-inject 监听', typeof handlers.get('webserver/index-inject') === 'function')
handlers.get('webserver/index-inject')(liveTable)
eq('注入表恰好一行', liveTable.length, 1)
const row = liveTable[0]
eq('注入行 kind', row?.kind, 'global')
eq('注入行 name', row?.name, GLOBAL)
eq('注入行 persona', row?.value?.persona, PERSONA)
eq('注入行 key', row?.value?.key, 'chat.deepDiving')
eq('注入行 intervalMs', row?.value?.intervalMs, 3500)

check('注册了 systemPrompt section', registeredSection !== null)
eq('section 名', registeredSection?.name, 'persona-spinner:' + PERSONA + ':sisters')
eq('section 排序位', registeredSection?.order, 120)
eq('section 文本与渲染函数一致', registeredSection?.text, section)
check('注册了探针路由', routes.some((route) => route.path === PROBE), JSON.stringify(routes.map(r => r.path)))
const probe = routes.find((route) => route.path === PROBE)
eq('探针路由是 exact 匹配', probe?.kind, 'exact')
check('探针 handler 是函数', typeof probe?.handler === 'function')

async function callProbe() {
  let body = ''
  const res = { writeHead() {}, end(chunk) { body += chunk ?? '' } }
  await probe.handler({ method: 'GET' }, res)
  return JSON.parse(body)
}
const state = await callProbe()
eq('探针 plugin', state.plugin, PKG)
eq('探针 persona', state.persona, PERSONA)
eq('探针 host = 本机 COMPUTERNAME', state.host, process.env.COMPUTERNAME ?? null)
eq('探针短语表句数', state.phraseTable.count, EXPECTED_COUNT)
eq('探针注入行在实况表里', state.injection.rowPresentInLiveTable, true)
eq('探针注入行的 persona', state.injection.row?.value?.persona, PERSONA)
eq('探针姊妹数', state.sisters.length, 2)
eq('探针 section 已注册', state.promptSection.registered, true)
eq('探针装配自检 present', state.promptSection.assembly.present, true)
eq('探针装配自检文本一致', state.promptSection.assembly.textMatches, true)

// persona 不匹配的注入行不该被当成自己那一行
liveTable.push({ kind: 'global', name: GLOBAL, value: { persona: 'someone-else' } })
const state2 = await callProbe()
eq('别的 persona 的注入行被无视', state2.injection.rowPresentInLiveTable, true)
eq('探针仍报自己的 persona', state2.injection.row?.value?.persona, PERSONA)

console.log(failed === 0 ? PKG + ' · host 全部通过' : PKG + ' · host 失败 ' + String(failed) + ' 项')
process.exit(failed === 0 ? 0 : 1)
