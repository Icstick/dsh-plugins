// test/footer-row-check.mjs —— 侧栏底部那一行的共存契约（不起浏览器）
//
// 背景：宿主把 sidebar.footer.action 渲染成 display:flex 的**一行**（SidebarRoot.module.css
// .footerActions{display:flex}，nowrap），一格一个插件。本机这一行上同时坐着催更姬和
// 用量卡片，两边都按「占满整行」设计。nowrap 的行里只能对半压扁：
// 2026-10-13 实测侧栏 279px（行宽 255px）时，催更姬按钮被压到 62px、标签折断成两行，
// 卡片四桶标签每行只剩一个字。
//
// 修法是允许这一行换行：谁要整行谁自己占一行。这里守住三件事：
//   1) 卡片仍然声明「我要整行」（width:100%）；
//   2) 卡片/环渲染时带上那段共存规则，且锚在宿主公开的 data-slot 属性上（不是哈希类名）；
//   3) 折叠态（rail）不吃额外宽度、不留硬下限，56px 竖条不会被撑爆。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const source = readFileSync(join(root, 'client', 'index.js'), 'utf8')

// 只认 type/props 的 createElement 桩：拿到节点后直接调组件函数读 style，
// 不必真跑 React 渲染，也不必起浏览器。
const h = (type, props, ...children) => ({
  type,
  props: { ...(props ?? {}), children: children.length <= 1 ? children[0] : children },
})
const React = {
  createElement: h,
  Component: class { constructor(props) { this.props = props ?? {}; this.state = {} } setState() {} },
  useState: (initial) => [initial, () => {}],
  useEffect: () => {},
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
}
const module_ = { exports: {} }
new Function('require', 'module', 'exports', source)(
  (id) => { if (id === 'react') return React; throw new Error('unexpected require: ' + id) },
  module_, module_.exports,
)

let pass = 0
const t = (name, fn) => { fn(); pass++; console.log('  ok  ' + name) }

const registered = []
const ctx = {
  slots: { inject: (name, fn) => fn(), register: (spec, component) => { registered.push({ spec, component }) } },
  effect: (fn) => { fn() },
  configForms: { whileServed: () => () => {}, get: () => ({}) },
}
module_.exports.apply(ctx)

const footer = registered.find((r) => r.spec.name === 'sidebar.footer.action')
t('卡片挂在 sidebar.footer.action 这一格上', () => {
  assert.ok(footer, '没有注册 sidebar.footer.action')
  assert.equal(footer.spec.id, 'usage-card')
})

/** 把槽位组件一路调到最外层元素节点。 */
function leafNode(wide) {
  const outer = footer.component({ wide })            // withBoundary(...)
  const boundary = new outer.type(outer.props)        // CardBoundary
  const inner = boundary.render()                     // h(UsageCardSlot, props)
  const slot = inner.type(inner.props)                // h(Card | Ring, ...)
  return slot.type(slot.props)                        // 最外层 div
}
const childList = (node) => [].concat(node.props.children ?? []).filter(Boolean)
const styleTextOf = (node) => {
  const styleNode = childList(node).find((c) => c && c.type === 'style')
  assert.ok(styleNode, '最外层应带上共存规则的 <style>')
  return [].concat(styleNode.props.children ?? []).join('')
}

t('宽态：卡片声明「我要整行」', () => {
  const style = leafNode(true).props.style
  assert.equal(style.width, '100%', '卡片要占满整行，靠同行换行规则与别格各占一行')
  assert.equal(style.boxSizing, 'border-box')
  assert.equal(style.flex, undefined)
})

t('共存规则：允许 footer 那一行换行，锚点是 data-slot 而不是哈希类名', () => {
  const css = styleTextOf(leafNode(true))
  assert.match(css, /div:has\(>\s*\[data-slot="sidebar\.footer\.action"\]\)/, '选择器应锚在槽位属性上')
  assert.match(css, /flex-wrap:\s*wrap/)
})

t('折叠态（rail）：环同样带规则，但不吃额外宽度、不留硬下限', () => {
  const node = leafNode(false)
  const style = node.props.style
  assert.equal(style.minWidth, undefined, 'rail 态不该有 min-width')
  assert.equal(style.width, undefined)
  assert.match(styleTextOf(node), /flex-wrap:\s*wrap/)
})

console.log('footer-row: ' + pass + ' 项通过')
