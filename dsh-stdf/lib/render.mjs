// Text rendering for stdf_summary / stdf_query outputs.
import { partPassed, tsToIso } from './stdf-format.mjs'

const MAX_LINE = 80

export function clip(v, max = MAX_LINE) {
  const s = String(v ?? '')
  return s.length > max ? s.slice(0, max - 3) + '...' : s
}

/** Plain field value for display; strings keep their text, byte blobs report length. */
export function plainValue(v) {
  if (v === null || v === undefined) return ''
  if (typeof v === 'string') return v
  if (Array.isArray(v)) return v.map(plainValue).join(',')
  if (typeof v === 'object') {
    if ('text' in v) return v.text
    if ('bits' in v) return `<${v.bits} bits>`
    if ('length' in v) return `<${v.length} bytes>`
    return JSON.stringify(v)
  }
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Math.round(v * 1e6) / 1e6)
  return String(v)
}

function fmtCounts(countByType) {
  const lines = []
  for (const [key, n] of Object.entries(countByType)) lines.push(`${key}: ${n}`)
  return lines.join('\n')
}

/** Build the stdf_summary text block. */
export function renderSummary(filePath, sizeBytes, parsed) {
  const out = []
  out.push(`STDF Summary — ${filePath} (${sizeBytes} bytes)`)
  out.push('')

  const { far, stats } = parsed
  if (far) {
    const cpu = { 1: '68000', 2: '68020', 3: 'VAX', 4: 'Sun-3', 5: 'Sun-4', 6: 'Intel x86', 7: 'MIPS', 8: 'PowerPC', 9: 'ARM' }[far.cpuType] || `type ${far.cpuType}`
    out.push(`Format: STDF V${far.stdfVer} (CPU_TYPE=${far.cpuType} ${cpu})`)
  }
  out.push(`Records: ${stats.recordCount} total`)
  out.push('')
  out.push('Record counts:')
  out.push(fmtCounts(stats.countByType))
  if (stats.unknownTypes.length > 0) {
    out.push('')
    out.push(`Unknown record types (skipped, not parsed): ${stats.unknownTypes.join(', ')}`)
  }
  if (stats.parseErrors > 0) {
    out.push('')
    out.push(`Parse warnings (${stats.parseErrors}, first ${parsed.errors.length} shown):`)
    for (const e of parsed.errors) out.push(`- ${e}`)
  }

  // Lot info from MIR
  const mir = parsed.records.find((r) => r.name === 'MIR')
  if (mir) {
    out.push('')
    out.push('Lot:')
    out.push(`- LOT_ID: ${plainValue(mir.LOT_ID)}`)
    out.push(`- PART_TYP: ${plainValue(mir.PART_TYP)}`)
    out.push(`- JOB_NAM: ${plainValue(mir.JOB_NAM)}`)
    out.push(`- NODE_NAM: ${plainValue(mir.NODE_NAM)}`)
    out.push(`- TSTR_TYP: ${plainValue(mir.TSTR_TYP)}`)
    out.push(`- START_T: ${tsToIso(mir.START_T)}`)
    out.push(`- LOT_ID byte length: ${mir.LOT_ID?.bytes}`)
  }
  const mrr = parsed.records.find((r) => r.name === 'MRR')
  if (mrr) out.push(`- FINISH_T: ${tsToIso(mrr.FINISH_T)} (DISP_COD=${plainValue(mrr.DISP_COD)})`)

  // Devices from PRR
  const prrs = parsed.records.filter((r) => r.name === 'PRR')
  if (prrs.length > 0) {
    const pass = prrs.filter(partPassed).length
    const fail = prrs.length - pass
    out.push('')
    out.push(`Devices: ${prrs.length} (${pass} pass, ${fail} fail)`)
    out.push(`Yield: ${((pass / prrs.length) * 100).toFixed(2)}%`)
    // bin distribution from PRR
    const hard = new Map()
    const soft = new Map()
    for (const p of prrs) {
      hard.set(p.HARD_BIN, (hard.get(p.HARD_BIN) || 0) + 1)
      soft.set(p.SOFT_BIN, (soft.get(p.SOFT_BIN) || 0) + 1)
    }
    out.push(`Hard bins (from PRR): ${[...hard.entries()].sort((a, b) => a[0] - b[0]).map(([b, n]) => `bin${b}=${n}`).join(', ')}`)
    out.push(`Soft bins (from PRR): ${[...soft.entries()].sort((a, b) => a[0] - b[0]).map(([b, n]) => `bin${b}=${n}`).join(', ')}`)
  } else {
    // fall back to HBR/SBR
    const hbrs = parsed.records.filter((r) => r.name === 'HBR')
    const sbrs = parsed.records.filter((r) => r.name === 'SBR')
    if (hbrs.length) out.push('\nHard bins (HBR): ' + hbrs.map((r) => `bin${r.HBIN_NUM}=${r.HBIN_CNT}(${plainValue(r.HBIN_PF)})`).join(', '))
    if (sbrs.length) out.push('\nSoft bins (SBR): ' + sbrs.map((r) => `bin${r.SBIN_NUM}=${r.SBIN_CNT}(${plainValue(r.SBIN_PF)})`).join(', '))
  }

  // Tests from PTR/MPR/FTR, deduplicated by test number
  const tests = new Map()
  for (const r of parsed.records) {
    if (!['PTR', 'MPR', 'FTR'].includes(r.name)) continue
    if (!tests.has(r.TEST_NUM)) {
      tests.set(r.TEST_NUM, { text: plainValue(r.TEST_TXT), results: 0, fails: 0 })
    }
    const t = tests.get(r.TEST_NUM)
    t.results++
    if (r.TEST_FLG & 0x80) t.fails++
  }
  if (tests.size > 0) {
    out.push('')
    out.push(`Tests (${tests.size} distinct):`)
    for (const [num, t] of [...tests.entries()].sort((a, b) => a[0] - b[0])) {
      out.push(`- #${num} ${clip(t.text, 50)} — ${t.results} results, ${t.fails} fail`)
    }
  }

  return out.join('\n')
}

/** Query helper: filter records by type name or 'TYP.SUB' key. */
export function selectRecords(parsed, recordType) {
  const want = recordType.toUpperCase()
  return parsed.records.filter((r) => {
    if (r.unknown) return false
    if (want === 'ALL') return true
    return r.name === want || `${r.type}.${r.sub}` === want
  })
}

/** Build the stdf_query text block (markdown table, bounded columns). */
export function renderQuery(filePath, records, recordType, offset, limit, total) {
  if (records.length === 0) {
    return `STDF Query — ${filePath}\nNo records match type "${recordType}".`
  }
  // column set: first record's ordered fields, capped at 12 columns
  const first = records[0]
  let cols = (first.__order || Object.keys(first).filter((k) => !k.startsWith('_') && k !== 'index' && k !== 'type' && k !== 'sub' && k !== 'name'))
  const allCols = cols
  const truncated = allCols.length > 12
  cols = allCols.slice(0, 12)

  const header = ['#', ...cols].join(' | ')
  const sep = cols.map(() => '---').join(' | ')
  const rows = records.map((r, i) => {
    return [String(offset + i + 1), ...cols.map((c) => clip(plainValue(r[c]), 60))].join(' | ')
  })
  const lines = [
    `STDF Query — ${filePath}`,
    `Type: ${recordType} (showing ${offset + 1}–${offset + records.length} of ${total})`,
    '',
    '| ' + header + ' |',
    '| ' + sep + ' |',
    ...rows.map((r) => '| ' + r + ' |'),
  ]
  if (truncated) lines.push('', `(${allCols.length - 12} additional columns omitted; limit to 12 per row)`)
  return lines.join('\n')
}
