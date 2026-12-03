#!/usr/bin/env node
// 真机挂载核对：用 **DSH 自带的 cordis 4.0.5**（app.asar 里）把两条 entry 真挂上去，
// 看 apply 是否执行、工具是否真的 register、Config 是否被 cordis 校验并补默认值。
//
// 为什么不在 npm test 里：cordis 只存在于 DSH 的 app.asar，普通 node 读不了；
// 必须用 DSH 的 Electron 运行时跑（ELECTRON_RUN_AS_NODE=1）。回归测试走
// test/self-contained.test.mjs，这个脚本是**接入前的一次性真机核对**。
//
// 用法：
//   $env:ELECTRON_RUN_AS_NODE='1'; $env:DSH_HOME='<空的临时目录>'
//   & "<安装目录>\DeepSeek Harness.exe" test\mount-cordis.mjs
//   ！DSH_HOME 指到空目录：本脚本会把库根/强度文件落在那里，绝不碰真 weaver-kb。
//
// 它证明的三件事：
//   1. entry 在**没有任何 @deepseek-ai 运行时符号**（schemastery 除外）时能 import 成功；
//   2. cordis 用插件自报的 Config 校验配置并补默认值（不是普通对象，否则这里会 TypeError）；
//   3. ctx.tools.register() 收到的是真工具定义（名字 + JSON Schema 参数）。

import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const DEFAULT_ASAR = 'C:/Users/Administrator/AppData/Local/Programs/DeepSeek Harness/resources/app.asar/dsh'
const argIndex = process.argv.indexOf('--dsh-asar')
const dshRoot = argIndex === -1 ? DEFAULT_ASAR : process.argv[argIndex + 1]
const cordisEntry = join(dshRoot, 'node_modules', '@deepseek-ai', 'cordis', 'lib', 'index.js')
if (!existsSync(cordisEntry)) {
  console.error('[mount] 找不到 cordis：' + cordisEntry + '（用 --dsh-asar 指路，且必须跑在 DSH 的 Electron 运行时里）')
  process.exit(2)
}

if (!process.env.DSH_HOME) {
  process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dsh-knowledge-mount-'))
  console.error('[mount] 未设 DSH_HOME，已临时改用 ' + process.env.DSH_HOME)
}

const { Context } = await import(pathToFileURL(cordisEntry).href)

const registered = []
const sections = []
const ctx = new Context()
ctx.provide('tools', {
  register (definition) {
    registered.push(definition)
    return () => {}
  },
})
ctx.provide('systemPrompt', {
  section (section) {
    sections.push(section)
  },
})

const weaver = await import(pathToFileURL('src/weaver/index.mjs').href)
const recall = await import(pathToFileURL('src/recall/index.mjs').href)

await ctx.plugin(weaver.default, { dbRoot: '' })
await ctx.plugin(recall.default, { enabled: false })

const names = registered.map((definition) => definition.name)
console.log('[mount] 注册到的工具：' + JSON.stringify(names))
console.log('[mount] 系统提示段：' + JSON.stringify(sections.map((section) => section.name)))
for (const definition of registered) {
  console.log('[mount] ' + definition.name + ' 参数顶层键：' + JSON.stringify(Object.keys(definition.parameters))
    + ' | type=' + definition.parameters.type
    + ' | required=' + JSON.stringify(definition.parameters.required)
    + ' | output.schema=' + JSON.stringify(definition.output.schema))
}
console.log('[mount] weaver 实际生效的 dbRoot（cordis 补默认值后）：' + JSON.stringify(sections[0]?.text?.match(/db root: ([^)]+)/)?.[1] ?? '(未取到)'))

const ok = names.length === 2 && names.includes('weaver_search') && names.includes('weaver_read')
  && registered.every((definition) => definition.parameters?.type === 'object')
console.log('[mount] ' + (ok ? 'PASS —— 两条工具在真 cordis 里注册成功' : 'FAIL'))
process.exit(ok ? 0 : 1)
