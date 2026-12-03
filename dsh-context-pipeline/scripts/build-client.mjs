// scripts/build-client.mjs —— 生成 lib/client.js（window.__ModuleLoader__.load 闭包）。
//
// 合体包与两个源包的区别：源包各自读 client/index.js 直接包一层；这里 client/index.js
// 是**组合壳**，两个页面的实现分别在 client/acp.js 与 client/work-continuity.js，
// 构建时按 `/* @inject <相对路径> */` 标记注入（保持源码可读、可 diff）。
//
// 注册 id 必须是包名：dsh 的 client-modules 用 stripClientSuffix(registration.id) 归一，
// "pkg/client" 与 "pkg" 同义，其它字符串一律对不上 boot 图的 row id。
//
// 运行：node scripts/build-client.mjs
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const ID = 'dsh-context-pipeline'

/** 注入标记 -> 实现文件（顺序即 client/index.js 里声明顺序） */
const PARTS = [
  ['/* @inject client/acp.js */', 'client/acp.js'],
  ['/* @inject client/work-continuity.js */', 'client/work-continuity.js'],
]

/** 源文件末尾那行 build 注释（及 ACP 的多余 exports.apply 赋值）由模板统一处理 */
const TRAILING_BUILD_COMMENT = /\n\/\/ build\.mjs[\s\S]*$/

let body = readFileSync(join(root, 'client', 'index.js'), 'utf8')

for (const [marker, rel] of PARTS) {
  const at = body.indexOf(marker)
  if (at < 0) throw new Error('build-client: client/index.js 里找不到注入标记 ' + marker)
  const pad = /[ \t]*$/.exec(body.slice(0, at))[0]
  const part = readFileSync(join(root, rel), 'utf8')
    .replace(TRAILING_BUILD_COMMENT, '')
    .trimEnd()
  const indented = part.split('\n').map((line) => (line.length ? pad + line : line)).join('\n')
  body = body.slice(0, at) + indented + body.slice(at + marker.length)
}

const bundle = [
  'window.__ModuleLoader__.load({',
  '\tid: "' + ID + '",',
  '\tfactory: (require) => {',
  '\t\tvar module = { exports: {} };',
  '\t\tvar exports = module.exports;',
  '\t\tObject.defineProperty(exports, Symbol.toStringTag, { value: "Module" });',
  body.split('\n').map((line) => (line.length ? '\t\t' + line : line)).join('\n'),
  '\t\texports.apply = apply;',
  '\t\treturn module.exports;',
  '\t}',
  '});',
  '',
].join('\n')

// 语法自检：编译但不执行（bundle 顶层会调用 window.__ModuleLoader__）
try {
  // eslint-disable-next-line no-new-func
  new Function(bundle)
} catch (error) {
  throw new Error('build-client: 产物语法错误：' + String(error?.message ?? error))
}

mkdirSync(join(root, 'lib'), { recursive: true })
writeFileSync(join(root, 'lib', 'client.js'), bundle, 'utf8')
console.log('lib/client.js written (' + bundle.length + ' bytes, id=' + ID + ')')
