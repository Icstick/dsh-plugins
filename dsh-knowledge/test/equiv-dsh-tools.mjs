#!/usr/bin/env node
// 等价性核对：把本包的 defineTool（src/lib/define-tool.mjs）与 DSH 真装
// @deepseek-ai/dsh-tools 的 defineTool 逐字段比对。
//
// 为什么单独一个脚本、且不在 npm test 里：
//   真装 dsh-tools 只存在于 DSH 的 app.asar 里，普通 node 读不了 —— 这个脚本必须用
//   DSH 自带的 Electron 运行时跑（ELECTRON_RUN_AS_NODE=1）。它是一次性核对工具，
//   不是回归测试；回归由 test/self-contained.test.mjs 守。
//
// 用法（Windows，路径按本机实况可调）：
//   $env:ELECTRON_RUN_AS_NODE='1'
//   & "<安装目录>\DeepSeek Harness.exe" test\equiv-dsh-tools.mjs
//   可选：--dsh-asar "<...>\resources\app.asar\dsh"（默认走标准安装路径）
//
// 判据：parameters / output.schema 的 JSON 必须完全一致；非法参数的报错名与措辞一致。

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { defineTool as localDefineTool } from '../src/lib/define-tool.mjs'

const DEFAULT_ASAR = 'C:/Users/Administrator/AppData/Local/Programs/DeepSeek Harness/resources/app.asar/dsh'
const argIndex = process.argv.indexOf('--dsh-asar')
const dshRoot = argIndex === -1 ? DEFAULT_ASAR : process.argv[argIndex + 1]
const toolsEntry = join(dshRoot, 'node_modules', '@deepseek-ai', 'dsh-tools', 'lib', 'index.js')

if (!existsSync(toolsEntry)) {
  console.error('[equiv] 找不到真装 dsh-tools：' + toolsEntry)
  console.error('[equiv] 用 --dsh-asar <app.asar/dsh 目录> 指路；这一步必须在 DSH 的 Electron 运行时里跑。')
  process.exit(2)
}

const { defineTool: realDefineTool } = await import(pathToFileURL(toolsEntry).href)

// 与 src/weaver/index.mjs 里两条工具同形的 spec（参数 DSL + 输出 spec + 行为钩子）。
function options () {
  return {
    name: 'probe_tool',
    description: 'equivalence probe',
    parameters: {
      query: { type: 'string', required: true, description: 'Search text' },
      limit: { type: 'number', description: 'max hits' },
      full: { type: 'boolean', description: 'return body' },
      tags: { type: 'array', items: { type: 'string' }, description: 'tags' },
      mode: { type: 'string', enum: ['fast', 'deep'], description: 'mode' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { text: { type: 'string', required: true } },
      },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    isConcurrencySafe: () => true,
    async execute (args) {
      return { text: 'ok:' + args.query }
    },
  }
}

const local = localDefineTool(options())
const real = realDefineTool(options())

const checks = []
const same = (label, a, b) => {
  const left = JSON.stringify(a)
  const right = JSON.stringify(b)
  checks.push({ label, ok: left === right, left, right })
}

same('parameters', local.parameters, real.parameters)
same('output.schema', local.output.schema, real.output.schema)
same('top-level keys', Object.keys(local).sort(), Object.keys(real).sort())
same('output keys', Object.keys(local.output).sort(), Object.keys(real.output).sort())
same('name/description', [local.name, local.description], [real.name, real.description])

async function captureError (tool) {
  try {
    await tool.execute({}, {})
    return 'NO-ERROR'
  } catch (error) {
    return error.name + ' / ' + error.code + ' / ' + error.message
  }
}
same('invalid-args error', await captureError(local), await captureError(real))
same('isConcurrencySafe(valid)', local.isConcurrencySafe({ query: 'x' }), real.isConcurrencySafe({ query: 'x' }))
same('isConcurrencySafe(invalid)', local.isConcurrencySafe({}), real.isConcurrencySafe({}))
same('render output', local.output.render({}, { text: 'hi' }), real.output.render({}, { text: 'hi' }))
same('execute output', await local.execute({ query: 'hi' }, {}), await real.execute({ query: 'hi' }, {}))

let failed = 0
for (const check of checks) {
  if (check.ok) {
    console.log('  OK   ' + check.label)
  } else {
    failed++
    console.log('  DIFF ' + check.label + '\n       local = ' + check.left + '\n        real = ' + check.right)
  }
}
console.log('')
console.log('[equiv] ' + (checks.length - failed) + '/' + checks.length + ' 项一致' + (failed === 0 ? ' —— 与真装 defineTool 结构等价' : ' —— 有差异'))
process.exit(failed === 0 ? 0 : 1)
