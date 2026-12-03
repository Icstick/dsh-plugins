// defineTool 的等价最小实现（@deepseek-ai/dsh-tools 的替代）。
//
// 为什么自带：子路径 entry 里 `import '@deepseek-ai/dsh-tools'` 解析不到且静默不挂载
// （wv-20261025-002）。本文件产出与真装 defineTool **结构等价**的对象：
//   { name, description, parameters(JSON Schema), output: { schema, render }, execute, ... }
// 真装语义（0.2.1-rc.2 实装）：
//   1. 参数 spec 编译成 JSON Schema 后**在 execute 里**逐次校验，违规抛 ToolArgsError；
//   2. render 保留原样（不校验）；
//   3. isConcurrencySafe 先校验参数，非法一律 false（保守并流分类）；
//   4. presentCall / presentResult 软校验（非法返回 undefined）；
//   5. timeoutMs 必须正有限。
// 对照证据见 test/equiv-dsh-tools.mjs（拿真装 defineTool 逐字段比对）。

import {
  parameterSchemaSpecToJsonSchema,
  valueSchemaSpecToJsonSchema,
  validateJsonSchemaValue,
} from './json-schema.mjs'

/** 模型给的参数不合法。名字与 code 与 dsh-tools 的 ToolArgsError 一致。 */
export class ToolArgsError extends Error {
  constructor (violations) {
    super('invalid arguments: ' + violations.join('; '))
    this.name = 'ToolArgsError'
    this.code = 'INVALID_ARGS'
    this.violations = violations
  }
}

/**
 * 定义一个可在 ctx.tools.register() 上注册的工具。
 * @param {object} options name/description/parameters/output/execute 等
 * @returns {{name: string, description: string, parameters: object, output: object, execute: Function}}
 */
export function defineTool (options) {
  if (options.timeoutMs !== undefined && (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)) {
    throw new Error('defineTool(' + options.name + '): timeoutMs must be a positive finite number')
  }
  const userExecute = options.execute
  const userRender = options.output.render
  const userPresentationMeta = options.output.presentationMeta
  const userPresentCall = options.presentCall
  const userPresentResult = options.presentResult
  const userIsConcurrencySafe = options.isConcurrencySafe

  const parameters = parameterSchemaSpecToJsonSchema(options.parameters)
  const outputSchema = valueSchemaSpecToJsonSchema(options.output.schema)
  const validate = (args) => validateJsonSchemaValue(parameters, args, '')

  const tool = {
    name: options.name,
    description: options.description,
    parameters,
    output: {
      schema: outputSchema,
      render (args, value) {
        return userRender(args, value)
      },
      ...(userPresentationMeta === undefined ? {} : {
        presentationMeta (args, value) {
          return userPresentationMeta(args, value)
        },
      }),
    },
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    async execute (args, exec) {
      const violations = validate(args)
      if (violations.length > 0) throw new ToolArgsError(violations)
      return userExecute(args, exec)
    },
  }

  // 展示层可能在 replay 里收到旧版本的参数，软校验：宁可不展示也不能抛。
  if (userPresentCall) {
    tool.presentCall = (args) => {
      if (validate(args).length > 0) return undefined
      return userPresentCall(args)
    }
  }
  if (userPresentResult) {
    tool.presentResult = (args, result) => {
      if (validate(args).length > 0) return undefined
      return userPresentResult(args, result)
    }
  }
  if (userIsConcurrencySafe) {
    tool.isConcurrencySafe = (args) => {
      if (validate(args).length > 0) return false
      return userIsConcurrencySafe(args)
    }
  }
  return tool
}

export default defineTool
