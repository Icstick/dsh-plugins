// test/inject-contract.test.mjs — 0.2.3-alpha.3 契约：引擎构造依赖 sessionProjections
//
// 背景（2026-12-02 C 机实证）：官方 BasicCompactionEngine 构造时
//   this.answeredRoute = this.ctx.sessionProjections.register(answeredRouteProjectionDefinition)
// 官方 summarize() 第一行 await 它读 stateOf。行 inject 缺 sessionProjections 时，cordis
// 不会等 session-projection 就绪：服务晚到 → 构造抛错 → apply 的 catch 吞成「旁路模式」，
// 但 super(ctx) 已注册半初始化的 ctx.compaction。自动压缩因此静默停摆，/compact 则会
// 报 "Cannot read properties of undefined (reading 'stateOf')"。
//
// 这两条断言把契约钉在源码上：类声明与 bundle patch 行，两条装载路径都要。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { MaidCompactionEngine } from '../../src/context-maid/engine.mjs'

test('MaidCompactionEngine.static inject 含 sessionProjections', () => {
  assert.ok(Array.isArray(MaidCompactionEngine.inject), 'static inject 必须是数组')
  for (const name of ['llm', 'tokenMeter', 'sessions', 'sessionProjections']) {
    assert.ok(MaidCompactionEngine.inject.includes(name), 'inject 缺 ' + name)
  }
})

test('bundle patch 的 context-maid 行声明了 sessionProjections', () => {
  const yml = readFileSync(new URL('../../cordis.patch.yml', import.meta.url), 'utf8')
  const lines = yml.split('\n')
  const idx = lines.findIndex((l) => /^\s*-\s*id:\s*context-maid\s*$/.test(l))
  assert.ok(idx >= 0, 'cordis.patch.yml 里找不到 context-maid 行')
  const injectLine = lines.slice(idx, idx + 25).find((l) => /^\s*inject:/.test(l))
  assert.ok(injectLine, 'context-maid 行缺 inject 声明')
  assert.ok(injectLine.includes('sessionProjections'), 'inject 行缺 sessionProjections：' + injectLine.trim())
})
