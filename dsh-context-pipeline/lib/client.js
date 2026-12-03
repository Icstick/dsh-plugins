window.__ModuleLoader__.load({
	id: "dsh-context-pipeline",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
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
		    // client/index.js — dsh-adaptive-context 设置页（bundle-ready CJS 风格源码）。
		  //
		  // 构建：node scripts/build-client.mjs → lib/client.js（window.__ModuleLoader__.load 闭包）。
		  // dsh.client.inject 声明包关系；Cordis 服务依赖由下方 exports.inject 声明并控制激活。
		  // react 由平台预加载，ui-slots 提供 ctx.slots，ui-settings 提供 ctx.settingsScope。
		  // 自包含：字段渲染 + staged 草稿 + 保存自实现。
		  // 注册为设置面板顶层 section（settings.section「自适应上下文」，与费用/Vision Router 同层）。
		  // 文案写死中文（v1 不做 i18n）。
		  
		  // React 无顶层 h（那是 preact 的 API）——createElement 起别名 h 供组件使用
		  const { createElement: h, useState, useSyncExternalStore } = require('react')
		  
		  /** 设置页 namespace（与 host 侧 SETTINGS_NAMESPACE 一致） */
		  const NS = 'adaptive-context'
		  /** 0.1.7：configForms / describe 用的 profile entry id（cordis.patch.yml 的 id） */
		  const ENTRY_ID = 'adaptive-context'
		  /** 0.1.7：「插件」页的 slot key —— 必须是 bundle 包名 */
		  const BUNDLE_KEY = 'dsh-context-pipeline'
		  
		  /** 顶层 section 标题/描述 */
		  const TITLE = '自适应上下文（ACP）'
		  const DESC = '证据账本 · 上下文注入 · 会话隔离'
		  
		  /** 空值语义提示（2026-09-17）：本页是覆盖层，留空不代表没配置 */
		  const EMPTY_HINT = '未填写的项由插件采用设计默认；填写后覆盖配置文件，重启生效。'
		  
		  /**
		   * 字段定义（顺序即渲染顺序）。
		   * type: text | number | select | toggle
		   * options: select 的可选项
		   */
		  const FIELDS = [
		    { name: 'ledgerDir', label: '数据目录', hint: '证据账本 SQLite 所在目录（重启生效）', type: 'text' },
		    { name: 'hotTokens', label: '热路径注入预算', hint: '每轮注入 token 上限（默认 900）', type: 'number' },
		    { name: 'observationInjection', label: 'observation 注入', hint: '蒸馏观察轨注入开关（默认关=冻结；开闸范围见权威白名单）', type: 'toggle' },
		    { name: 'observationAuthorities', label: '观察注入权威白名单', hint: '逗号分隔，如 user_explicit,user_correction（T2 闸门）', type: 'list' },
		    { name: 'recallLimit', label: '召回上限', hint: '每个记忆源的候选上限', type: 'number' },
		    {
		      name: 'targetDomain', label: '目标领域（已弃用）', hint: '不再影响注入，保留仅为兼容存量配置', type: 'select',
		      options: ['work', 'user_fact', 'user_preference', 'experience', 'style', 'external_fact'],
		    },
		    {
		      name: 'crossSessionPolicy', label: '跨会话注入策略', type: 'select',
		      hint: 'non-instructional=跨会话只注入非指令性内容；all=全类别+降权；none=不注入跨会话',
		      options: ['non-instructional', 'all', 'none'],
		    },
		    { name: 'subagentDowngrade', label: '子代理会话降权', hint: '父 agent 派发的 prompt 不冒充用户指令', type: 'toggle' },
		    { name: 'consolidationProvider', label: '沉淀模型服务商', type: 'text' },
		    { name: 'consolidationModel', label: '沉淀模型', type: 'text' },
		    { name: 'autoPromote', label: '自动提升', hint: '风格候选策略达标后自动晋升', type: 'toggle' },
		    { name: 'debug', label: '调试日志', type: 'toggle' },
		  ]
		  
		  /** 字段值 → 草稿文本（渲染初始值） */
		  function draftOf(value) {
		    if (value === true) return 'true'
		    if (value === false) return 'false'
		    if (value === null || value === undefined) return ''
		    return String(value)
		  }
		  
		  /** 草稿文本 → 写入值；空 → null（表示 unset） */
		  function parseDraft(field, text) {
		    const trimmed = String(text ?? '').trim()
		    if (field.type === 'number') {
		      if (trimmed === '') return null
		      const n = Number(trimmed)
		      return Number.isFinite(n) ? n : undefined // undefined = 非法，阻止保存
		    }
		    if (field.type === 'list') {
		      return trimmed === '' ? null : trimmed.split(',').map((s) => s.trim()).filter(Boolean)
		    }
		    if (field.type === 'toggle') return trimmed === 'true'
		    if (trimmed === '') return null
		    return trimmed
		  }
		  
		  const rowStyle = {
		    display: 'flex', flexDirection: 'column', gap: '4px',
		    padding: '10px 0', borderBottom: '1px solid var(--dsw-alias-border-l2, #e5e7eb)',
		  }
		  const labelStyle = { fontSize: '13px', color: 'var(--dsw-alias-label-primary, #1f2937)' }
		  const hintStyle = { fontSize: '12px', color: 'var(--dsw-alias-label-secondary, #6b7280)' }
		  const inputStyle = {
		    fontSize: '13px', padding: '4px 8px', borderRadius: '6px',
		    border: '1px solid var(--dsw-alias-border-l2, #d1d5db)',
		    background: 'var(--dsw-alias-bg-module-platform)', color: 'var(--dsw-alias-label-primary, #111827)',
		  }
		  const badgeStyle = {
		    fontSize: '11px', color: '#b45309', background: '#fef3c7',
		    borderRadius: '999px', padding: '1px 8px', marginLeft: '8px',
		  }
		  const resetBtnStyle = {
		    fontSize: '12px', color: '#b45309', background: 'none', border: 'none',
		    cursor: 'pointer', textDecoration: 'underline', padding: 0,
		  }
		  
		  /**
		   * 单字段控件：label + hint + 覆盖徽标 + 输入控件 + 重置。
		   * @param {object} p - { field, value, draft, overridden, disabled, onDraft, onReset }
		   */
		  function FieldControl(p) {
		    const { field, value, draft, overridden, disabled, onDraft, onReset } = p
		    const text = draft !== undefined ? draft : draftOf(value)
		    const common = {
		      id: 'acp-field-' + field.name,
		      disabled,
		      style: inputStyle,
		      value: field.type === 'toggle' ? (text === 'true') : text,
		    }
		    let control
		    if (field.type === 'toggle') {
		      control = h('input', {
		        ...common,
		        type: 'checkbox',
		        checked: text === 'true',
		        onChange: (e) => onDraft(String(e.target.checked)),
		      })
		    } else if (field.type === 'select') {
		      control = h('select', {
		        ...common,
		        onChange: (e) => onDraft(e.target.value),
		      }, (field.options ?? []).map((opt) =>
		        h('option', { key: opt, value: opt }, opt)))
		    } else {
		      control = h('input', {
		        ...common,
		        type: field.type === 'number' ? 'number' : 'text',
		        onChange: (e) => onDraft(e.target.value),
		      })
		    }
		    return h('div', { style: rowStyle },
		      h('div', { style: { display: 'flex', alignItems: 'center', gap: '4px' } },
		        h('label', { htmlFor: common.id, style: labelStyle }, field.label),
		        overridden ? h('span', { style: badgeStyle }, '已覆盖') : null),
		      h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, control,
		        overridden ? h('button', { type: 'button', style: resetBtnStyle, disabled, onClick: onReset }, '重置') : null),
		      field.hint ? h('div', { style: hintStyle }, field.hint) : null)
		  }
		  
		  /**
		   * 设置 section 面板组件（自包含：闭包捕获 bound scope）。
		   * @param {object} scope - ctx.settingsScope.bind({namespace}) 结果
		   */
		  function makeSection(scope) {
		    return function Section() {
		      const snapshot = useSyncExternalStore(
		        (cb) => scope.subscribe(cb),
		        () => scope.getSnapshot(),
		      )
		      const value = snapshot?.value && typeof snapshot.value === 'object' ? snapshot.value : {}
		      const userLayer = snapshot?.user && typeof snapshot.user === 'object' ? snapshot.user : {}
		      const writable = snapshot?.writable === true
		      const [drafts, setDrafts] = useState(null) // null=无编辑；{name: text}
		      const [saving, setSaving] = useState(false)
		      const [failed, setFailed] = useState(false)
		  
		      const dirty = drafts !== null
		      const invalid = dirty && FIELDS.some((f) =>
		        drafts[f.name] !== undefined && parseDraft(f, drafts[f.name]) === undefined)
		  
		      async function save() {
		        if (!dirty || invalid || saving) return
		        setSaving(true); setFailed(false)
		        try {
		          const writes = []
		          for (const field of FIELDS) {
		            if (!(field.name in drafts)) continue
		            const parsed = parseDraft(field, drafts[field.name])
		            if (parsed === undefined) continue
		            // 0.1.6 的 settingsScope 有 unset；0.1.7 的 configForms form 只有 set（写 undefined 即回继承值）
		            if (parsed === null) {
		              if (typeof scope.unset === 'function') writes.push(scope.unset(field.name))
		              else writes.push(scope.set(field.name, undefined))
		            } else writes.push(scope.set(field.name, parsed))
		          }
		          await Promise.all(writes)
		          setDrafts(null)
		        } catch {
		          setFailed(true)
		        } finally {
		          setSaving(false)
		        }
		      }
		  
		      function discard() { setDrafts(null); setFailed(false) }
		      function onDraft(name, text) {
		        setFailed(false)
		        setDrafts((prev) => {
		          const next = { ...prev }
		          next[name] = text
		          return next
		        })
		      }
		      function onReset(name) {
		        setFailed(false)
		        setDrafts((prev) => {
		          const next = { ...prev }
		          next[name] = '' // 空草稿 = unset
		          return next
		        })
		      }
		  
		      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
		        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: '10px', padding: '2px 2px 10px', borderBottom: '1px solid var(--dsw-alias-border-l2, #e5e7eb)' } },
		          h('span', { style: { fontWeight: 600, fontSize: '15px', color: 'var(--dsw-alias-label-primary, #111827)' } }, TITLE),
		          h('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary, #6b7280)' } }, DESC),
		          dirty ? h('span', { style: badgeStyle }, '未保存') : null),
		        h('p', { style: { ...hintStyle, padding: '0 2px 8px' } }, EMPTY_HINT),
		        h('div', { style: { padding: '2px 2px 8px' } },
		          !writable ? h('p', { role: 'status', style: hintStyle }, '当前文档不可写（只读模式）') : null,
		          FIELDS.map((field) => h(FieldControl, {
		            key: field.name,
		            field,
		            value: value[field.name],
		            draft: drafts ? drafts[field.name] : undefined,
		            overridden: userLayer[field.name] !== undefined,
		            disabled: !writable || saving,
		            onDraft: (text) => onDraft(field.name, text),
		            onReset: () => onReset(field.name),
		          })),
		          h('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end', paddingTop: '12px' } },
		            failed ? h('p', { role: 'status', style: { ...hintStyle, color: '#b91c1c', marginRight: 'auto', alignSelf: 'center' } }, '保存失败，请重试') : null,
		            h('button', {
		              type: 'button', disabled: !dirty || saving,
		              style: { ...inputStyle, background: 'none', color: '#6b7280', cursor: 'pointer' },
		              onClick: discard,
		            }, '放弃'),
		            h('button', {
		              type: 'button', disabled: !dirty || invalid || saving,
		              style: {
		                ...inputStyle, cursor: 'pointer', fontWeight: 600,
		                background: 'var(--dsw-alias-accent, #2563eb)', color: '#fff', borderColor: 'transparent',
		              },
		              onClick: save,
		            }, saving ? '保存中…' : '保存')))
		      )
		    }
		  }
		  
		  /**
		   * client 插件入口：注册为设置面板顶层 section。
		   *
		   * 双版本兼容（2026-09-23）：
		   *   dsh ≤0.1.6 —— ui-settings 提供 ctx.settingsScope，卡片照旧渲染、读写 settings.yaml；
		   *   dsh ≥0.1.7 —— settingsScope 已删除（设置表单改由平台按 host 侧 Config 的 volatile 字段生成）。
		   *     静态 `exports.inject` 列 'settingsScope' 会让本条目在 0.1.7 上一直 pending
		   *     （顶栏 "Failed to load plugins … waiting for service: settingsScope"），
		   *     故改为命令式 ctx.inject(['settingsScope'], …)：服务不存在时回调不触发，
		   *     条目照常激活，0.1.7 上不注册自绘卡片。全程 fail-open，绝不抛出。
		   */
		  function apply(ctx, opts = {}) {
		    // 合体包（dsh-context-pipeline）用 opts.skipBundleCard 跳过本页的 bundle 卡，
		    // 由包入口统一注册一张组合卡，避免两页同 key 互相覆盖（2026-11-20）。
		    if (opts.skipBundleCard !== true) {
		    // ---- 0.1.7：侧栏「插件」页的 bundle 配置卡 ----
		    // 宿主按 host 侧 Config 的 .volatile() 字段投影出 form；slot key 必须是 bundle 包名。
		    // 命令式注入：0.1.6 没有 configForms → 回调不触发，条目照常激活（fail-open）。
		    try {
		      ctx.inject(['configForms'], (formsCtx) => {
		        try {
		          const forms = formsCtx.configForms
		          if (!forms || typeof forms.whileServed !== 'function' || typeof forms.get !== 'function') return
		          const form = forms.get(ENTRY_ID)
		          if (!form || typeof form.subscribe !== 'function' || typeof form.getSnapshot !== 'function') return
		          formsCtx.effect(() => forms.whileServed([ENTRY_ID], () => formsCtx.slots.inject('plugins.bundle.config', () => formsCtx.slots.register(
		            { name: 'plugins.bundle.config', key: BUNDLE_KEY },
		            makeSection(form),
		          ))), 'adaptive-context: bundle settings page')
		        } catch { /* fail-open：插件页卡片注册失败不影响条目激活 */ }
		      })
		    } catch { /* fail-open：configForms 命令式注入本身失败也不外抛 */ }
		    }
		  
		    // ---- 0.1.6 兼容：设置面板顶层 section（0.1.7 无 settingsScope，回调不触发）----
		    try {
		      ctx.inject(['settingsScope'], (scopeCtx) => {
		        try {
		          const scope = scopeCtx.settingsScope.bind({ namespace: NS })
		          if (!scope || typeof scope.getSnapshot !== 'function') return
		          scopeCtx.slots.inject('settings.section', () => scopeCtx.slots.register(
		            { name: 'settings.section', id: 'adaptive-context', order: 165, label: '自适应上下文' },
		            makeSection(scope),
		          ))
		        } catch { /* fail-open：卡片注册失败不影响条目激活 */ }
		      })
		    } catch { /* fail-open：注入声明本身失败也不外抛 */ }
		  }
		  
		  // 'settingsScope' 不在静态 inject 里 —— 它在 0.1.7 不存在，列上会 gate 掉整个条目。
		  exports.inject = ['slots']
		  // 合体包入口组装组合卡用（2026-11-20）
		  exports.makeSection = makeSection
		  exports.apply = apply
		  return exports
		}

		/** WC 设置页（client/work-continuity.js 注入） */
		function workContinuityModule(require) {
		  var exports = {}
		    // client/index.js — dsh-work-continuity 设置页（bundle-ready CJS 风格源码）。
		  //
		  // 构建：node scripts/build-client.mjs → lib/client.js。
		  // dsh.client.inject 声明包关系；Cordis 服务依赖由下方 exports.inject 声明并控制激活。
		  // react 由平台预加载，ui-slots 提供 ctx.slots。
		  // 自包含：字段渲染 + staged 草稿 + 保存自实现。
		  // 注册为设置面板顶层 section（settings.section「工作连续性」，与费用/Vision Router 同层）。
		  // 文案写死中文（v1 不做 i18n）。
		  //
		  // --- dsh 0.1.6 / 0.1.7 双兼容（2026-09-23）---
		  // 0.1.6：ui-settings 提供 ctx.settingsScope（bind → get/subscribe/getSnapshot/set/unset），本页即在设置面板
		  //        渲染「工作连续性」卡片（顶层 section），保存写入 settings.yaml。
		  // 0.1.7：settingsScope 已删除（本页原先的静态 inject ['slots','settingsScope'] 会一直 pending，
		  //        顶栏报 "waiting for service: settingsScope"）。设置页改由平台生成：host 入口的 Config schema
		  //        投影成 form（无 .volatile() 字段的入口不产生 form），设置区由 settings.plugin-manager 页托管，
		  //        页面标题即 profile entry id（本插件 = cordis.patch.yml 的 insert id「work-continuity」）。
		  //        实测（D:\dsh-0.1.7-alpha1\packages\settings\settings\src\index.ts:304-331 + schema.ts:37-47）
		  //        Config 无 volatile 字段 → volatileForm() 返回 undefined → describe() 里该 entry 为空；
		  //        configForms.get('work-continuity').getSnapshot() 只会停在 { status:'unavailable', value:undefined }。
		  //        即 0.1.7 上没有任何设置值可读、也没有自绘卡片的立足点：本页只做「读设置/渲染设置卡片」，
		  //        不驱动其他 UI 行为 → 在 0.1.7 上**整体跳过卡片**，0.1.6 行为保持不变。
		  //        静态 inject 只保留 slots（0.1.6/0.1.7 都提供），settingsScope 改为命令式
		  //        ctx.inject(['settingsScope'], …)：服务不存在时回调永不触发，条目正常激活（fail-open）。
		  //        注：「设置 → 插件」的 form 只认 .volatile() 字段，host 侧是否加 volatile 属 host 侧改动，不在本文件内。
		  
		  // React 无顶层 h（那是 preact 的 API）——createElement 起别名 h 供组件使用
		  const { createElement: h, useState, useSyncExternalStore } = require('react')
		  
		  /** 设置页 namespace（与 host 侧 SETTINGS_NAMESPACE 一致） */
		  const NS = 'work-continuity'
		  /** 0.1.7：configForms / describe 用的 profile entry id（cordis.patch.yml 的 id） */
		  const ENTRY_ID = 'work-continuity'
		  /** 0.1.7：「插件」页的 slot key —— 必须是 bundle 包名 */
		  const BUNDLE_KEY = 'dsh-context-pipeline'
		  
		  const TITLE = '工作连续性（Work Continuity）'
		  const DESC = '跨会话工作状态 · /checkpoint'
		  
		  /** 空值语义提示（2026-09-17）：本页是覆盖层，留空不代表没配置 */
		  const EMPTY_HINT = '未填写的项由插件采用设计默认；填写后覆盖配置文件，重启生效。'
		  
		  const FIELDS = [
		    { name: 'workDir', label: '工作状态目录', hint: 'WorkState 持久化目录（重启生效）', type: 'text' },
		    { name: 'debug', label: '调试日志', type: 'toggle' },
		  ]
		  
		  function draftOf(value) {
		    if (value === true) return 'true'
		    if (value === false) return 'false'
		    if (value === null || value === undefined) return ''
		    return String(value)
		  }
		  
		  function parseDraft(field, text) {
		    const trimmed = String(text ?? '').trim()
		    if (field.type === 'toggle') return trimmed === 'true'
		    if (trimmed === '') return null
		    return trimmed
		  }
		  
		  const rowStyle = {
		    display: 'flex', flexDirection: 'column', gap: '4px',
		    padding: '10px 0', borderBottom: '1px solid var(--dsw-alias-border-l2, #e5e7eb)',
		  }
		  const labelStyle = { fontSize: '13px', color: 'var(--dsw-alias-label-primary, #1f2937)' }
		  const hintStyle = { fontSize: '12px', color: 'var(--dsw-alias-label-secondary, #6b7280)' }
		  const inputStyle = {
		    fontSize: '13px', padding: '4px 8px', borderRadius: '6px',
		    border: '1px solid var(--dsw-alias-border-l2, #d1d5db)',
		    background: 'var(--dsw-alias-bg-module-platform)', color: 'var(--dsw-alias-label-primary, #111827)',
		  }
		  const badgeStyle = {
		    fontSize: '11px', color: '#b45309', background: '#fef3c7',
		    borderRadius: '999px', padding: '1px 8px', marginLeft: '8px',
		  }
		  const resetBtnStyle = {
		    fontSize: '12px', color: '#b45309', background: 'none', border: 'none',
		    cursor: 'pointer', textDecoration: 'underline', padding: 0,
		  }
		  
		  function FieldControl(p) {
		    const { field, value, draft, overridden, disabled, onDraft, onReset } = p
		    const text = draft !== undefined ? draft : draftOf(value)
		    const common = {
		      id: 'wc-field-' + field.name,
		      disabled,
		      style: inputStyle,
		      value: field.type === 'toggle' ? (text === 'true') : text,
		    }
		    let control
		    if (field.type === 'toggle') {
		      control = h('input', {
		        ...common, type: 'checkbox', checked: text === 'true',
		        onChange: (e) => onDraft(String(e.target.checked)),
		      })
		    } else {
		      control = h('input', {
		        ...common, type: 'text',
		        onChange: (e) => onDraft(e.target.value),
		      })
		    }
		    return h('div', { style: rowStyle },
		      h('div', { style: { display: 'flex', alignItems: 'center', gap: '4px' } },
		        h('label', { htmlFor: common.id, style: labelStyle }, field.label),
		        overridden ? h('span', { style: badgeStyle }, '已覆盖') : null),
		      h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, control,
		        overridden ? h('button', { type: 'button', style: resetBtnStyle, disabled, onClick: onReset }, '重置') : null),
		      field.hint ? h('div', { style: hintStyle }, field.hint) : null)
		  }
		  
		  /**
		   * 设置 section 面板组件（自包含：闭包捕获 bound scope）。
		   * @param {object} scope - ctx.settingsScope.bind({namespace}) 结果（0.1.6 路径）
		   */
		  function makeSection(scope) {
		    return function Section() {
		      const snapshot = useSyncExternalStore(
		        (cb) => scope.subscribe(cb),
		        () => scope.getSnapshot(),
		      )
		      const value = snapshot?.value && typeof snapshot.value === 'object' ? snapshot.value : {}
		      const userLayer = snapshot?.user && typeof snapshot.user === 'object' ? snapshot.user : {}
		      const writable = snapshot?.writable === true
		      const [drafts, setDrafts] = useState(null)
		      const [saving, setSaving] = useState(false)
		      const [failed, setFailed] = useState(false)
		  
		      const dirty = drafts !== null
		      const invalid = dirty && FIELDS.some((f) =>
		        drafts[f.name] !== undefined && parseDraft(f, drafts[f.name]) === undefined)
		  
		      async function save() {
		        if (!dirty || invalid || saving) return
		        setSaving(true); setFailed(false)
		        try {
		          const writes = []
		          for (const field of FIELDS) {
		            if (!(field.name in drafts)) continue
		            const parsed = parseDraft(field, drafts[field.name])
		            if (parsed === undefined) continue
		            // 0.1.6 的 settingsScope 有 unset；0.1.7 的 configForms form 只有 set（置空即回到继承值）
		            if (parsed === null) {
		              if (typeof scope.unset === 'function') writes.push(scope.unset(field.name))
		              else writes.push(scope.set(field.name, undefined))
		            } else writes.push(scope.set(field.name, parsed))
		          }
		          await Promise.all(writes)
		          setDrafts(null)
		        } catch {
		          setFailed(true)
		        } finally {
		          setSaving(false)
		        }
		      }
		  
		      function discard() { setDrafts(null); setFailed(false) }
		      function onDraft(name, text) {
		        setFailed(false)
		        setDrafts((prev) => { const next = { ...prev }; next[name] = text; return next })
		      }
		      function onReset(name) {
		        setFailed(false)
		        setDrafts((prev) => { const next = { ...prev }; next[name] = ''; return next })
		      }
		  
		      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
		        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: '10px', padding: '2px 2px 10px', borderBottom: '1px solid var(--dsw-alias-border-l2, #e5e7eb)' } },
		          h('span', { style: { fontWeight: 600, fontSize: '15px', color: 'var(--dsw-alias-label-primary, #111827)' } }, TITLE),
		          h('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary, #6b7280)' } }, DESC),
		          dirty ? h('span', { style: badgeStyle }, '未保存') : null),
		        h('p', { style: { ...hintStyle, padding: '0 2px 8px' } }, EMPTY_HINT),
		        h('div', { style: { padding: '2px 2px 8px' } },
		          !writable ? h('p', { role: 'status', style: hintStyle }, '当前文档不可写（只读模式）') : null,
		          FIELDS.map((field) => h(FieldControl, {
		            key: field.name, field,
		            value: value[field.name],
		            draft: drafts ? drafts[field.name] : undefined,
		            overridden: userLayer[field.name] !== undefined,
		            disabled: !writable || saving,
		            onDraft: (text) => onDraft(field.name, text),
		            onReset: () => onReset(field.name),
		          })),
		          h('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end', paddingTop: '12px' } },
		            failed ? h('p', { role: 'status', style: { ...hintStyle, color: '#b91c1c', marginRight: 'auto', alignSelf: 'center' } }, '保存失败，请重试') : null,
		            h('button', {
		              type: 'button', disabled: !dirty || saving,
		              style: { ...inputStyle, background: 'none', color: '#6b7280', cursor: 'pointer' },
		              onClick: discard,
		            }, '放弃'),
		            h('button', {
		              type: 'button', disabled: !dirty || invalid || saving,
		              style: {
		                ...inputStyle, cursor: 'pointer', fontWeight: 600,
		                background: 'var(--dsw-alias-accent, #2563eb)', color: '#fff', borderColor: 'transparent',
		              },
		              onClick: save,
		            }, saving ? '保存中…' : '保存')))
		      )
		    }
		  }
		  
		  /** 客户端诊断日志（0.1.7 无 logger 时退化为 console；再不行就静默——绝不抛）。 */
		  function warn(message) {
		    try {
		      if (typeof console !== 'undefined' && typeof console.warn === 'function') console.warn(message)
		    } catch { /* 日志本身绝不外抛 */ }
		  }
		  
		  /** 注册「工作连续性」顶层 section（两条兼容路径共用的唯一注册点）。 */
		  function registerSection(ctx, scope) {
		    ctx.slots.inject('settings.section', () => ctx.slots.register(
		      { name: 'settings.section', id: 'work-continuity', order: 170, label: '工作连续性' },
		      makeSection(scope),
		    ))
		  }
		  
		  /**
		   * client 插件入口。
		   *
		   * 静态 inject 只有 slots → 0.1.6 / 0.1.7 都能激活条目（0.1.7 不再 pending）。
		   * 设置 source 用命令式注入按版本取：
		   *   0.1.6 命中 settingsScope（bind → 自绘卡片，行为与本改动前逐字节一致）；
		   *   0.1.7 没有 settingsScope，也没有可读的 configForms form（见文件头实测结论）→ 不注册卡片，跳过。
		   * 全程 fail-open：解析不到就 warn 后返回，绝不 throw（条目激活不受影响）。
		   */
		  function apply(ctx, opts = {}) {
		    // 合体包（dsh-context-pipeline）用 opts.skipBundleCard 跳过本页的 bundle 卡，
		    // 由包入口统一注册一张组合卡，避免两页同 key 互相覆盖（2026-11-20）。
		    if (opts.skipBundleCard !== true) {
		    // ---- 0.1.7：侧栏「插件」页的配置卡 ----
		    // 宿主把本 entry 的 Config 投影成 form（只有 .volatile() 字段），我们把它渲染在 bundle 自己的页面上。
		    // key 必须是 **bundle 包名**（slot-contract：keyed by the bundle's package name）。
		    // 命令式注入：0.1.6 没有 configForms → 回调不触发，条目照常激活（fail-open）。
		    try {
		      ctx.inject(['configForms'], (formsCtx) => {
		        try {
		          const forms = formsCtx.configForms
		          if (!forms || typeof forms.whileServed !== 'function' || typeof forms.get !== 'function') {
		            warn('[work-continuity] configForms 形状不认识，跳过插件页配置卡（fail-open）')
		            return
		          }
		          const form = forms.get(ENTRY_ID)
		          if (!form || typeof form.subscribe !== 'function' || typeof form.getSnapshot !== 'function') {
		            warn('[work-continuity] configForms form 形状不认识，跳过插件页配置卡（fail-open）')
		            return
		          }
		          formsCtx.effect(() => forms.whileServed([ENTRY_ID], () => formsCtx.slots.inject('plugins.bundle.config', () => formsCtx.slots.register(
		            { name: 'plugins.bundle.config', key: BUNDLE_KEY },
		            makeSection(form),
		          ))), 'work-continuity: bundle settings page')
		        } catch (error) {
		          warn('[work-continuity] 插件页配置卡注册失败，忽略：' + String(error))
		        }
		      })
		    } catch (error) {
		      warn('[work-continuity] configForms 命令式注入不可用，忽略：' + String(error))
		    }
		    }
		  
		    // ---- 0.1.6 兼容：设置面板顶层 section（0.1.7 无 settingsScope，回调不触发）----
		    try {
		      ctx.inject(['settingsScope'], (scopeCtx) => {
		        try {
		          const scope = scopeCtx.settingsScope.bind({ namespace: NS })
		          if (!scope || typeof scope.getSnapshot !== 'function' || typeof scope.subscribe !== 'function') {
		            warn('[work-continuity] settingsScope 形状不认识，跳过设置卡片（fail-open）')
		            return
		          }
		          registerSection(scopeCtx, scope)
		        } catch (error) {
		          warn('[work-continuity] 设置卡片注册失败，忽略：' + String(error))
		        }
		      })
		    } catch (error) {
		      warn('[work-continuity] settingsScope 命令式注入不可用，忽略：' + String(error))
		    }
		  }
		  
		  exports.inject = ['slots']
		  // 合体包入口组装组合卡用（2026-11-20）
		  exports.makeSection = makeSection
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

		exports.apply = apply;
		return module.exports;
	}
});
