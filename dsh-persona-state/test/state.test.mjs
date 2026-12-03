import test from "node:test"
import assert from "node:assert/strict"
import { buildStateText, normalizeWorkRow, localStamp, periodOf, orEmpty } from "../src/state.mjs"

const D = new Date(2026, 8, 27, 13, 33) // 2026-09-27 13:33 本地

test("localStamp 与时段", () => {
  assert.equal(localStamp(D), "2026-09-27 13:33 周日 下午")
  assert.equal(periodOf(new Date(2026, 8, 27, 2, 0)), "深夜")
  assert.equal(periodOf(new Date(2026, 8, 27, 20, 0)), "晚上")
})

test("块头写明是 harness 记的", () => {
  const t = buildStateText({ now: D, work: null })
  assert.match(t.split("\n")[0], /harness 记的，不是她说的/)
  assert.match(t, /读不到 work_state/)
})

test("有 work_state 时出状态/焦点/条数/最近一条", () => {
  const work = normalizeWorkRow({ status: "in_review", focus: "认知层", next_steps: JSON.stringify([{ text: "WP2 动态层" }, { text: "WP3 记忆层" }]), unresolved: JSON.stringify(["回填时机"]) })
  const t = buildStateText({ now: D, work })
  assert.match(t, /状态 in_review/)
  assert.match(t, /未完成 2 条/)
  assert.match(t, /未决 1 条/)
  assert.match(t, /待办首条：WP2 动态层/)
})

test("normalizeWorkRow 容错：非 JSON / 空 / null", () => {
  assert.equal(normalizeWorkRow(null).ok, false)
  assert.equal(normalizeWorkRow({ next_steps: null }).nextCount, 0)
  assert.equal(normalizeWorkRow({ next_steps: "不是 JSON" }).nextCount, 1)
})

test("超长截断且不吃掉块头", () => {
  const t = buildStateText({ now: D, work: null, maxChars: 40 })
  assert.ok(t.length <= 40)
  assert.match(t, /^运行状态/)
})

test("orEmpty 过滤空白", () => {
  assert.equal(orEmpty("   "), "")
  assert.equal(orEmpty("x"), "x")
})