// 让插件源码在**裸仓库**（无 node_modules）里也能被测试加载：
// 用 node:module 的同步 resolve 钩子把宿主的 peer 依赖指向 test/stubs。
//
// 沿用 plugins/dsh-stdf/test/stubs/hooks.mjs 的同一约定。
// 与 stdf 那版唯一的差别：这里用 new URL(…, import.meta.url) 直接得到 file URL，
// 不再手工拼 'file://' + 路径（Windows 盘符在手工拼接下容易拼出 host 段）。
import { registerHooks } from 'node:module'

const MAP = new Map([
  ['@deepseek-ai/dsh-tools', new URL('./dsh-tools.mjs', import.meta.url).href],
  ['@deepseek-ai/schemastery', new URL('./schemastery.mjs', import.meta.url).href],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    const hit = MAP.get(specifier)
    if (hit) return { url: hit, shortCircuit: true }
    return nextResolve(specifier, context)
  },
})
