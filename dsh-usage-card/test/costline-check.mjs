// test/costline-check.mjs —— O1 开销行验收：格式化 / 增量 / 接线 / fail-open
//
// 为什么三段都验（dev-lessons 第 21 条的教训：模块级测试全绿但接线从未插入 = 假绿）：
//   1. 纯函数：格式化规则（缺段不写、不抹零、不猜窗口）；
//   2. 增量：上一步 cacheRead 的三条边界（首见 / 同一步重复求值 / 回退）；
//   3. 接线：真的调 apply(ctx, config)，看 provider 有没有被注册进 systemPrompt，
//      并拿一份像真的 AssembleContext 去求值 —— 包括投影炸了、还没用量、无会话三种降级。
//
// provider 的铁律是「永不抛」：所以这里每一条降级路径都断言「不抛 + 落到预期的那一种输出」。
import assert from 'node:assert/strict'
import { apply, SETTINGS_DEFAULTS } from '../src/index.mjs'
import {
  COST_TAG, UNAVAILABLE, createCostLine, createStepDelta,
  fmtContext, fmtTokens, fmtUsd, formatCostLine, resolveWindow, sessionIdOf, sessionOf,
} from '../src/costline.mjs'

let pass = 0
const failures = []
const t = async (name, fn) => {
  try { await fn(); pass++; console.log('  ok  ' + name) }
  catch (e) { failures.push(name); console.log('  FAIL ' + name + ' → ' + (e?.message ?? e)) }
}

console.log('纯函数 · 格式化')
await t('fmtUsd：不足一分不抹成 0.00，非数返回 null', () => {
  assert.equal(fmtUsd(0), '0.00')
  assert.equal(fmtUsd(0.42), '0.42')
  assert.equal(fmtUsd(0.004), '0.004')
  assert.equal(fmtUsd(0.0002), '<0.001')
  assert.equal(fmtUsd(Number.NaN), null)
  assert.equal(fmtUsd(null), null)
})
await t('fmtTokens：原数 / 9.5k / 148k，负数拒绝', () => {
  assert.equal(fmtTokens(999), '999')
  assert.equal(fmtTokens(9500), '9.5k')
  assert.equal(fmtTokens(10000), '10k')
  assert.equal(fmtTokens(148000), '148k')
  assert.equal(fmtTokens(-1), null)
})
await t('fmtContext：有窗口给百分比，没窗口照实给 token（不猜窗口）', () => {
  assert.equal(fmtContext(148000, 250000), '59%')
  assert.equal(fmtContext(148000, 0), '148k')
  assert.equal(fmtContext(148000, Number.NaN), '148k')
})

console.log('纯函数 · 行')
await t('缺哪段不写哪段；全缺时整行不出现', () => {
  assert.equal(formatCostLine(null), '')
  assert.equal(formatCostLine({}), '')
  assert.equal(formatCostLine({ usd: 0.42, contextTokens: 148000 }), COST_TAG + ' 本会话累计 0.42 USD ｜ 上下文 148k')
  assert.equal(
    formatCostLine({ usd: 0.42, stepCacheRead: 148000, contextTokens: 148000 }),
    COST_TAG + ' 本会话累计 0.42 USD ｜ 上一步 cacheRead 148k ｜ 上下文 148k',
  )
})
await t('读不到写「(取不到)」，与「还没有用量」（空串）分得开', () => {
  assert.equal(formatCostLine({ hardFail: true }), COST_TAG + ' ' + UNAVAILABLE)
})
await t('stepCacheRead=0 不写（没发过请求 ≠ 读了 0 缓存）', () => {
  assert.equal(formatCostLine({ usd: 1, stepCacheRead: 0 }), COST_TAG + ' 本会话累计 1.00 USD')
})
await t('未定价时标注，不假装算得出钱', () => {
  assert.equal(formatCostLine({ usd: 1.5, unpriced: true }), COST_TAG + ' 本会话累计 1.50 USD（部分未定价）')
})
await t('金额取不到但上下文读得到 → 只写能写的', () => {
  assert.equal(formatCostLine({ usdUnavailable: true, contextTokens: 148000 }), COST_TAG + ' 本会话累计 ' + UNAVAILABLE + ' ｜ 上下文 148k')
})

await t('resolveWindow：实测优先于配置；都没有就是 0（不猜）', () => {
  assert.equal(resolveWindow({ window: 1000000 }, 250000), 1000000)
  assert.equal(resolveWindow({ window: 0 }, 250000), 250000)
  assert.equal(resolveWindow({}, () => 500000), 500000)
  assert.equal(resolveWindow({}, 0), 0)
  assert.equal(resolveWindow({ window: Number.NaN }, Number.NaN), 0)
})

console.log('增量 · 上一步 cacheRead')
await t('第一次见到会话 → null（不拿累计值冒充上一步）', () => {
  const d = createStepDelta()
  assert.equal(d.note('a', 900000), null)
})
await t('第二次 → 差值', () => {
  const d = createStepDelta()
  d.note('a', 900000)
  assert.equal(d.note('a', 1048000), 148000)
})
await t('同一步里重复求值 → 沿用上次结论，不把增量算成 0', () => {
  const d = createStepDelta()
  d.note('a', 0)
  assert.equal(d.note('a', 148000), 148000)
  assert.equal(d.note('a', 148000), 148000)
  assert.equal(d.note('a', 148000), 148000)
})
await t('投影回退（增量为负）→ 认作不知道，基线重置', () => {
  const d = createStepDelta()
  d.note('a', 500)
  assert.equal(d.note('a', 400), null)
  assert.equal(d.note('a', 900), 500)
})
await t('坏输入不抛：空 id / 非数 / 负数', () => {
  const d = createStepDelta()
  assert.equal(d.note('', 10), null)
  assert.equal(d.note(undefined, 10), null)
  assert.equal(d.note('a', Number.NaN), null)
  assert.equal(d.note('a', -5), null)
})
await t('会话数有上限（长驻进程不涨内存）', () => {
  const d = createStepDelta({ max: 3 })
  for (const id of ['a', 'b', 'c', 'd']) d.note(id, 1)
  assert.equal(d.size(), 3)
})

console.log('会话解析 · 容忍字段缺席')
await t('sessionOf：没有 agent / agent 没有 session / session 没有 id → null', () => {
  assert.equal(sessionOf(undefined), null)
  assert.equal(sessionOf({}), null)
  assert.equal(sessionOf({ agent: {} }), null)
  assert.equal(sessionOf({ agent: { session: {} } }), null)
  assert.equal(sessionIdOf({ header: { id: 'x' } }), 'x')
  assert.equal(sessionIdOf({ id: 'y' }), 'y')
  assert.equal(sessionIdOf(null), '')
})

console.log('接线 · systemPrompt.context')

const FAKE_ID = 'sess-o1'
const fakeSession = { header: { id: FAKE_ID } }

/** 造一个假宿主 ctx（形状对齐 dsh-system-prompt 的注册面）。 */
function mount({ window: win = 0, withInject = true, trace } = {}) {
  const registeredContexts = []
  const registeredRoutes = []
  const listeners = new Map()
  const effects = []
  const injected = []
  const state = {
    tokenUsage: { uncachedInputTokens: 1000, cacheReadTokens: 9000, cacheWriteTokens: 0, outputTokens: 500 },
    breakdown: { systemTokens: 4000, toolsTokens: 3000, messageTokens: 2000 },
    asOfSeq: 1,
    projectionThrows: false,
    meterThrows: false,
    /** contextPressure 投影（实测一对：分子与分母同口径）。默认给 null = 拿不到。 */
    pressure: null,
  }
  const values = {
    ...SETTINGS_DEFAULTS, fxAuto: false,
    costLine: true, costLineWindow: win, costLineOrder: 240, costLineTrace: false,
  }
  const ctx = {
    config: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { get: () => v }])),
    webServer: { register: (spec) => { registeredRoutes.push(spec); return () => {} } },
    sessionProjections: {
      snapshot: () => {
        if (state.projectionThrows) throw new Error('projection down')
        return {
          asOfSeq: state.asOfSeq,
          values: state.tokenUsage == null
            ? { contextBreakdown: state.breakdown, ...(state.pressure == null ? {} : { contextPressure: state.pressure }) }
            : {
              tokenUsage: state.tokenUsage,
              contextBreakdown: state.breakdown,
              modelSelection: { lastUsed: { model: 'deepseek-flash' } },
              ...(state.pressure == null ? {} : { contextPressure: state.pressure }),
            },
        }
      },
    },
    tokenMeter: {
      measure: () => {
        if (state.meterThrows) throw new Error('meter down')
        return { nodes: [], logRevision: 1 }
      },
    },
    connection: { requestRejection: () => undefined },
    settings: { update: async () => {} },
    sessions: { get: (id) => (id === FAKE_ID ? fakeSession : undefined) },
    logger: { warn: () => {} },
    on: (name, fn) => { listeners.set(name, fn); return () => {} },
    effect: (fn) => { const d = fn(); if (typeof d === 'function') effects.push(d) },
  }
  if (withInject) {
    ctx.inject = (deps, callback) => {
      injected.push(deps)
      callback({ effect: ctx.effect, systemPrompt: { context: (c) => { registeredContexts.push(c); return () => {} } } })
      return { dispose() {} }
    }
  }
  apply(ctx, ctx.config)
  const entry = registeredContexts.find((c) => c.name === 'usage:cost')
  const render = trace === undefined ? undefined : trace
  return { ctx, entry, registeredContexts, registeredRoutes, listeners, effects, injected, state, render }
}

await t('apply 注册了 usage:cost，且声明依赖 systemPrompt', () => {
  const m = mount()
  assert.ok(m.entry, '没有注册 usage:cost')
  assert.equal(typeof m.entry.text, 'function')
  assert.equal(m.entry.order, 240)
  assert.deepEqual(m.injected[0], ['systemPrompt'])
  assert.equal(m.registeredRoutes.length, 5, '五条既有路由仍要照常注册')
})

await t('第一次求值：给累计与上下文，但不编「上一步」', () => {
  const m = mount()
  const line = m.entry.text({ agent: { session: fakeSession } })
  assert.ok(line.startsWith(COST_TAG + ' '), line)
  assert.match(line, /本会话累计 [^｜]+ USD/, line)   // 金额可能小到 <0.001，形状对就行
  // 归因总量优先（这里 measure 给的节点为空 → 只剩工具 schema 的 3000）；
  // 「退回 contextBreakdown 的 9k」由下面 tokenMeter 炸了那条覆盖。
  assert.match(line, /上下文 3k/, line)
  assert.ok(!line.includes('cacheRead'), '首见不该有上一步数字：' + line)
})

await t('第二次求值（累计涨了 148k）：出现「上一步 cacheRead 148k」', () => {
  const m = mount()
  m.entry.text({ agent: { session: fakeSession } })
  m.state.tokenUsage = { uncachedInputTokens: 1000, cacheReadTokens: 157000, cacheWriteTokens: 0, outputTokens: 500 }
  m.state.asOfSeq = 2
  const line = m.entry.text({ agent: { session: fakeSession } })
  assert.match(line, /上一步 cacheRead 148k/, line)
})

await t('同一步里重复求值 → 同一行（幂等）', () => {
  const m = mount()
  m.entry.text({ agent: { session: fakeSession } })
  m.state.tokenUsage = { uncachedInputTokens: 1000, cacheReadTokens: 157000, cacheWriteTokens: 0, outputTokens: 500 }
  const a = m.entry.text({ agent: { session: fakeSession } })
  const b = m.entry.text({ agent: { session: fakeSession } })
  assert.equal(a, b)
})

await t('投影炸了 → 写「(取不到)」，不抛', () => {
  const m = mount()
  m.state.projectionThrows = true
  const line = m.entry.text({ agent: { session: fakeSession } })
  assert.equal(line, COST_TAG + ' ' + UNAVAILABLE)
})

await t('tokenMeter 炸了 → 退回 contextBreakdown，行还在', () => {
  const m = mount()
  m.state.meterThrows = true
  const line = m.entry.text({ agent: { session: fakeSession } })
  assert.ok(line.startsWith(COST_TAG + ' '), line)
  assert.match(line, /上下文 9k/, line)
})

await t('还没有用量 → 整行不出现（安静，不报 (取不到)）', () => {
  const m = mount()
  m.state.tokenUsage = null
  assert.equal(m.entry.text({ agent: { session: fakeSession } }), '')
})

await t('拿不到会话（裸 assemble / 无 agent / 异形输入）→ 空串，不抛', () => {
  const m = mount()
  assert.equal(m.entry.text(), '')
  assert.equal(m.entry.text({}), '')
  assert.equal(m.entry.text({ agent: {} }), '')
  assert.equal(m.entry.text({ agent: { session: {} } }), '')
  assert.equal(m.entry.text({ agent: { id: 'not-loaded' } }), '')
  assert.equal(m.entry.text({ agent: { session: { get header() { throw new Error('hostile') } } } }), '')
})

await t('配了 costLineWindow → 显示百分比', () => {
  const m = mount({ window: 250000 })
  const line = m.entry.text({ agent: { session: fakeSession } })
  assert.match(line, /上下文 \d+%/, line)
})

await t('contextPressure 实测一对 → 百分比来自同口径（分子分母都来自该投影）', () => {
  const m = mount()
  m.state.pressure = { contextWindow: 1000000, pressureTokens: 244000, projectedTokens: 250000 }
  const line = m.entry.text({ agent: { session: fakeSession } })
  assert.match(line, /上下文 25%/, line)
})

await t('contextPressure 缺 contextWindow → 退回 token 数，不拿别的分母硬凑百分比', () => {
  const m = mount()
  m.state.pressure = { pressureTokens: 250000 }
  const line = m.entry.text({ agent: { session: fakeSession } })
  assert.match(line, /上下文 250k/, line)
})

await t('contextPressure 完全缺席 → 退回估算口径，且不带窗口（估算分子配实测分母会低报）', () => {
  const m = mount()
  m.state.pressure = null
  const line = m.entry.text({ agent: { session: fakeSession } })
  assert.match(line, /上下文 3k/, line)
  assert.ok(!/%/.test(line), '估算口径不该出百分比：' + line)
})

await t('配置窗口仍然管用（人工指定单位；实测缺席时的兜底）', () => {
  const m = mount({ window: 1000000 })
  m.state.pressure = null
  const line = m.entry.text({ agent: { session: fakeSession } })
  assert.match(line, /上下文 \d+%/, line)
})

await t('宿主没有 ctx.inject（老形状）→ 不注册也不抛，卡片照常', () => {
  const m = mount({ withInject: false })
  assert.equal(m.entry, undefined)
  assert.equal(m.registeredRoutes.length, 5)
})

await t('provider：readFacts 抛 → 落到「(取不到)」（可观测的降级，不是静默空）', () => {
  const render = createCostLine({ readFacts: () => { throw new Error('boom') } })
  assert.equal(render({ agent: { session: fakeSession } }), COST_TAG + ' ' + UNAVAILABLE)
})
await t('provider：trace 抛不影响返回', () => {
  const render = createCostLine({
    readFacts: () => ({ usd: 1, contextTokens: 1000 }),
    trace: () => { throw new Error('trace down') },
  })
  assert.equal(render({ agent: { session: fakeSession } }), COST_TAG + ' 本会话累计 1.00 USD ｜ 上下文 1k')
})

if (failures.length > 0) {
  console.log('\nFAILED ' + failures.length + '/' + (pass + failures.length))
  for (const f of failures) console.log('  - ' + f)
  process.exitCode = 1
} else {
  console.log('\nall ' + pass + ' checks passed')
}
