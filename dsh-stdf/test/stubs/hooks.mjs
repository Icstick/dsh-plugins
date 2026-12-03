// 让插件源码在**裸仓库**（无 node_modules）里也能被测试加载：
// 用 node:module 的同步 resolve 钩子把宿主的 peer 依赖指向 test/stubs。
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'

const MAP = new Map([
  ['@deepseek-ai/dsh-tools', fileURLToPath(new URL('./dsh-tools.mjs', import.meta.url))],
  ['@deepseek-ai/schemastery', fileURLToPath(new URL('./schemastery.mjs', import.meta.url))],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    const hit = MAP.get(specifier)
    if (hit) return { url: new URL('file://' + hit.replace(/\\/g, '/')).href, shortCircuit: true }
    return nextResolve(specifier, context)
  },
})
