/**
 * dsh-yuki-moment —— 「此刻」：每步重装的运行时快照里，放一句御影雪正在过的日子。
 *
 * 机制与 dsh-persona-state 同源：ctx.systemPrompt.context({ name, order, text })，text 是 provider 函数，
 * 结果渲染成 loop 拥有的运行时快照（user 角色），不进 prefix 缓存。
 *
 * 与它的分工（别混）：
 *   - persona-state 放**事实**，块头写明「harness 记的，不是她说的」，order 200。
 *   - 本插件放**她自己的话**（第一人称、无块头），order 150，落在状态块之前。
 *   两块混在一处，模型会把状态当成她的话 —— persona-state 的 README 专门警告过。
 *
 * 会话内固定：按 assembleCtx.scope 缓存。scope 拿不到才退化成时间窗。
 * （云端那份按 (scope, 30 分钟窗) 缓存，实测跨窗会换一句；这边不跨。）
 *
 * 铁律：fail-open（读语料/求值/装载任何故障只降级日志）；不编历史；配置带默认值兜底。
 * 为什么没有 `export const Config`：本插件经 junction 从 workspace 装载，realpath 不在 profile 树内，
 * import 宿主包（@deepseek-ai/schemastery）会 MODULE_NOT_FOUND（dev-lessons 环境与路径 29）。
 * @module dsh-yuki-moment
 */

import os from "node:os";
import path from "node:path";
import { renderMoment } from "./moment.mjs";

export const name = "yuki-moment";
export const inject = ["systemPrompt"];

const DEFAULTS = {
  enabled: true,
  dir: "",
  order: 150,
  refreshMs: 0,                 // 0 = 同一个 scope 内永不重抽（会话内固定）
  fallbackWindowMs: 30 * 60 * 1000,  // 拿不到 scope 时的退化窗口
  debugScope: false,
};

export function apply(ctx, config = {}) {
  try {
    const cfg = { ...DEFAULTS, ...(config && typeof config === "object" ? config : {}) };
    if (cfg.enabled === false) return;

    const home = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
    const dir = cfg.dir || path.join(home, "persona", "moments");
    const cache = new Map();
    let scopeLogged = false;

    const keyOf = (assembleCtx) => {
      const raw = assembleCtx && assembleCtx.scope != null ? String(assembleCtx.scope) : "";
      if (raw) {
        if (cfg.debugScope && !scopeLogged) {
          scopeLogged = true;
          ctx.logger?.info?.("[yuki-moment] scope=" + JSON.stringify(raw));
        }
        const win = cfg.refreshMs > 0 ? "#" + Math.floor(Date.now() / cfg.refreshMs) : "";
        return "s:" + raw + win;
      }
      return "w:" + Math.floor(Date.now() / cfg.fallbackWindowMs);
    };

    const render = (assembleCtx) => {
      try {
        const key = keyOf(assembleCtx);
        const hit = cache.get(key);
        if (typeof hit === "string") return hit;
        const text = renderMoment(dir, new Date()) || "";
        if (cache.size > 32) cache.clear();
        cache.set(key, text);
        return text;
      } catch (err) {
        ctx.logger?.warn?.("[yuki-moment] render degraded: " + (err instanceof Error ? err.message : String(err)));
        return "";
      }
    };

    ctx.effect(
      () => ctx.systemPrompt.context({ name: "yuki:moment", order: cfg.order, text: render }),
      "yuki-moment.context()",
    );
  } catch (err) {
    // 装载期也不许把宿主带走。
    ctx?.logger?.warn?.("[yuki-moment] apply degraded: " + (err instanceof Error ? err.message : String(err)));
  }
}
