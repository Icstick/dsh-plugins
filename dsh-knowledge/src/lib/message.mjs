// 消息构造的等价最小实现（@deepseek-ai/dsh-llm 的替代）。
//
// 为什么自带：子路径 entry 里 `import '@deepseek-ai/dsh-llm'` 解析不到且静默不挂载
// （wv-20261025-002）。真装语义（0.2.1-rc.2 实装，dsh-llm/lib/index.js）：
//   createMessage(input)     = deepFreeze(structuredClone({ ...input, id: randomUUID() }))
//   createUserMessage(input) = createMessage({ ...input, role: 'user' })
//   brandString(x) 是恒等函数（dsh-brand），对 id 无运行时影响。
// 也就是说：结构化克隆一份、盖一个 uuid、整棵冻结后返回；调用方拿到的是不可变副本，
// 与注入链下游（decision.messages）共享引用也不会被就地改动。

import { randomUUID } from 'node:crypto'

/** 递归冻结（对象/数组）；用 WeakSet 挡环，重复引用不会反复走。 */
export function deepFreeze (value) {
  const seen = new WeakSet()
  const walk = (node) => {
    if (node === null || typeof node !== 'object') return
    if (seen.has(node)) return
    seen.add(node)
    Object.freeze(node)
    for (const key of Object.keys(node)) walk(node[key])
  }
  walk(value)
  return value
}

/** 造一条带 id 的不可变消息。 */
export function createMessage (input) {
  return deepFreeze(structuredClone({ ...input, id: randomUUID() }))
}

/** 造一条 user 角色消息（召回注入用）。 */
export function createUserMessage (input) {
  return createMessage({ ...input, role: 'user' })
}
