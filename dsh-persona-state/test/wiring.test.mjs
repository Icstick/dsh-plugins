/** 接线守卫：apply 必须真的把 context 注册上去（dev-lessons 流程纪律 21 的同一思路）。 */
import test from "node:test"
import assert from "node:assert/strict"
import { apply, name, inject } from "../src/index.mjs"

function fakeCtx() {
  const registered = []
  const effects = []
  return {
    registered,
    effects,
    logger: { warn: () => {} },
    systemPrompt: { context: (c) => { registered.push(c); return () => {} } },
    effect: (fn, label) => { effects.push(label); const d = fn(); return d },
  }
}

test("导出面正确", () => {
  assert.equal(name, "persona-state")
  assert.deepEqual(inject, ["systemPrompt"])
})

test("apply 注册了一个 persona:state context，且 text 是函数", () => {
  const ctx = fakeCtx()
  apply(ctx, { dbPath: "C:/definitely/not/here.db" })
  assert.equal(ctx.registered.length, 1)
  assert.equal(ctx.registered[0].name, "persona:state")
  assert.equal(typeof ctx.registered[0].text, "function")
  assert.equal(ctx.registered[0].order, 200)
  assert.equal(ctx.effects[0], "persona-state.context()")
})

test("块头仍写明是 harness 记的（读不到库也成立）", () => {
  const ctx = fakeCtx()
  apply(ctx, { dbPath: "C:/definitely/not/here.db" })
  const t = ctx.registered[0].text({})
  assert.match(t, /harness 记的，不是她说的/)
})

test("enabled:false 时一个 context 都不注册", () => {
  const ctx = fakeCtx()
  apply(ctx, { enabled: false })
  assert.equal(ctx.registered.length, 0)
})

test("ctx 坏掉也不抛（把宿主带走的红线）", () => {
  assert.doesNotThrow(() => apply({ logger: { warn: () => {} } }, {}))
  assert.doesNotThrow(() => apply(null, {}))
})