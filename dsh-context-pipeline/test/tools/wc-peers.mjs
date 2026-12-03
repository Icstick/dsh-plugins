// test/tools/wc-peers.mjs —— 只给**离线测试**用的解析钩子（`node --import` 加载）。
//
// 为什么需要：合体包**故意不带** node_modules/@deepseek-ai/dsh-tools。
//   · 运行时由 DSH 自己提供（实测：本机 11 个零 node_modules 的插件同样 import @deepseek-ai/*，照样加载）；
//   · 更不能链 WC 仓里的 0.1.0-rc.8 —— ACP 的 src/adaptive-context/tools.mjs 头部记着这个坑：
//     链到本地 rc.8 会用旧 handler 范式，工具注册**静默失效**（2026-09-04 真实踩过）。
// 但离线跑测试时没有 DSH 运行时，Node 找不到这个包，WC 那半的测试就全在 import 阶段挂掉。
// 所以：测试里借 WC 源仓的那份副本（就是这些测试本来就是对着它写的），运行时一概不管。
//
// 作用域很窄：只映射 @deepseek-ai/dsh-tools 一个说明符，其它一律交给下一个 resolver。
// 覆盖位置：环境变量 DSH_WC_PEERS_ROOT（默认指向 WC 源仓）。
import { registerHooks } from 'node:module'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const WC_ROOT = process.env.DSH_WC_PEERS_ROOT || 'D:/DSH_workspace/plugins/self/dsh-work-continuity'
const TARGET = '@deepseek-ai/dsh-tools'

let resolved
try {
  const req = createRequire(WC_ROOT + '/package.json')
  resolved = pathToFileURL(req.resolve(TARGET)).href
} catch (error) {
  throw new Error('[wc-peers] 找不到 ' + TARGET + '（在 ' + WC_ROOT + ' 下）：' + String(error?.message ?? error))
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === TARGET) return { url: resolved, shortCircuit: true }
    return nextResolve(specifier, context)
  },
})
