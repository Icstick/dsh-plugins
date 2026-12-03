// 测试替身：真实 @deepseek-ai/schemastery 由宿主提供。
// 只实现本插件 Config 用到的 z.object({k: z.number().default(n)}) 与 z.string()。
class Str {
  default(v) { this._default = v; return this }
  optional() { return this }
}
class Num {
  default(v) { this._default = v; return this }
}
export function string() { return new Str() }
export function number() { return new Num() }
export function object(shape) {
  const defaults = {}
  for (const [k, v] of Object.entries(shape ?? {})) {
    if (v && Object.prototype.hasOwnProperty.call(v, '_default')) defaults[k] = v._default
  }
  return { shape, defaults, __isStubSchema: true }
}
export default { string, number, object }
