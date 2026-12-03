/**
 * dsh-persona-state：把 work_state 的推进状态作为**每步重装**的 prompt context 注入。
 *
 * 机制：ctx.systemPrompt.context({ name, order, text })，text 是 provider 函数，
 * 每次组装重新求值；结果是 loop 拥有的运行时快照（user 角色），不进 prefix 缓存。
 *
 * 铁律：
 *   1. fail-open —— 读库 / 求值 / 装载任何故障只降级日志，绝不阻断回合或宿主启动。
 *   2. 块头写明「harness 记的，不是她说的」，否则会被读成她的话。
 *   3. 只放事实，不放判断。
 *
 * 为什么没有 `export const Config`：本插件经 junction 从 workspace 装载，realpath 不在
 * profile 树内，import 宿主包（@deepseek-ai/schemastery）会 MODULE_NOT_FOUND
 * （dev-lessons 环境与路径 29）。省掉 schema，配置在 apply 里带默认值兜底。
 * @module dsh-persona-state
 */

import { buildStateText, orEmpty } from "./state.mjs"
import { defaultDbPath, readWorkState } from "./workstate.mjs"

export const name = "persona-state"
export const inject = ["systemPrompt"]

const DEFAULTS = {
  enabled: true,
  dbPath: "",
  scopeId: "",
  order: 200,
  maxChars: 400,
  header: "运行状态（harness 记的，不是她说的）",
}

export function apply(ctx, config = {}) {
  try {
    const cfg = { ...DEFAULTS, ...(config && typeof config === "object" ? config : {}) }
    if (cfg.enabled === false) return
    const dbPath = cfg.dbPath || defaultDbPath()

    const render = () => {
      try {
        const work = readWorkState(dbPath, cfg.scopeId || undefined)
        return orEmpty(buildStateText({ now: new Date(), work, maxChars: cfg.maxChars, header: cfg.header }))
      } catch (err) {
        ctx.logger?.warn?.("[persona-state] render degraded: " + (err instanceof Error ? err.message : String(err)))
        return ""
      }
    }

    ctx.effect(
      () => ctx.systemPrompt.context({ name: "persona:state", order: cfg.order, text: render }),
      "persona-state.context()",
    )
  } catch (err) {
    // 装载期也不许把宿主带走（apply 抛错 = loader entry 失败 = 宿主退出）。
    ctx?.logger?.warn?.("[persona-state] apply degraded: " + (err instanceof Error ? err.message : String(err)))
  }
}