#!/usr/bin/env node
// dsh-persona-spinner-yuki —— 把 phrases/yuki.txt 嵌进 client.js 的 PHRASES 生成区。
//
//   node build.mjs           重新生成 client.js（就地改写生成区，其余行不动）
//   node build.mjs --check   只校验是否已同步；不同步则 exit 1
//
// 这是**只改短语**时的快捷路径：改 txt → 跑这个 → client.js 写盘即被 client-hmr
// 捕获，浏览器当场换掉（不用重启宿主）。改逻辑请改 _shared/persona-spinner/templates 再跑 make.mjs。

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const PHRASES = join(here, 'phrases', 'yuki.txt')
const CLIENT = join(here, 'client.js')

const BEGIN = '    // >>> PHRASES:BEGIN'
const END = '    // <<< PHRASES:END'

function readTable() {
  const raw = readFileSync(PHRASES, 'utf8')
  const out = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    out.push(trimmed)
  }
  if (out.length === 0) throw new Error('phrases/yuki.txt 是空的')
  const seen = new Set()
  for (const phrase of out) {
    if (seen.has(phrase)) throw new Error('phrases/yuki.txt 有重复短语: ' + phrase)
    seen.add(phrase)
  }
  return out
}

function render(table) {
  const lines = [BEGIN + ' —— 本区由 build.mjs 从 phrases/yuki.txt 生成，勿手改（改短语请改 txt 再跑 build）']
  lines.push('    var PHRASES = [')
  for (const phrase of table) lines.push("      '" + phrase.replaceAll('\\', '\\\\').replaceAll("'", "\\'") + "',")
  lines.push('    ]')
  lines.push(END)
  return lines.join('\n')
}

function splice(source, block) {
  const begin = source.indexOf(BEGIN)
  const end = source.indexOf(END)
  if (begin === -1 || end === -1) throw new Error('client.js 里找不到 PHRASES 生成区标记')
  if (end < begin) throw new Error('client.js 的 PHRASES 标记顺序反了')
  return source.slice(0, begin) + block + source.slice(end + END.length)
}

const block = render(readTable())
const current = readFileSync(CLIENT, 'utf8')
const next = splice(current, block)
const check = process.argv.includes('--check')

if (next === current) {
  console.log('build.mjs: client.js 已是最新（' + String(readTable().length) + ' 句）')
  process.exit(0)
}
if (check) {
  console.error('build.mjs --check: client.js 与 phrases/yuki.txt 不同步，跑 node build.mjs 重新生成')
  process.exit(1)
}
writeFileSync(CLIENT, next)
console.log('build.mjs: 已重新生成 client.js（' + String(readTable().length) + ' 句）')
