// test/client-merge.test.mjs —— 合体包客户端产物的行为自检（不需要 DSH 运行时）。
//
// 验的是什么：lib/client.js 在「一个包只加载一份 client」的前提下，把两个设置页都挂上去。
// 判据（四条，缺一条说明合体没成）：
//   1. 注册 id 必须是包名 dsh-context-pipeline（stripClientSuffix 归一后要能对上 boot 图的 row）
//   2. 两半都摸到了 configForms，且拿的是各自**没改过的 entry id**（adaptive-context / work-continuity）
//   3. 两半都注册了 plugins.bundle.config，key 都是合体包名（否则「设置 → 插件」页看不到卡片）
//   4. 0.1.6 的 settings.section 两条也在（id/order/label 与源包一致），且面板能渲染出各自的标题
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const BUNDLE = readFileSync(join(ROOT, 'lib', 'client.js'), 'utf8')
const PKG_NAME = 'dsh-context-pipeline'

/** 极简 react 假件：够跑渲染，不求真跑 hooks。 */
const fakeReact = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
  useState: (init) => [init, () => {}],
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  Fragment: 'Fragment',
}

/** 把 texture 里的字符串全部收集出来（用于断言页面标题落进了元素树）。 */
function texts(node, out = []) {
  if (node == null) return out
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  // 函数组件就地展开：组合卡里包的是 Section 组件本身（h(Section) 不会调用它）
  if (typeof node === 'function') { texts(node(), out); return out }
  if (typeof node === 'object' && typeof node.type === 'function') { texts(node.type(node.props), out); return out }
  if (Array.isArray(node)) { for (const child of node) texts(child, out); return out }
  if (typeof node === 'object' && node.children) for (const child of node.children) texts(child, out)
  return out
}

/** 加载 lib/client.js，返回 {id, exports}。 */
function loadBundle() {
  let registration
  const window = { __ModuleLoader__: { load: (reg) => { registration = reg } } }
  const fakeRequire = (specifier) => {
    if (specifier === 'react') return fakeReact
    throw new Error('未预期的 require: ' + specifier)
  }
  // eslint-disable-next-line no-new-func
  new Function('window', 'require', BUNDLE)(window, fakeRequire)
  assert.ok(registration, 'lib/client.js 没有调用 window.__ModuleLoader__.load')
  return { registration, mod: registration.factory(fakeRequire) }
}

/**
 * 造一个够用的 client 侧 ctx：记录每个 slot 注册，configForms/settingsScope 都可选出现
 * （两半都是 fail-open 的命令式注入，缺服务就不注册——这里两条路径都走一遍）。
 */
function makeCtx({ withConfigForms = true, withSettingsScope = true } = {}) {
  const sections = []
  const bundleConfigs = []
  const formsAsked = []
  const snapshot = { value: {}, user: {}, writable: true }
  const ctx = {
    effect: (fn) => fn(),
    slots: {
      inject: (_name, fn) => fn(),
      register: (spec, component) => {
        if (spec.name === 'settings.section') sections.push({ spec, component })
        else if (spec.name === 'plugins.bundle.config') bundleConfigs.push({ spec, component })
        return () => {}
      },
    },
  }
  ctx.inject = (services, cb) => {
    if (services.includes('configForms') && withConfigForms) {
      // 两半都会先查服务本身的形状（whileServed + get），再拿 entry 的 form（subscribe + getSnapshot）
      ctx.configForms = {
        whileServed: (_ids, fn) => fn(),
        get: (entryId) => {
          formsAsked.push(entryId)
          return {
            subscribe: () => () => {},
            getSnapshot: () => snapshot,
            set: () => {},
          }
        },
      }
      cb(ctx)
    }
    if (services.includes('settingsScope') && withSettingsScope) {
      ctx.settingsScope = { bind: () => ({
        subscribe: () => () => {},
        getSnapshot: () => snapshot,
        set: () => {},
        unset: () => {},
      }) }
      cb(ctx)
    }
  }
  return { ctx, sections, bundleConfigs, formsAsked }
}

test('client 注册 id 是包名（boot 图按 stripClientSuffix 归一）', () => {
  const { registration } = loadBundle()
  assert.equal(registration.id, PKG_NAME)
  assert.equal(typeof registration.factory, 'function')
})

test('两半都导出 apply，静态 inject 只有 slots', () => {
  const { mod } = loadBundle()
  assert.equal(typeof mod.apply, 'function')
  assert.deepEqual(mod.inject, ['slots'])
})

test('0.1.7 路径：两半各按**自己的 entry id** 取 configForms，只注册一张组合卡', () => {
  const { mod } = loadBundle()
  const { ctx, bundleConfigs, formsAsked } = makeCtx({ withSettingsScope: false })
  mod.apply(ctx)
  assert.deepEqual(formsAsked, ['adaptive-context', 'work-continuity'])
  // 2026-11-20 契约变更：两半不再各自注册——同一 slot key 后注册的会覆盖先注册的，
  // 实测「设置 → 插件」页只剩 ACP 那组，WC 的配置无处可改。改由入口统一注册一张组合卡。
  assert.equal(bundleConfigs.length, 1)
  assert.equal(bundleConfigs[0].spec.key, PKG_NAME)
})

test('0.1.6 路径：两条 settings.section 都在，id/order/label 与源包一致', () => {
  const { mod } = loadBundle()
  const { ctx, sections } = makeCtx({ withConfigForms: false })
  mod.apply(ctx)
  const byId = Object.fromEntries(sections.map((s) => [s.spec.id, s.spec]))
  assert.deepEqual(Object.keys(byId).sort(), ['adaptive-context', 'work-continuity'])
  assert.equal(byId['adaptive-context'].order, 165)
  assert.equal(byId['adaptive-context'].label, '自适应上下文')
  assert.equal(byId['work-continuity'].order, 170)
  assert.equal(byId['work-continuity'].label, '工作连续性')
})

test('两个设置页的标题都在同一张组合卡里（不是各注册一张）', () => {
  const { mod } = loadBundle()
  const { ctx, bundleConfigs } = makeCtx()
  mod.apply(ctx)
  assert.equal(bundleConfigs.length, 1, '应当只有一张组合卡')
  const rendered = texts(bundleConfigs[0].component()).join('|')
  assert.ok(rendered.includes('自适应上下文（ACP）'), '组合卡里没有 ACP 标题: ' + rendered.slice(0, 120))
  assert.ok(rendered.includes('工作连续性（Work Continuity）'), '组合卡里没有 WC 标题')
})

test('任一服务缺失都不抛（fail-open）', () => {
  const { mod } = loadBundle()
  const { ctx } = makeCtx({ withConfigForms: false, withSettingsScope: false })
  assert.doesNotThrow(() => mod.apply(ctx))
})
