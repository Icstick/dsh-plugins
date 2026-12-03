// dsh-session-tab —— 浏览器半侧（client bundle）
// 在右侧栏打开任意一个会话，与中屏并排看两个会话。
//
// 为什么不做「中屏左右各半」：main 面板由 AppFrame 单选渲染（activePanelId ?? 'conversation'），
// 遮蔽它拿不到随附会话面板在渲染时提供的那套上下文（视图状态/宽度控制/composer chain），
// 结果是被遮蔽的工厂只返回空 —— 这条路实测走过，代价在此。
// 右栏页签是官方支持的形态：ui-subagent 用同一条路显示子会话。
//
// 接缝（照随附包 ui-plan / ui-subagent 的写法）：
//   类型注册  ctx.sidebarRightTabs.register({ id, kind, patterns, priority, canOpen, title })
//   内容座位  slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID })
//   标题座位  slots.register({ name: 'sidebar.right.pane.tab.title', key: TAB_ID })
//   打开      ctx.sidebarRight.openResource('dsh-resource://session-tab/<sessionId>')
window.__ModuleLoader__.load({
  id: 'dsh-session-tab',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    var React = require('react')
    var h = React.createElement

    exports.name = 'dsh-session-tab'
    exports.inject = ['slots', 'sessions', 'sidebarRight', 'sidebarRightTabs', 'locale']

    var TAB_ID = '@local/dsh-session-tab'
    var NS = 'sessionTab'
    var ADDR = 'dsh-resource://session-tab/'
    var SOURCE = 'sessionTab'
    var MENU_SLOT = 'sidebar.workspaces.session.menu.item'
    var BODY_SLOT = 'sidebar.right.pane.tab'
    var TITLE_SLOT = 'sidebar.right.pane.tab.title'
    var CONTENT_SLOT = 'session-tab.conversation'

    var DICT = {
      zh: {
        menuOpen: '在右栏打开',
        tabTitle: '会话',
        unavailable: '这个会话现在打不开。',
        waiting: '正在打开会话…',
      },
      en: {
        menuOpen: 'Open in right pane',
        tabTitle: 'Session',
        unavailable: 'This session cannot be opened right now.',
        waiting: 'Opening session…',
      },
    }

    var CSS = [
      '[data-dsh-session-tab] { height: 100%; min-height: 0; display: grid; grid-template-rows: minmax(0, 1fr); overflow: hidden; }',
      '.dst-placeholder { display: flex; align-items: center; justify-content: center; padding: 24px; text-align: center; font: 12px/1.7 ui-sans-serif, system-ui, sans-serif; color: var(--dsw-alias-label-tertiary, rgba(128,128,128,.9)); }',
      '[data-dsh-session-tab-menu] { display: block; width: 100%; text-align: left; cursor: pointer; font: inherit; color: inherit; padding: 6px 10px; border: 0; border-radius: 6px; background: transparent; }',
      '[data-dsh-session-tab-menu]:hover { background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,.16)); }',
    ].join('\n')

    function parseAddress(address) {
      var s = String(address === undefined || address === null ? '' : address)
      if (s.slice(0, ADDR.length) !== ADDR) return null
      var id = s.slice(ADDR.length)
      return id === '' ? null : id
    }

    exports.apply = function (ctx) {
      // ── 样式 ──
      var styleEl = document.createElement('style')
      styleEl.setAttribute('data-plugin', 'dsh-session-tab')
      styleEl.textContent = CSS
      ;(document.head || document.documentElement).appendChild(styleEl)
      ctx.effect(function () { return function () { try { styleEl.remove() } catch (e0) {} } }, 'dsh-session-tab: styles')

      var sessions = null
      try { sessions = ctx.get('sessions') } catch (e1) {}
      var t = ctx.locale.bind(NS)

      // ── ① 字典 ──
      ctx.effect(function () { return ctx.locale.register(NS, DICT) }, 'dsh-session-tab: dictionaries')

      // ── ② 页签类型 ──
      ctx.effect(function () {
        return ctx.sidebarRightTabs.register({
          id: TAB_ID,
          kind: 'session-tab',
          patterns: [ADDR + '**'],
          priority: 'builtin',
          canOpen: function (address) { return parseAddress(address) !== null },
          title: function () { return t('tabTitle') },
        })
      }, 'dsh-session-tab: sidebar type')

      // ── ③ 会话内容：一个 session 作用域的子槽，由 body 渲染 ──
      // 照 ui-subagent 的 ConversationSlotPanel：
      // renderFactorySlot('conversation.content', {...}, { slots: { views: ... } })
      function FixedChatView(props) {
        return h(React.Fragment, null, props.renderSlot('conversation.session', { view: 'chat' }))
      }

      function SessionContent(props) {
        return props.renderFactorySlot('conversation.content', {
          variant: 'embedded',
          phase: 'active',
          hero: false,
        }, {
          slots: { views: FixedChatView },
        })
      }

      ctx.effect(function () {
        return ctx.slots.inject(CONTENT_SLOT, function () {
          return ctx.slots.register({ name: CONTENT_SLOT, locale: NS }, SessionContent)
        })
      }, 'dsh-session-tab: session content')

      // ── ④ body：解析 address → retain → 显式 SessionProvider → 渲染内容 ──
      function useRetained(target) {
        var pair = React.useState({ status: 'none' })
        var slot = pair[0]
        var setSlot = pair[1]
        React.useEffect(function () {
          if (target === null || target === undefined || target === '') {
            setSlot({ status: 'none' })
            return undefined
          }
          if (sessions === null || sessions === undefined) {
            setSlot({ status: 'failed', sessionId: target })
            return undefined
          }
          var reference
          try {
            reference = sessions.retain(target, { source: SOURCE })
          } catch (error) {
            setSlot({ status: 'failed', sessionId: target })
            return undefined
          }
          setSlot({ status: 'ready', sessionId: target, reference: reference })
          return function () { try { reference.release() } catch (e2) {} }
        }, [target])
        if (slot.sessionId !== undefined && slot.sessionId !== target) return { status: 'pending' }
        return slot
      }

      /** 渲染兜底：条目渲染抛错时 React 会静默丢弃整棵子树，对外只表现为「界面没变」。 */
      class Boundary extends React.Component {
        constructor(props) {
          super(props)
          this.state = { err: null }
        }
        static getDerivedStateFromError(error) { return { err: error } }
        render() {
          if (this.state.err !== null) {
            return h('div', { className: 'dst-placeholder' },
              'session-tab 渲染出错：' + String(this.state.err && this.state.err.message))
          }
          return this.props.children
        }
      }

      function TabBody(props) {
        var info = props.useTabInfo()
        var sessionId = parseAddress(info && info.tab ? info.tab.contentId : null)
        var state = useRetained(sessionId)
        var body
        if (sessionId === null) {
          body = h('div', { className: 'dst-placeholder' }, t('unavailable'))
        } else if (state.status === 'failed') {
          body = h('div', { className: 'dst-placeholder' }, t('unavailable'))
        } else if (state.status === 'ready') {
          body = h(props.SessionProvider, { session: state.reference }, props.renderSlot(CONTENT_SLOT, {}))
        } else {
          body = h('div', { className: 'dst-placeholder' }, t('waiting'))
        }
        return h('div', { 'data-dsh-session-tab': '' }, body)
      }

      function TabBodySafe(props) {
        return h(Boundary, null, h(TabBody, props))
      }

      function TabTitle(props) {
        var info = props.useTabInfo()
        var sessionId = parseAddress(info && info.tab ? info.tab.contentId : null)
        if (sessionId === null) return h('span', null, t('tabTitle'))
        var list = props.useSessions(function (snapshot) { return snapshot })
        var row = list && list.byId ? list.byId[sessionId] : undefined
        var title = row && row.displayTitle ? row.displayTitle : String(sessionId).slice(0, 8)
        return h('span', { title: title }, title)
      }

      ctx.effect(function () {
        return ctx.slots.inject(BODY_SLOT, function () {
          return ctx.slots.register({
            name: BODY_SLOT,
            key: TAB_ID,
            locale: NS,
            // 必须声明 children，框架才会把 renderSlot 座位下发到这个条目上。
            // 漏了它的症状是 render 里 props.renderSlot is not a function。
            children: { [CONTENT_SLOT]: { kind: 'single', scope: 'session' } },
          }, TabBodySafe)
        })
      }, 'dsh-session-tab: tab body')

      ctx.effect(function () {
        return ctx.slots.inject(TITLE_SLOT, function () {
          return ctx.slots.register({ name: TITLE_SLOT, key: TAB_ID, locale: NS }, TabTitle)
        })
      }, 'dsh-session-tab: tab title')

      // ── ⑤ 入口：会话右键菜单「在右栏打开」 ──
      ctx.effect(function () {
        return ctx.slots.inject(MENU_SLOT, function () {
          return ctx.slots.register({
            name: MENU_SLOT,
            id: 'open-in-session-tab',
            order: 520,
            locale: NS,
          }, function (itemProps) {
            var menu = itemProps.useMenuOpenState()
            var setMenuOpen = menu[1]
            return h('button', {
              type: 'button',
              role: 'menuitem',
              'data-dsh-session-tab-menu': '',
              onClick: function () {
                setMenuOpen(false)
                try {
                  ctx.sidebarRight.openResource(ADDR + String(itemProps.sessionId))
                } catch (e3) {}
              },
            }, itemProps.t('menuOpen'))
          })
        })
      }, 'dsh-session-tab: session menu entry')
    }

    return module.exports
  },
})
