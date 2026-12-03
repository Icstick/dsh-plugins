// dsh-chibi-decor v6 —— 浏览器半侧（client bundle）
// 在设置面板注册顶层 section「装饰」：背景图/立绘的开关、图片路径、
// 填充模式、位置、透明度、角色大小。改动经设置句柄（0.1.6 settingsScope /
// 0.1.7 configForms，见 settingsHandle）即时持久化，
// 并调用页面装饰层的 window.__dshDecorAPI.apply() 即时生效。
window.__ModuleLoader__.load({
  id: 'dsh-chibi-decor',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    const React = require('react')

    exports.name = 'dsh-chibi-decor'
    // ⚠ 不要在这里列 'settingsScope'：它是 dsh ≤0.1.6 的客户端服务，0.1.7 已移除，
    // 静态 inject 列了它会让本条目在 0.1.7 上一直 pending（顶栏 Failed to load plugins）。
    // 设置句柄改由下面的 settingsHandle() 用命令式 ctx.inject 两条路各挂一次。
    exports.inject = ['slots']

    /** dsh ≤0.1.6 的设置命名空间（与 host 侧 settings.register 的那个一致）。 */
    var NS = 'chibi-decor'
    /** dsh ≥0.1.7：设置表单按 profile 条目 id 定位（= 本包 cordis.patch.yml insert 的 id）。 */
    var ENTRY_ID = 'dsh-chibi-decor'

    /**
     * 取设置句柄，兼容两个版本：
     *   0.1.6 —— `ctx.settingsScope.bind({namespace})`
     *   0.1.7 —— `ctx.configForms.get(entryId)`
     * 两者形状一致（getSnapshot / subscribe / set），所以调用处写法不变。
     */
    function settingsHandle(ctx) {
      var inner = null
      ctx.inject(['settingsScope'], function (s) {
        try { inner = s.settingsScope.bind({ namespace: NS }) } catch (err) { inner = null }
      })
      ctx.inject(['configForms'], function (c) {
        try { inner = c.configForms.get(ENTRY_ID) } catch (err) { inner = null }
      })
      return {
        getSnapshot: function () { return inner ? inner.getSnapshot() : { value: undefined } },
        subscribe: function (cb) { return inner && inner.subscribe ? inner.subscribe(cb) : function () {} },
        set: function (field, value) { return inner && inner.set ? inner.set(field, value) : Promise.resolve(false) },
        update: function (patch) {
          if (inner && typeof inner.update === 'function') return inner.update(patch)
          if (!inner) return Promise.resolve(false)
          return Promise.all(Object.keys(patch).map(function (k) { return inner.set(k, patch[k]) }))
        },
      }
    }

    function toCfg(v) {
      return {
        side: { tint: typeof v.sidebarTint === 'number' ? v.sidebarTint : 40 },
        content: { tint: typeof v.contentTint === 'number' ? v.contentTint : 0 },
        dock: { tint: typeof v.dockTint === 'number' ? v.dockTint : 0 },
        wall: {
          enabled: !!v.wallEnabled,
          path: typeof v.wallPath === 'string' ? v.wallPath : '',
          mode: v.wallMode || 'cover',
          position: v.wallPosition || 'center',
          opacityLight: typeof v.wallOpacityLight === 'number' ? v.wallOpacityLight : 42,
          opacityDark: typeof v.wallOpacityDark === 'number' ? v.wallOpacityDark : 90,
        },
        girl: {
          enabled: !!v.girlEnabled,
          path: typeof v.girlPath === 'string' ? v.girlPath : '',
          size: typeof v.girlSize === 'number' ? v.girlSize : 44,
          opacityLight: typeof v.girlOpacityLight === 'number' ? v.girlOpacityLight : 96,
          opacityDark: typeof v.girlOpacityDark === 'number' ? v.girlOpacityDark : 96,
        },
      }
    }

    function defaults() {
      return {
        sidebarTint: 40, contentTint: 0, dockTint: 0,
        wallEnabled: true, wallPath: '', wallMode: 'cover', wallPosition: 'center',
        wallOpacityLight: 42, wallOpacityDark: 90,
        girlEnabled: true, girlPath: '', girlSize: 44, girlOpacityLight: 96, girlOpacityDark: 96,
      }
    }

    exports.apply = function (ctx) {
      var slots = ctx.get('slots')
      if (slots === undefined) return
      var scope = settingsHandle(ctx)
      var api = function () { return (typeof window !== 'undefined' && window.__dshDecorAPI) || null }

      var FIELDS = [
        { k: 'sidebarTint', label: '左栏底板不透明度', type: 'range' },
        { k: 'contentTint', label: '正文底板不透明度', type: 'range' },
        { k: 'dockTint', label: '右栏底板不透明度', type: 'range' },
        { k: 'wallEnabled', label: '启用背景图', type: 'checkbox' },
        { k: 'wallPath', label: '背景图路径', type: 'text', ph: '留空 = 内置；或 D:\图片\a.png / https://…' },
        { k: 'wallMode', label: '填充模式', type: 'select', opts: [
          ['cover', '铺满（裁剪适应）'], ['contain', '完整显示'], ['fill', '拉伸填满'] ] },
        { k: 'wallPosition', label: '图片位置', type: 'select', opts: [
          ['center', '居中'], ['top', '顶部'], ['bottom', '底部'], ['left', '靠左'], ['right', '靠右'],
          ['top-left', '左上'], ['top-right', '右上'], ['bottom-left', '左下'], ['bottom-right', '右下'] ] },
        { k: 'wallOpacityLight', label: '透明度（浅色主题）', type: 'range' },
        { k: 'wallOpacityDark', label: '透明度（深色主题）', type: 'range' },
        { k: 'girlEnabled', label: '启用角色立绘', type: 'checkbox' },
        { k: 'girlPath', label: '角色图片路径', type: 'text', ph: '留空 = 内置 DSH 娘；或本地路径 / URL' },
        { k: 'girlSize', label: '角色高度（视口 %）', type: 'range', min: 8, max: 80 },
        { k: 'girlOpacityLight', label: '角色透明度（浅色主题）', type: 'range' },
        { k: 'girlOpacityDark', label: '角色透明度（深色主题）', type: 'range' },
      ]

      var style = {
        section: { display: 'flex', flexDirection: 'column', gap: '16px' },
        group: { display: 'flex', flexDirection: 'column', gap: '10px', padding: '12px 14px', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '10px', background: 'var(--dsw-alias-bg-layer-1)' },
        groupTitle: { fontSize: '13px', lineHeight: '20px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
        row: { display: 'flex', flexDirection: 'column', gap: '5px' },
        label: { fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' },
        input: { padding: '5px 8px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)', fontSize: '12px', fontFamily: 'inherit' },
        select: { padding: '5px 8px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)', fontSize: '12px' },
        rangeRow: { display: 'flex', alignItems: 'center', gap: '10px' },
        range: { flex: 1, accentColor: 'var(--dsw-alias-brand-primary)' },
        rangeVal: { width: '42px', textAlign: 'right', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' },
        checkboxRow: { display: 'flex', alignItems: 'center', gap: '8px' },
        hint: { fontSize: '11px', lineHeight: '16px', color: 'var(--dsw-alias-label-caption)' },
      }

      function ChibiPanel() {
        var snap = scope.getSnapshot().value
        var initial = snap === undefined ? defaults() : { ...defaults(), ...snap }
        var state = React.useState(initial)
        var values = state[0]
        var setValues = state[1]
        var debounce = React.useRef({})

        function push(cfg) {
          var d = api()
          if (d !== null) d.apply(cfg)
        }
        function commit(field, value) {
          var next = { ...values, [field]: value }
          setValues(next)
          void scope.set(field, value)
          push(toCfg(next))
          clearTimeout(debounce.current[field])
        }
        function commitDebounced(field, value) {
          var next = { ...values, [field]: value }
          setValues(next)
          clearTimeout(debounce.current[field])
          debounce.current[field] = setTimeout(function () {
            void scope.set(field, value)
            push(toCfg(next))
          }, 350)
        }

        function control(f) {
          var v = values[f.k]
          var el
          if (f.type === 'checkbox') {
            el = React.createElement('input', {
              type: 'checkbox', checked: !!v,
              onChange: function (e) { commit(f.k, e.target.checked) },
              style: { accentColor: 'var(--dsw-alias-brand-primary)' },
            })
          } else if (f.type === 'text') {
            el = React.createElement('input', {
              type: 'text', value: typeof v === 'string' ? v : '', placeholder: f.ph || '',
              spellCheck: false,
              onChange: function (e) { commit(f.k, e.target.value) },
              style: style.input,
            })
          } else if (f.type === 'select') {
            el = React.createElement('select', {
              value: v || '', onChange: function (e) { commit(f.k, e.target.value) }, style: style.select,
            }, (f.opts || []).map(function (o) {
              return React.createElement('option', { key: o[0], value: o[0] }, o[1])
            }))
          } else {
            var min = f.min || 0, max = f.max || 100
            el = React.createElement('div', { style: style.rangeRow },
              React.createElement('input', {
                type: 'range', min: min, max: max, value: typeof v === 'number' ? v : min,
                onChange: function (e) { commitDebounced(f.k, Number(e.target.value)) },
                style: style.range,
              }),
              React.createElement('span', { style: style.rangeVal }, String(typeof v === 'number' ? v : min) + (max > 100 ? '%' : '%')),
            )
          }
          return el
        }

        function group(title, keys) {
          return React.createElement('div', { style: style.group },
            React.createElement('div', { style: style.groupTitle }, title),
            keys.map(function (f) {
              return React.createElement('div', { key: f.k, style: f.type === 'checkbox' ? style.checkboxRow : style.row },
                React.createElement('span', { style: style.label }, f.label),
                control(f),
              )
            }),
          )
        }

        function pick(keys) {
          return keys.map(function (k) {
            for (var i = 0; i < FIELDS.length; i++) if (FIELDS[i].k === k) return FIELDS[i]
            return null
          }).filter(Boolean)
        }

        return React.createElement('div', { style: style.section },
          group('面板底板（0 = 全透明，壁纸整个透过去；100 = 实心）',
            pick(['sidebarTint', 'contentTint', 'dockTint'])),
          group('背景图', pick(['wallEnabled', 'wallPath', 'wallMode', 'wallPosition', 'wallOpacityLight', 'wallOpacityDark'])),
          group('角色立绘（可拖拽 · 滚轮缩放 · 双击还原位置）',
            pick(['girlEnabled', 'girlPath', 'girlSize', 'girlOpacityLight', 'girlOpacityDark'])),
          React.createElement('div', { style: style.hint },
            '路径支持：绝对路径（如 D:\图片\a.png）或 http(s):// 链接；支持 png/jpg/webp/gif。改动即时生效并保存。'),
        )
      }

      slots.inject('settings.section', function () {
        return slots.register(
          { name: 'settings.section', id: 'chibi-decor', order: 150, label: '装饰' },
          ChibiPanel,
        )
      })
    }

    return module.exports
  },
})
