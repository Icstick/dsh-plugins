// client/index.js —— dsh-context-pipeline 的客户端入口（bundle-ready 源，构建后进 lib/client.js）。
//
// 为什么这么合：
//   DSH 的 client 是**包级唯一**的——一个包只有一份 exports["./client"]，
//   window.__ModuleLoader__.load({ id }) 里的 id 归一后必须等于包名。
//   两个设置页的源码都用顶层 const h / FIELDS / makeSection / apply，
//   直接拼在一个作用域里会撞名，所以各自包进一个函数作用域，
//   再由下面的 apply(ctx) 依次激活；任一页失败只 warn，不影响另一页（fail-open）。
//
// 两个页面源码在哪：
//   client/acp.js            <- ACP 仓的 client/index.js（逐字搬，仅 BUNDLE_KEY 改为合体包名）
//   client/work-continuity.js <- WC 仓的 client/index.js（同上）
//   由 scripts/build-client.mjs 在构建时按标记注入，见 scripts/sync-from-sources.cjs。
//
// BUNDLE_KEY 为什么必须是 'dsh-context-pipeline'：
//   「设置 → 插件」页按 bundle **包名**给 keyed slot 取 key（ui-plugin-manager:
//   renderSlot('plugins.bundle.config', …, { entryKey: pkg.name })），
//   写成旧包名的话两张卡片会挂到不存在的 bundle 上，页面上看不到。
//   entry id（ENTRY_ID）仍然分别是 adaptive-context / work-continuity —— 那个不能改。

/** ACP 设置页（client/acp.js 注入） */
function acpModule(require) {
  var exports = {}
  /* @inject client/acp.js */
  exports.apply = apply
  return exports
}

/** WC 设置页（client/work-continuity.js 注入） */
function workContinuityModule(require) {
  var exports = {}
  /* @inject client/work-continuity.js */
  exports.apply = apply
  return exports
}

/**
 * 合体包的 client 入口：依次激活两半。
 * @param {object} ctx - client 侧 cordis ctx（slots / configForms / settingsScope）
 */
function apply(ctx) {
  const halves = [
    ['adaptive-context', acpModule],
    ['work-continuity', workContinuityModule],
  ]
  const loaded = {}
  for (const [label, factory] of halves) {
    try {
      const mod = factory(require)
      if (!mod || typeof mod.apply !== 'function') throw new Error('模块没有导出 apply')
      // 两半各自跳过 bundle 卡：由本入口统一注册一张组合卡，避免同 key 后注册的覆盖先注册的。
      mod.apply(ctx, { skipBundleCard: true })
      loaded[label] = mod
    } catch (error) {
      try {
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn('[dsh-context-pipeline] ' + label + ' 设置页激活失败（fail-open）：' + String(error))
        }
      } catch { /* 日志本身绝不外抛 */ }
    }
  }
  registerCombinedBundleCard(ctx, loaded)
}

/**
 * 统一注册「插件」页的 bundle 配置卡：一张卡里两组表单（ACP + WC）。
 *
 * 为什么在这里：两半原先各自往 { name:'plugins.bundle.config', key:BUNDLE_KEY } 注册，
 * 同一 key 后注册的覆盖先注册的 —— 实测插件页只剩 ACP 那一组，WC 的配置无处可改。
 * 所以改成两半都不注册，由本入口取两个 entry 的 form 各造一个 Section，包进同一个组件。
 */
function registerCombinedBundleCard(ctx, loaded) {
  try {
    const acpExports = loaded['adaptive-context']
    const wcExports = loaded['work-continuity']
    if (!acpExports || !wcExports) return
    if (typeof acpExports.makeSection !== 'function' || typeof wcExports.makeSection !== 'function') return
    ctx.inject(['configForms'], (formsCtx) => {
      try {
        const forms = formsCtx.configForms
        if (!forms || typeof forms.whileServed !== 'function' || typeof forms.get !== 'function') return
        const acpForm = forms.get('adaptive-context')
        const wcForm = forms.get('work-continuity')
        if (!acpForm || typeof acpForm.subscribe !== 'function') return
        if (!wcForm || typeof wcForm.subscribe !== 'function') return
        const { createElement: h } = require('react')
        const AcpSection = acpExports.makeSection(acpForm)
        const WcSection = wcExports.makeSection(wcForm)
        if (typeof AcpSection !== 'function' || typeof WcSection !== 'function') return
        function CombinedBundleConfig() {
          return h(
            'div',
            { className: 'dsh-pipeline-bundle-config' },
            h(AcpSection),
            h('hr', { style: { margin: '20px 0 16px', border: 'none', borderTop: '1px solid rgba(255,255,255,0.08)' } }),
            h(WcSection),
          )
        }
        formsCtx.effect(() => forms.whileServed(['adaptive-context', 'work-continuity'], () => formsCtx.slots.inject('plugins.bundle.config', () => formsCtx.slots.register(
          { name: 'plugins.bundle.config', key: 'dsh-context-pipeline' },
          CombinedBundleConfig,
        ))), 'pipeline: combined bundle settings page')
      } catch { /* fail-open：组合卡注册失败不影响条目激活 */ }
    })
  } catch { /* fail-open：注入声明本身失败也不外抛 */ }
}

// 静态 inject 只有 slots：0.1.6 / 0.1.7 都提供，列上 settingsScope 会让条目在 0.1.7 上一直 pending。
// （两半各自的 configForms / settingsScope 都是命令式 ctx.inject，见各自源码。）
exports.inject = ['slots']
