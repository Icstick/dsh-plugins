// 测试替身：真实的 @deepseek-ai/dsh-tools 由宿主提供，裸仓库里没有该依赖。
// defineTool 只是原样返回定义对象（与上游 semantics 一致：返回 registry-ready definition）。
//
// 沿用 plugins/dsh-stdf/test/stubs/dsh-tools.mjs 的同一约定。
export function defineTool(options) {
  return options
}
