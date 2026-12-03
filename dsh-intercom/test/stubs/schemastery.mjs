// 测试替身：真实的 @deepseek-ai/schemastery 由宿主提供，裸仓库里没有该依赖。
// 只实现本插件 Config 用到的形态：z.string() / z.number() / z.array() / z.object({…})，
// 以及它们的 .default(v) / .optional()。默认值收集进 defaults，供测试读出「插件自带的标量缺省」。
//
// 沿用 plugins/dsh-stdf/test/stubs/schemastery.mjs 的同一约定（这一版多一个 array()，
// 因为 intercom 的 Config 里 ports 是 z.array(z.number())，多 peer 后 peers 也是 array）。
class Node {
  constructor(kind) { this.__kind = kind }
  default(v) { this._default = v; return this }
  optional() { return this }
  describe() { return this }
}

export function string() { return new Node('string') }
export function number() { return new Node('number') }
export function boolean() { return new Node('boolean') }
export function array(inner) {
  const n = new Node('array')
  n.inner = inner
  return n
}
export function object(shape) {
  const n = new Node('object')
  n.shape = shape
  const defaults = {}
  for (const [k, v] of Object.entries(shape ?? {})) {
    if (v && Object.prototype.hasOwnProperty.call(v, '_default')) defaults[k] = v._default
  }
  n.defaults = defaults
  n.__isStubSchema = true
  return n
}
export default { string, number, boolean, array, object }
