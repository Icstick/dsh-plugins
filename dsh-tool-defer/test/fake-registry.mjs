/**
 * 忠实假注册表 —— 供 test/mask.test.mjs 测装配语义。
 *
 * **这不是真 DSH 工具注册表**。它按 \`D:\\deepseek-harness\` 里的真实实现逐条复刻
 * 本插件依赖的那部分语义（行号为 2026-09-25 的 checkout）：
 *
 *   · view() 的可见集算法        —— packages/core/tools/src/index.ts:1188-1229
 *       继承面 = global + 作用域链上除自己以外的层（近者遮蔽远者）；
 *       掩码只作用于**继承面**；自己的层最后并入且不受掩码影响。
 *   · restrict() 的校验          —— index.ts:1107-1134
 *       必须来自 scoped ctx；不得命名 run_code(:1121)；
 *       名字必须出现在 restrictableNames（= 继承面名字集，:1124-1128）。
 *   · register() 的输出形状校验  —— index.ts:1073-1098
 *   · restrict 的副作用          —— core/scope/src/store.ts:226-266
 *       施加与撤销都同步 emit 'tools/change'（onChange）。
 *   · ctx.tools 按访问者重绑定 ctx —— cordis src/service.ts:46-55 + src/utils.ts:176
 *       （\`if (prop === tracker.property) return ctx\`），
 *       所以 agent.ctx.tools.restrict() 作用在 agent 的 scope 上。
 *
 * 真机端到端只能在 DSH 重启后验证 —— 见 README「验证状态」。
 *
 * @module dsh-tool-defer/test/fake-registry
 */

/** 造一个工具 schema（模型可见形状）。 */
export function fakeSchema(name, description = name + ' description', parameters = { type: 'object', properties: {} }) {
  return { name, description, parameters }
}

/**
 * 造一个假宿主：全局注册表 + 事件总线 + ctx 工厂。
 * @param {{globals?: ReturnType<typeof fakeSchema>[], restrictHooks?: {onRestrict?: (deny: string[]) => void}}} options
 */
export function createFakeHost(options = {}) {
  const globalLayer = { tools: new Map(), denies: new Set() }
  for (const schema of options.globals ?? []) {
    globalLayer.tools.set(schema.name, { name: schema.name, description: schema.description, parameters: schema.parameters })
  }
  /** @type {Map<object, {tools: Map<string, any>, denies: Set<string>}>} */
  const layers = new Map()
  /** @type {Map<object, object>} 子作用域 → 父作用域 */
  const parents = new Map()
  /** @type {Map<string, Function[]>} */
  const listeners = new Map()
  const warnings = []
  const infos = []
  const restrictCalls = []
  const registeredNames = []

  const layerOf = (key) => {
    if (key === undefined || key === null) return globalLayer
    let layer = layers.get(key)
    if (layer === undefined) { layer = { tools: new Map(), denies: new Set() }; layers.set(key, layer) }
    return layer
  }

  /** 由近到远的作用域链（含自身与所有已存在的祖先）。 */
  const chainOf = (key) => {
    const out = []
    for (let cursor = key; cursor !== undefined && cursor !== null; cursor = parents.get(cursor)) {
      const layer = layers.get(cursor)
      if (layer !== undefined) out.push(layer)
    }
    return out.reverse()
  }

  const emit = (event) => {
    for (const fn of [...(listeners.get(event) ?? [])]) fn({})
  }

  const view = (key) => {
    const chain = chainOf(key)
    const own = key === undefined || key === null ? undefined : layers.get(key)
    const inherited = new Map(globalLayer.tools)
    for (const layer of chain) {
      if (layer === own) continue
      for (const [toolName, definition] of layer.tools) inherited.set(toolName, definition)
    }
    const visible = new Map()
    for (const [toolName, definition] of inherited) {
      if (chain.every(layer => !layer.denies.has(toolName))) visible.set(toolName, definition)
    }
    if (own !== undefined) for (const [toolName, definition] of own.tools) visible.set(toolName, definition)
    return visible
  }

  /** ctx → 通过它登记的 effect disposer（模拟 cordis fiber 卸载）。 */
  const disposersByCtx = new Map()

  /** 造一个绑定到 scopeKey 的 ctx（模拟 cordis 的 tracker 重绑定）。 */
  const makeCtx = (scopeKey) => {
    const ctx = {
      logger: {
        warn: (message) => warnings.push(String(message)),
        info: (message) => infos.push(String(message)),
      },
      on(event, fn) {
        const bucket = listeners.get(event) ?? []
        bucket.push(fn)
        listeners.set(event, bucket)
        return () => {
          const list = listeners.get(event) ?? []
          const at = list.indexOf(fn)
          if (at >= 0) list.splice(at, 1)
        }
      },
      inject(deps, callback) {
        if (Array.isArray(deps) && deps.includes('tools')) callback(ctx)
      },
      effect(fn) {
        const disposer = fn()
        if (typeof disposer === 'function') disposersByCtx.get(ctx).push(disposer)
        return () => { if (typeof disposer === 'function') disposer() }
      },
      tools: undefined,
    }
    ctx.tools = {
      register(definition) {
        if (definition === undefined || typeof definition !== 'object' || typeof definition.name !== 'string') {
          throw new TypeError('tool must declare a name')
        }
        if (definition.name === 'run_code') throw new Error('tool name "run_code" is reserved')
        const output = definition.output
        if (output === undefined || typeof output !== 'object' || typeof output.render !== 'function') {
          throw new TypeError('tool "' + definition.name + '" must declare output { schema, render }')
        }
        const layer = layerOf(scopeKey)
        layer.tools.set(definition.name, definition)
        registeredNames.push(definition.name)
        emit('tools/change')
        return () => { layer.tools.delete(definition.name); emit('tools/change') }
      },
      restrict(filter) {
        if (scopeKey === undefined || scopeKey === null) {
          throw new Error('tools.restrict() requires a scoped context (agent.ctx)')
        }
        const deny = filter?.deny
        if (deny === undefined && filter?.allow === undefined) {
          throw new Error('tools.restrict({}) is a no-op')
        }
        const names = [...(deny ?? []), ...(filter?.allow ?? [])]
        if (names.includes('run_code')) {
          throw new Error('tools.restrict() cannot name reserved PTC mode presentation transport "run_code"')
        }
        const inherited = new Map(globalLayer.tools)
        for (const layer of chainOf(scopeKey)) {
          if (layer === layers.get(scopeKey)) continue
          for (const [toolName, definition] of layer.tools) inherited.set(toolName, definition)
        }
        const unknown = names.filter(name => !inherited.has(name))
        if (unknown.length > 0) {
          throw new Error('tools.restrict() names unknown global tool'
            + (unknown.length > 1 ? 's' : '') + ' ' + unknown.map(n => '"' + n + '"').join(', '))
        }
        options.restrictHooks?.onRestrict?.(names)
        restrictCalls.push([...names])
        const layer = layerOf(scopeKey)
        for (const name of deny ?? []) layer.denies.add(name)
        emit('tools/change')
        return () => {
          for (const name of deny ?? []) layer.denies.delete(name)
          emit('tools/change')
        }
      },
      schemas(scope) {
        return [...view(scope).values()].map(definition => ({
          name: definition.name,
          description: definition.description,
          parameters: definition.parameters,
        }))
      },
      get(toolName, scope) {
        return view(scope).get(toolName)
      },
    }
    disposersByCtx.set(ctx, [])
    return ctx
  }

  const hostCtx = makeCtx(undefined)

  /** 派发 agent/created（真语义：ctx.serial(carrier, 'agent/created', { agent, source })）。 */
  const announce = (agent) => {
    for (const fn of [...(listeners.get('agent/created') ?? [])]) fn({ agent, source: 'startup' })
  }

  return {
    ctx: hostCtx,
    warnings,
    infos,
    restrictCalls,
    registeredNames,
    emit,
    /** 模拟 agent fiber 卸载：跑完该 agent ctx 上登记的全部 effect disposer。 */
    disposeAgent(agent) {
      for (const disposer of [...(disposersByCtx.get(agent.ctx) ?? [])]) disposer()
      disposersByCtx.set(agent.ctx, [])
    },
    /** 运行中新增一个全局工具（模拟 MCP 服务后到/插件热装），并 emit tools/change。 */
    addGlobal(schema) {
      globalLayer.tools.set(schema.name, { name: schema.name, description: schema.description, parameters: schema.parameters })
      emit('tools/change')
      return () => { globalLayer.tools.delete(schema.name); emit('tools/change') }
    },
    /** 当前生效的 deny 列表（拍平所有层）。 */
    deniesOf(scopeKey) { return [...(layers.get(scopeKey)?.denies ?? new Set())] },
    /** 当前所有层的 deny 快照。 */
    allDenies() {
      const out = {}
      for (const [key, layer] of layers) out[String(key)] = [...layer.denies]
      return out
    },
    /** scope 视角下的可见名单。 */
    visibleNames(scope) { return [...view(scope).keys()] },
    /** scope 视角下的 schema 投影（与 registry.schemas() 同形）。 */
    schemas(scope) { return hostCtx.tools.schemas(scope) },
    /** 造一个 agent（含自己的 scoped ctx）；announce() 才派发 agent/created。 */
    spawn(id, options2 = {}) {
      const agent = { id }
      if (options2.parentScope !== undefined) parents.set(agent, options2.parentScope)
      agent.ctx = makeCtx(agent)
      return { agent, announce: () => announce(agent) }
    },
    /** 一步到位：造 agent 并宣告，返回 agent。 */
    createAgent(id, options2 = {}) {
      const spawned = this.spawn(id, options2)
      spawned.announce()
      return spawned.agent
    },
  }
}
