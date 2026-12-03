// 本地 JSON Schema 编译 + 校验（@deepseek-ai/dsh-tools 的等价最小实现）。
//
// 为什么存在：本包要能作为**子路径 entry**被 DSH 加载。DSH 的 loader 加载子路径 entry 时，
// entry 模块里的 `import '@deepseek-ai/*'` 会失败且静默不挂载（2026-10-25 双探针实测，
// wv-20261025-002），所以工具定义这一层必须自带，不能 import dsh-tools。
//
// 语义对照（0.2.1-rc.2 实装，app.asar/dsh/node_modules/@deepseek-ai/dsh-tools/lib/index.js）：
//   parameterSchemaSpecToJsonSchema(spec) -> { type:'object', properties, required? }
//     —— 注意：**不带 additionalProperties**（隐式根对象保持开放）。
//   valueSchemaSpecToJsonSchema(spec)     -> 同名 spec 的递归编译（required 只在属性位置合法）。
//   validateJsonSchemaValue(schema, value, path) -> 违规字符串数组，空数组 = 合法。
// 这里只覆盖 run 期真实用到的子集（string/number/integer/boolean/null/array/object/oneOf），
// 但错误措辞与真装保持一致，便于对照。

const ANNOTATION_KEYS = ['description', 'title', 'default', 'examples']
const SCHEMA_TYPES = ['string', 'number', 'integer', 'boolean', 'null', 'array', 'object', 'json']

/** 作者侧 schema 写错时的错误（等价于 dsh-tools 的 JsonSchemaError）。 */
export class JsonSchemaError extends TypeError {
  constructor (issues) {
    super('invalid schema:\n' + issues.map((issue) => '  - ' + issue).join('\n'))
    this.name = 'JsonSchemaError'
    this.issues = issues
  }
}

function authorError (message) {
  throw new JsonSchemaError([message])
}

function isRecord (value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function copyAnnotations (source, target) {
  if (Object.hasOwn(source, 'description')) target.description = source.description
  if (Object.hasOwn(source, 'title')) target.title = source.title
  if (Object.hasOwn(source, 'default')) target.default = source.default
  if (Object.hasOwn(source, 'examples')) target.examples = source.examples
}

function assertAuthorKeys (source, path, allowed) {
  for (const key of Object.keys(source)) {
    if (!allowed.includes(key)) authorError(path + '.' + key + ' is not supported by the value schema DSL')
  }
}

/** 编译一个 value 节点。allowRequired = 该位置允许写 `required: true`（只有属性位允许）。 */
export function compileValueNode (input, path, allowRequired) {
  if (!isRecord(input)) authorError(path + ' must be a value schema object')
  if (Object.hasOwn(input, 'required') && input.required !== true) authorError(path + '.required must be true when present')
  const authorKeys = [...ANNOTATION_KEYS, ...(allowRequired ? ['required'] : [])]
  const node = {}

  if (Object.hasOwn(input, 'oneOf')) {
    assertAuthorKeys(input, path, [...authorKeys, 'oneOf', 'type'])
    if (Object.hasOwn(input, 'type')) authorError(path + ' cannot declare both type and oneOf')
    if (!Array.isArray(input.oneOf) || input.oneOf.length < 2) authorError(path + '.oneOf must be an array of at least two value schemas')
    copyAnnotations(input, node)
    node.oneOf = input.oneOf.map((branch, index) => compileValueNode(branch, path + '.oneOf[' + index + ']', false))
    return node
  }

  const type = Object.hasOwn(input, 'type') ? input.type : undefined
  switch (type) {
    case 'json':
      assertAuthorKeys(input, path, [...authorKeys, 'type'])
      copyAnnotations(input, node)
      return node
    case 'object': {
      assertAuthorKeys(input, path, [...authorKeys, 'type', 'properties', 'additionalProperties'])
      if (typeof input.additionalProperties !== 'boolean') authorError(path + '.additionalProperties must be explicitly true or false')
      node.type = 'object'
      copyAnnotations(input, node)
      node.additionalProperties = input.additionalProperties
      if (Object.hasOwn(input, 'properties')) {
        const compiled = compilePropertyMap(input.properties, path + '.properties')
        node.properties = compiled.properties
        if (compiled.required !== undefined) node.required = compiled.required
      }
      return node
    }
    case 'array':
      assertAuthorKeys(input, path, [...authorKeys, 'type', 'items'])
      node.type = 'array'
      copyAnnotations(input, node)
      if (Object.hasOwn(input, 'items')) node.items = compileValueNode(input.items, path + '.items', false)
      return node
    case 'string':
    case 'number':
    case 'integer':
    case 'boolean':
    case 'null': {
      assertAuthorKeys(input, path, [...authorKeys, 'type', 'enum', 'const'])
      node.type = type
      copyAnnotations(input, node)
      if (Object.hasOwn(input, 'enum')) {
        if (!Array.isArray(input.enum) || input.enum.length === 0) authorError(path + '.enum must be a non-empty array of scalar values')
        node.enum = Array.from(input.enum)
      }
      if (Object.hasOwn(input, 'const')) node.const = input.const
      return node
    }
    default:
      authorError(path + '.type must be string/number/integer/boolean/null/array/object/json, or use oneOf')
  }
}

/** 编译一层「隐式属性表」：每项是一个 value schema，可带 `required: true`。 */
export function compilePropertyMap (input, path) {
  if (!isRecord(input)) authorError(path + ' must be an object of value schemas')
  const properties = {}
  const required = []
  for (const [key, spec] of Object.entries(input)) {
    if (!isRecord(spec)) authorError(path + '.' + key + ' must be a value schema object')
    if (Object.hasOwn(spec, 'required') && spec.required !== true) authorError(path + '.' + key + '.required must be true when present')
    if (spec.required === true) required.push(key)
    // defineProperty 而不是 obj[key] = ...：`__proto__` 这样的键名不能被赋成原型。
    Object.defineProperty(properties, key, {
      value: compileValueNode(spec, path + '.' + key, true),
      enumerable: true,
      configurable: true,
      writable: true,
    })
  }
  return required.length > 0 ? { properties, required } : { properties }
}

/** 轻量边界检查：只允许受支持的 JSON Schema 关键字（对应 assertSupportedJsonSchema）。 */
export function assertSupportedJsonSchema (schema, path = 'schema') {
  if (!isRecord(schema)) authorError(path + ' must be a JSON Schema object')
  const allowed = ['type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'oneOf', ...ANNOTATION_KEYS]
  for (const key of Object.keys(schema)) {
    if (!allowed.includes(key)) authorError(path + '.' + key + ' is not a supported JSON Schema keyword')
  }
  if (Object.hasOwn(schema, 'type') && !SCHEMA_TYPES.includes(schema.type)) authorError(path + '.type must be one of ' + SCHEMA_TYPES.join('/'))
  if (Object.hasOwn(schema, 'properties')) {
    if (!isRecord(schema.properties)) authorError(path + '.properties must be an object')
    for (const [key, child] of Object.entries(schema.properties)) assertSupportedJsonSchema(child, path + '.properties.' + key)
  }
  if (Object.hasOwn(schema, 'items')) assertSupportedJsonSchema(schema.items, path + '.items')
  if (Object.hasOwn(schema, 'oneOf')) {
    if (!Array.isArray(schema.oneOf) || schema.oneOf.length < 2) authorError(path + '.oneOf must hold at least two schemas')
    schema.oneOf.forEach((branch, index) => assertSupportedJsonSchema(branch, path + '.oneOf[' + index + ']'))
  }
  if (Object.hasOwn(schema, 'required') && !Array.isArray(schema.required)) authorError(path + '.required must be an array of property names')
  return schema
}

/** 参数表 spec -> JSON Schema（隐式开放根对象，无 additionalProperties）。 */
export function parameterSchemaSpecToJsonSchema (spec) {
  const compiled = compilePropertyMap(spec, 'parameters')
  const schema = {
    type: 'object',
    properties: compiled.properties,
    ...(compiled.required === undefined ? {} : { required: compiled.required }),
  }
  assertSupportedJsonSchema(schema)
  return schema
}

/** 输出值 spec -> JSON Schema。 */
export function valueSchemaSpecToJsonSchema (spec) {
  const schema = compileValueNode(spec, 'schema', false)
  assertSupportedJsonSchema(schema)
  return schema
}

function diagnosticPath (path) {
  return path
}

function propertyPath (path, key) {
  return path === '' || path === 'value' ? key : path + '.' + key
}

function isPlainJsonRecord (value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  return true
}

function checkNode (schema, value, path, out) {
  if (Object.hasOwn(schema, 'oneOf')) {
    let matches = 0
    for (const branch of schema.oneOf) {
      const branchOut = []
      checkNode(branch, value, path, branchOut)
      if (branchOut.length === 0) matches++
    }
    if (matches !== 1) out.push('"' + diagnosticPath(path) + '" must match exactly one oneOf branch (matched ' + matches + ')')
    return
  }

  const type = Object.hasOwn(schema, 'type') ? schema.type : undefined
  if (type === undefined) return

  switch (type) {
    case 'object': {
      if (!isPlainJsonRecord(value)) {
        out.push('"' + diagnosticPath(path) + '" must be an object')
        return
      }
      const properties = Object.hasOwn(schema, 'properties') ? schema.properties : {}
      const required = Object.hasOwn(schema, 'required') ? schema.required : []
      for (const key of required) {
        if (!Object.hasOwn(value, key) || value[key] === undefined) out.push('missing required property "' + propertyPath(path, key) + '"')
      }
      for (const [key, child] of Object.entries(properties)) {
        if (!Object.hasOwn(value, key) || value[key] === undefined) continue
        checkNode(child, value[key], propertyPath(path, key), out)
      }
      if (schema.additionalProperties === false) {
        for (const key of Object.keys(value)) {
          if (!Object.hasOwn(properties, key)) out.push('"' + propertyPath(path, key) + '" is not a declared property (additionalProperties: false)')
        }
      }
      return
    }
    case 'array': {
      if (!Array.isArray(value)) {
        out.push('"' + diagnosticPath(path) + '" must be an array')
        return
      }
      if (Object.hasOwn(schema, 'items')) {
        value.forEach((item, index) => checkNode(schema.items, item, path + '[' + index + ']', out))
      }
      return
    }
    case 'string':
      if (typeof value !== 'string') out.push('"' + diagnosticPath(path) + '" must be a string')
      break
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) out.push('"' + diagnosticPath(path) + '" must be a finite number')
      break
    case 'integer':
      if (!Number.isInteger(value)) out.push('"' + diagnosticPath(path) + '" must be an integer')
      break
    case 'boolean':
      if (typeof value !== 'boolean') out.push('"' + diagnosticPath(path) + '" must be a boolean')
      break
    case 'null':
      if (value !== null) out.push('"' + diagnosticPath(path) + '" must be null')
      break
    case 'json':
      return
    default:
      out.push('"' + diagnosticPath(path) + '" has an unsupported schema type "' + type + '"')
      return
  }

  if (Array.isArray(schema.enum) && !schema.enum.some((entry) => entry === value)) {
    out.push('"' + diagnosticPath(path) + '" must be one of ' + JSON.stringify(schema.enum))
  }
  if (Object.hasOwn(schema, 'const') && schema.const !== value) {
    out.push('"' + diagnosticPath(path) + '" must be ' + JSON.stringify(schema.const))
  }
}

/** 按 JSON Schema 校验一个值；返回违规字符串数组（空 = 合法）。 */
export function validateJsonSchemaValue (schema, value, path = 'value') {
  const violations = []
  checkNode(schema, value, path, violations)
  return violations
}
