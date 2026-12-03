// dsh-stdf — STDF V4 binary ATE test-data tools for DeepSeek Harness.
//
// Tools:
//   stdf_summary — file-level overview: version, record counts, lot info,
//                  device pass/fail + yield, bin distribution, per-test counts.
//   stdf_query   — extract records by type (FAR/MIR/PRR/PTR/... or TYP.SUB),
//                  rendered as a markdown table with pagination.
//
// File access: plain node:fs, read-only, size-capped. The parser core
// (lib/stdf-format.mjs) is dependency-free and unit-tested against a
// synthetic STDF V4 fixture (test/stdf.test.mjs).

import { defineTool } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import { readFileSync, statSync } from 'node:fs'
import { parseStdf } from './lib/stdf-format.mjs'
import { renderSummary, renderQuery, selectRecords } from './lib/render.mjs'

export const name = 'tool-stdf'

export const inject = ['tools', 'systemPrompt']

const DEFAULT_MAX_FILE_BYTES = 256 * 1024 * 1024
const DEFAULT_QUERY_MAX_RECORDS = 200

/** Plugin config: file-size ceiling and per-query record cap. */
export const Config = z.object({
  maxFileBytes: z.number().default(DEFAULT_MAX_FILE_BYTES),
  queryMaxRecords: z.number().default(DEFAULT_QUERY_MAX_RECORDS),
})

/** Read + size-cap one local file; friendly errors for model consumption. */
function readStdfFile(filePath, maxBytes) {
  if (!filePath || filePath.trim().length === 0) throw new Error('file_path must be a non-empty string')
  let st
  try {
    st = statSync(filePath)
  } catch {
    throw new Error(`cannot stat "${filePath}": file not found`)
  }
  if (!st.isFile()) throw new Error(`"${filePath}" is not a regular file`)
  if (st.size > maxBytes) {
    throw new Error(`"${filePath}" is ${st.size} bytes; the ${maxBytes}-byte cap refuses it. Raise maxFileBytes if you trust this file.`)
  }
  return readFileSync(filePath)
}

function parsePositiveInteger(v, label) {
  if (!Number.isInteger(v) || v < 1) throw new Error(`${label} must be a positive integer`)
  return v
}

/** 0 是合法的「从头开始」（2026-09-10 修复 offset=0 抛错的边界）。 */
function parseNonNegativeInteger(v, label) {
  if (!Number.isInteger(v) || v < 0) throw new Error(`${label} must be a non-negative integer`)
  return v
}

export function apply(ctx, config) {
  const maxFileBytes = config.maxFileBytes
  const queryMaxRecords = config.queryMaxRecords

  ctx.systemPrompt.section({
    name: 'tool:stdf',
    order: 115,
    text: 'Use stdf_summary for a quick overview of a STDF binary ATE test-data file and stdf_query to extract individual records. STDF is big-endian and binary — never read it with the read tool; parser errors, unknown record types, and byte-level caveats are reported by the tools themselves.',
  })

  ctx.tools.register(defineTool({
    name: 'stdf_summary',
    description: 'Parse a STDF V4 binary ATE test-data file and return a summary: format version, record-type counts, lot identity, device pass/fail and yield, hard/soft bin distribution, and per-test result counts. Read-only.',
    parameters: {
      file_path: {
        type: 'string',
        required: true,
        description: 'Path to the local .stdf/.std binary file.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    isConcurrencySafe: () => true,
    async execute(args) {
      const buf = readStdfFile(args.file_path, maxFileBytes)
      const parsed = parseStdf(buf)
      return { text: renderSummary(args.file_path, buf.length, parsed) }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'stdf_query',
    description: 'Extract records from a STDF V4 binary ATE test-data file by type name (e.g. PRR, PTR, MIR, FTR, HBR) or TYP.SUB key (e.g. 5.20), rendered as a markdown table with offset/limit pagination. Read-only.',
    parameters: {
      file_path: {
        type: 'string',
        required: true,
        description: 'Path to the local .stdf/.std binary file.',
      },
      record_type: {
        type: 'string',
        required: true,
        description: 'Record name (FAR/ATR/MIR/MRR/PCR/HBR/SBR/PMR/PGR/PLR/RDR/SDR/WIR/WRR/WCR/PIR/PRR/TSR/PTR/MPR/FTR/BPS/EPS/GDR/DTR) or TYP.SUB key (e.g. "5.20"), or "all".',
      },
      offset: {
        type: 'number',
        description: 'Zero-based first record to return. Defaults to 0.',
      },
      limit: {
        type: 'number',
        description: `Maximum records to return. Defaults to 50; hard cap ${queryMaxRecords}.`,
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    isConcurrencySafe: () => true,
    async execute(args) {
      const buf = readStdfFile(args.file_path, maxFileBytes)
      const parsed = parseStdf(buf)
      // 契约：offset 是**从 0 开始的零基页码**（工具描述与 renderQuery 都按此呈现：offset=0 显示第 1 条）。
      // 旧实现无条件减 1 再按正整数校验，于是显式传 offset=0 —— 也就是默认值本身 —— 必然抛
      // "offset must be a positive integer"；顺带把真实越界 offset 静默钳到 0（传 999 返回第 1 页）。
      const offset = args.offset === undefined ? 0 : parseNonNegativeInteger(args.offset, 'offset')
      const limit = args.limit === undefined ? 50 : parsePositiveInteger(args.limit, 'limit')
      if (limit > queryMaxRecords) throw new Error(`limit ${limit} exceeds the ${queryMaxRecords} cap`)
      const selected = selectRecords(parsed, args.record_type)
      const page = selected.slice(offset, offset + limit)
      const text = renderQuery(args.file_path, page, args.record_type, offset, limit, selected.length)
      return { text }
    },
  }))
}
