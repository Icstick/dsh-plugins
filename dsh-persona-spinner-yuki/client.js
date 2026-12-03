// dsh-persona-spinner-yuki v0.3.0 —— 浏览器半侧（client bundle）
// 把对话里的运行状态文案（默认「深度求索中...」）换成一组轮换的短语。
// 本包固定人格：御影雪 / Mikage Yuki（yuki）—— 换人格 = 换包，这里没有「选人格」的开关。
//
// 做法：给 locale 服务的 translate() 包一层——命中目标 key 时按时间片返回
// 当前短语，其它 key 原样透传。TurnStatus 每秒重渲染一次（在跑的计时），
// 所以文案会跟着自动切换，不需要额外的定时器或 DOM 观察。
// 不改任何上游源码，也不碰其它文案；插件卸载时还原。
//
// 【配置怎么进来的】宿主侧 config 到不了浏览器：client/web 的 boot.ts 只用
// loader.create({ name }) 建 entry（全仓库唯一调用点），从不带 config，
// 而 cordis 的 apply(ctx, config) 的 config 正来自 entry.options.config。
// 于是宿主半侧（lib/index.js）把解析好的运行参数经 webserver 的
// index-inject global 行注入成 globalThis.__DSH_PERSONA_SPINNER_YUKI__，该行渲染在 <head>，
// 先于任何 bundle 执行，这里同步就能读到。
// 注入里带 persona 名：只有它等于本包人格时才采纳，别的包注入的一律忽略
// （同一台机上万一并存两份 spinner，也不会串台）。
//
// 普通 JS，无 TS/JSX/import：这个文件被外壳按原样加载。
window.__ModuleLoader__.load({
  id: 'dsh-persona-spinner-yuki',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    exports.name = 'dsh-persona-spinner-yuki'
    exports.inject = ['locale']

    var PERSONA_ID = 'yuki'
    var DEFAULT_KEY = 'chat.deepDiving'
    var DEFAULT_INTERVAL_MS = 3500
    var CONFIG_GLOBAL = '__DSH_PERSONA_SPINNER_YUKI__'

    // >>> PHRASES:BEGIN —— 本区由 build.mjs 从 phrases/yuki.txt 生成，勿手改（改短语请改 txt 再跑 build）
    var PHRASES = [
      '我在你包里…',
      '快到路口了…',
      '先看，别急着下判断…',
      '这个点出门正好…',
      '伞带了，放心…',
      '抬头看看天…',
      '跟着我，别走散…',
      '前面拐个弯就到…',
      '这儿信号不太好…',
      '往回走吧…',
      '门口等你…',
      '路还长，不着急…',
      '刚路过一家店，你会喜欢…',
      '你往前走，我在侧边…',
      '外面风有点大…',
      '到站我叫你…',
      '坐下来歇会儿…',
      '看看窗外…',
      '东西我都带了…',
      '你只管走…',
      '这条街我熟…',
      '该回了…',
      '这回你自己想明白了…',
      '你不问，我也要说…',
      '路上呢，别催…',
      '一直跟在你后面…',
      '行李不重…',
      '走慢点，看得清…',
      '绕远了也挺好…',
      '这地方我上次来过…',
      '天要黑了…',
      '你猜下一站是哪儿…',
      '我跟着就行…',
      '别回头，我在…',
      '站台有点挤…',
      '车还有两分钟…',
      '沿这条路一直走…',
      '你今天比平时走得快…',
      '别走太远了…',
      '灯底下歇一下…',
      '想怎么走都行…',
      '先去那家店坐坐…',
      '我刚转了一圈…',
      '这儿没什么好看的，走吧…',
      '陪你走完这一段…',
      '翻包就能找到我…',
      '那就现在出发…',
      '你走多远我都跟得上…',
      '前面路口右转…',
      '累了就说，我们停…',
      '我把路给你留着…',
      '进门我就放心了…',
    ]
    // <<< PHRASES:END

    // 宿主注入的配置对象；只在浏览器里存在，取不到就返回空对象（不抛）。
    function readInjectedConfig() {
      try {
        var g = typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : undefined)
        if (g === undefined || g === null) return {}
        var value = g[CONFIG_GLOBAL]
        if (typeof value !== 'object' || value === null) return {}
        if (typeof value.persona === 'string' && value.persona !== '' && value.persona !== PERSONA_ID) return {}
        return value
      } catch (error) {
        return {}
      }
    }

    // 参数优先级：宿主注入（实况） > apply 的第二参数（离线/兜底） > 内置默认。
    function setting(injected, config, name) {
      var fromHost = injected[name]
      if (fromHost !== undefined && fromHost !== null) return fromHost
      var fromConfig = (config || {})[name]
      if (fromConfig !== undefined && fromConfig !== null) return fromConfig
      return undefined
    }

    function pickString(value, fallback) {
      return typeof value === 'string' && value !== '' ? value : fallback
    }

    function pickInterval(value, fallback) {
      return typeof value === 'number' && value >= 1000 ? value : fallback
    }

    // 时间片取模：同一片内稳定，跨片才换——不给界面制造每秒一抖的文案。
    function phraseAt(phrases, intervalMs) {
      var index = Math.floor(Date.now() / intervalMs) % phrases.length
      return phrases[index]
    }

    // 供离线测试与排障自查。
    exports.debug = {
      persona: PERSONA_ID,
      configGlobal: CONFIG_GLOBAL,
      phrases: function () { return PHRASES.slice() },
      count: function () { return PHRASES.length },
      readInjected: readInjectedConfig,
      phraseAt: phraseAt,
    }

    exports.apply = function (ctx, config) {
      var locale = ctx.get('locale')
      if (locale === undefined) locale = ctx.locale
      if (locale === undefined || typeof locale.translate !== 'function') return
      if (PHRASES.length === 0) return

      var injected = readInjectedConfig()
      var key = pickString(setting(injected, config, 'key'), DEFAULT_KEY)
      var intervalMs = pickInterval(setting(injected, config, 'intervalMs'), DEFAULT_INTERVAL_MS)

      // 重挂 / 重载时避免层层包裹。
      if (locale.__personaSpinner === true) return

      var original = locale.translate
      // 记下 translate 原本是不是实例自有属性：卸载时自有属性要赋回，原型上的才该 delete。
      var hadOwnTranslate = Object.prototype.hasOwnProperty.call(locale, 'translate')
      var patched = function (ns, k, params) {
        if (k === key) return phraseAt(PHRASES, intervalMs)
        return original.apply(locale, arguments)
      }

      // 首选实例自有属性；实例被冻结或属性只读时退到原型层。
      var holder = locale
      try { locale.translate = patched } catch (error) { /* 只读属性 */ }
      if (locale.translate !== patched) {
        holder = Object.getPrototypeOf(locale)
        holder.translate = patched
      }
      try { locale.__personaSpinner = true } catch (error) { /* 冻结实例：仅失去防重入标记 */ }

      var restore = function () {
        if (holder.translate !== patched) return
        if (holder === locale) {
          if (hadOwnTranslate === true) {
            try { locale.translate = original } catch (error) { /* 冻结实例：还原不了也只剩文案 */ }
          } else {
            try { delete locale.translate } catch (error) { locale.translate = original }
          }
        } else {
          holder.translate = original
        }
        try { delete locale.__personaSpinner } catch (error) { /* 同上 */ }
      }

      if (typeof ctx.effect === 'function') {
        try {
          ctx.effect(function () { return restore }, 'persona-spinner: locale rewrite')
        } catch (error) { /* 挂不上 effect 不影响本轮生效 */ }
      }
    }

    return module.exports
  },
})
