// test/smoke.test.mjs — M1 骨架 smoke 测试
import { test } from 'node:test'
import assert from 'node:assert/strict'

test('模块可加载且导出契约完整', async () => {
  const mod = await import('../../src/context-maid/index.mjs')
  assert.equal(mod.name, 'context-maid')
  assert.equal(typeof mod.apply, 'function')
  assert.ok(mod.Config, 'Config schema 存在')
})

test('Config 默认值符合设计（实例化验证）', async () => {
  const { Config } = await import('../../src/context-maid/index.mjs')
  // schemastery：解析默认值（无输入 → 全默认）
  const cfg = Config()
  assert.equal(cfg.enabled, true)
  assert.equal(cfg['trigger.userRatio'], 0.4)
  assert.equal(cfg['trigger.eventSlim'], true) // M5 落地即瘦身默认开
  assert.equal(cfg['sweep.enabled'], false)
  assert.equal(cfg['sweep.aggressive'], false)
  assert.equal(cfg['summarization.provider'], '')
  assert.equal(cfg['pin.enabled'], true)
  assert.equal(cfg['archive.enabled'], true)
  // M9/M10（2026-10-26）：doctrine 默认开；增量折叠默认关（改压缩区间的机制不默认启用）
  assert.equal(cfg['doctrine.enabled'], true)
  assert.equal(cfg['fold.incremental'], false)
  assert.equal(cfg['fold.growthTokens'], 20000)
  assert.equal(cfg['fold.incrementalFloorRatio'], 0.45)
})
