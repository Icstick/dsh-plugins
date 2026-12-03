// STDF V4 (Standard Test Data Format) binary parser core.
// Implements the public STDF V4-2007 record layout: big-endian types,
// length-prefixed strings, and the common record families (FAR..DTR).
// Unknown records are skipped and reported, never guessed.

// String values decode to { text: '<ascii>', bytes: <len> } for display.

/** Big-endian cursor reader over a Uint8Array. */
export class Reader {
  constructor(buf) {
    this.buf = buf
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
    this.off = 0
  }
  get remaining() { return this.buf.length - this.off }
  need(n, what) {
    if (this.off + n > this.buf.length) {
      throw new Error(`STDF parse error at offset ${this.off}: ${what} needs ${n} bytes, only ${this.remaining} left`)
    }
  }
  u1() { this.need(1, 'U1'); return this.view.getUint8(this.off++) }
  u2() { this.need(2, 'U2'); const v = this.view.getUint16(this.off); this.off += 2; return v }
  u4() { this.need(4, 'U4'); const v = this.view.getUint32(this.off); this.off += 4; return v }
  i1() { this.need(1, 'I1'); return this.view.getInt8(this.off++) }
  i2() { this.need(2, 'I2'); const v = this.view.getInt16(this.off); this.off += 2; return v }
  i4() { this.need(4, 'I4'); const v = this.view.getInt32(this.off); this.off += 4; return v }
  r4() { this.need(4, 'R4'); const v = this.view.getFloat32(this.off); this.off += 4; return v }
  r8() { this.need(8, 'R8'); const v = this.view.getFloat64(this.off); this.off += 8; return v }
  /** C*n: U1 length + bytes; length excludes any terminator. */
  cstr() {
    const len = this.u1()
    this.need(len, 'C*n')
    const bytes = this.buf.subarray(this.off, this.off + len)
    this.off += len
    return { text: decodeAscii(bytes), bytes: bytes.length }
  }
  /** B*n: U1 length + raw bytes. */
  bstr() {
    const len = this.u1()
    this.need(len, 'B*n')
    this.off += len
    return { length: len }
  }
  /** D*n: U2 bit length + packed bytes. */
  dstr() {
    const bits = this.u2()
    const nbytes = (bits + 7) >> 3
    this.need(nbytes, 'D*n')
    this.off += nbytes
    return { bits, bytes: nbytes }
  }
  /** V*n: U2 bit length + packed bytes (V4 form). */
  vstr() { return this.dstr() }
  /** N1: half a byte (low nibble first). */
  n1() {
    this.need(1, 'N1')
    const b = this.buf[this.off++]
    return [b & 0x0f, b >> 4]
  }
  skip(n) { this.need(n, 'skip'); this.off += n }
}

function decodeAscii(bytes) {
  let s = ''
  for (const b of bytes) s += b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : ' '
  return s.trim()
}

// ── Record schemas ──────────────────────────────────────────────────────────
// type:  'U1'|'U2'|'U4'|'I1'|'I2'|'I4'|'R4'|'R8'|'C1'|'Cn'|'Bn'|'Dn'|'N1'
// array: { countFrom: fieldName, items: [field...] }  — count field must precede.
// cond:   (rec) => boolean — trailing fields present only when true.

const F = (name, type) => ({ name, type })

export const RECORDS = {
  // 0x — file
  '0.10': { name: 'FAR', fields: [F('CPU_TYPE', 'U1'), F('STDF_VER', 'U1')] },
  '0.20': { name: 'ATR', fields: [F('MOD_TIME', 'U4'), F('CMD_LINE', 'Cn')] },
  // 1x — lot / wafer config
  '1.10': { name: 'MIR', fields: [
    F('SETUP_T', 'U4'), F('START_T', 'U4'), F('STAT_NUM', 'U1'), F('MODE_COD', 'C1'),
    F('RTST_COD', 'C1'), F('PROT_COD', 'C1'), F('BURN_TIM', 'U2'), F('CMOD_COD', 'C1'),
    F('LOT_ID', 'Cn'), F('PART_TYP', 'Cn'), F('NODE_NAM', 'Cn'), F('TSTR_TYP', 'Cn'),
    F('JOB_NAM', 'Cn'), F('JOB_REV', 'Cn'), F('SBLOT_ID', 'Cn'), F('OPER_NAM', 'Cn'),
    F('EXEC_TYP', 'Cn'), F('EXEC_VER', 'Cn'), F('TEST_COD', 'Cn'), F('TST_TEMP', 'Cn'),
    F('USER_TXT', 'Cn'), F('AUX_FILE', 'Cn'), F('PKG_TYP', 'Cn'), F('FAMILY_ID', 'Cn'),
    F('DATE_COD', 'Cn'), F('FACIL_ID', 'Cn'), F('FLOOR_ID', 'Cn'), F('PROC_ID', 'Cn'),
    F('OPER_FRQ', 'Cn'), F('SPEC_NAM', 'Cn'), F('SPEC_VER', 'Cn'), F('FLOW_ID', 'Cn'),
    F('SETUP_ID', 'Cn'), F('DSGN_REV', 'Cn'), F('ENG_ID', 'Cn'), F('ROM_COD', 'Cn'),
    F('SERL_NUM', 'Cn'), F('SUPR_NAM', 'Cn'),
  ] },
  '1.20': { name: 'MRR', fields: [F('FINISH_T', 'U4'), F('DISP_COD', 'C1'), F('USR_DESC', 'Cn'), F('EXC_DESC', 'Cn')] },
  '1.30': { name: 'PCR', fields: [F('HEAD_NUM', 'U1'), F('SITE_NUM', 'U1')] },
  '1.40': { name: 'HBR', fields: [F('HEAD_NUM', 'U1'), F('SITE_NUM', 'U1'), F('HBIN_NUM', 'U1'), F('HBIN_CNT', 'U4'), F('HBIN_PF', 'C1'), F('HBIN_NAM', 'Cn')] },
  '1.50': { name: 'SBR', fields: [F('HEAD_NUM', 'U1'), F('SITE_NUM', 'U1'), F('SBIN_NUM', 'U1'), F('SBIN_CNT', 'U4'), F('SBIN_PF', 'C1'), F('SBIN_NAM', 'Cn')] },
  '1.60': { name: 'PMR', fields: [F('PMR_INDX', 'U2'), F('CHAN_TYP', 'U2'), F('CHAN_NAM', 'Cn'), F('PHY_NAM', 'Cn'), F('LOG_NAM', 'Cn'), F('HEAD_NUM', 'U1'), F('SITE_NUM', 'U1')] },
  '1.62': { name: 'PGR', fields: [
    F('GRP_INDX', 'U2'), F('GRP_NAM', 'Cn'), F('INDX_CNT', 'U2'),
    { array: { countFrom: 'INDX_CNT', items: [F('PMR_INDX', 'U2')] } },
  ] },
  '1.63': { name: 'PLR', fields: [
    F('GRP_CNT', 'U2'),
    { array: { countFrom: 'GRP_CNT', items: [
      F('GRP_INDX', 'U2'), F('GRP_MODE', 'U2'), F('GRP_RADX', 'U1'),
      F('PGM_CHAR', 'Cn'), F('RTN_CHAR', 'Cn'), F('PGM_CHAL', 'Cn'), F('RTN_CHAL', 'Cn'),
    ] } },
  ] },
  '1.70': { name: 'RDR', fields: [F('NUM_BINS', 'U2'), { array: { countFrom: 'NUM_BINS', items: [F('RTST_BIN', 'U2')] } }] },
  '1.80': { name: 'SDR', fields: [
    F('HEAD_NUM', 'U1'), F('SITE_GRP', 'U1'), F('SITE_CNT', 'U1'),
    { array: { countFrom: 'SITE_CNT', items: [F('SITE_NUM', 'U1')] } },
    F('HAND_TYP', 'Cn'), F('HAND_ID', 'Cn'), F('CARD_TYP', 'Cn'), F('CARD_ID', 'Cn'),
    F('LOAD_TYP', 'Cn'), F('LOAD_ID', 'Cn'), F('DIB_TYP', 'Cn'), F('DIB_ID', 'Cn'),
    F('CABL_TYP', 'Cn'), F('CABL_ID', 'Cn'), F('CONT_TYP', 'Cn'), F('CONT_ID', 'Cn'),
    F('LASR_TYP', 'Cn'), F('LASR_ID', 'Cn'), F('EXTR_TYP', 'Cn'), F('EXTR_ID', 'Cn'),
  ] },
  // 2x — wafer
  '2.10': { name: 'WIR', fields: [F('HEAD_NUM', 'U1'), F('SITE_GRP', 'U1'), F('START_T', 'U4'), F('WAFER_ID', 'Cn')] },
  '2.20': { name: 'WRR', fields: [
    F('HEAD_NUM', 'U1'), F('SITE_GRP', 'U1'), F('FINISH_T', 'U4'), F('PART_CNT', 'U4'),
    F('RTST_CNT', 'U4'), F('ABRT_CNT', 'U4'), F('GOOD_CNT', 'U4'), F('FUNC_CNT', 'U4'),
    F('WAFER_ID', 'Cn'), F('FABWF_ID', 'Cn'), F('FRAME_ID', 'Cn'), F('MASK_ID', 'Cn'),
    F('USR_DESC', 'Cn'), F('EXC_DESC', 'Cn'),
  ] },
  '2.30': { name: 'WCR', fields: [
    F('WAFR_SIZ', 'R4'), F('DIE_HT', 'R4'), F('DIE_WID', 'R4'), F('WF_UNITS', 'U1'),
    F('WF_FLAT', 'C1'), F('CENTER_X', 'I2'), F('CENTER_Y', 'I2'), F('POS_X', 'C1'), F('POS_Y', 'C1'),
  ] },
  // 5x — part
  '5.10': { name: 'PIR', fields: [F('HEAD_NUM', 'U1'), F('SITE_NUM', 'U1')] },
  '5.20': { name: 'PRR', fields: [
    F('HEAD_NUM', 'U1'), F('SITE_NUM', 'U1'), F('PART_FLG', 'U1'), F('NUM_TEST', 'U2'),
    F('HARD_BIN', 'U2'), F('SOFT_BIN', 'U2'), F('X_COORD', 'I2'), F('Y_COORD', 'I2'),
    F('TEST_T', 'U4'), F('PART_ID', 'Cn'), F('PART_TXT', 'Cn'), F('PART_FIX', 'Cn'),
  ] },
  // 10x — test summary
  '10.30': { name: 'TSR', fields: [
    F('HEAD_NUM', 'U1'), F('SITE_NUM', 'U1'), F('TEST_TYP', 'C1'), F('TEST_NUM', 'U4'),
    F('EXEC_CNT', 'U4'), F('FAIL_CNT', 'U4'), F('ALRM_CNT', 'U4'), F('TEST_NAM', 'Cn'),
    F('SEQ_NAM', 'Cn'), F('TEST_LBL', 'Cn'), F('OPT_FLAG', 'U1'), F('TEST_TIM', 'R4'),
    { cond: (r) => (r.OPT_FLAG & 0x01) !== 0, fields: [F('TEST_MIN', 'R4'), F('TEST_MAX', 'R4'), F('TST_SUMS', 'R4'), F('TST_SUMQ', 'R4')] },
  ] },
  // 15x — parametric / functional results
  '15.10': { name: 'PTR', fields: [
    F('TEST_NUM', 'U4'), F('HEAD_NUM', 'U1'), F('SITE_NUM', 'U1'), F('TEST_FLG', 'U1'),
    F('PARM_FLG', 'U1'), F('RESULT', 'R4'), F('TEST_TXT', 'Cn'), F('ALARM_ID', 'Cn'),
    F('OPT_FLAG', 'U1'), F('RES_SCAL', 'I1'), F('LLM_SCAL', 'I1'), F('HLM_SCAL', 'I1'),
    F('LO_LIMIT', 'R4'), F('HI_LIMIT', 'R4'), F('UNITS', 'Cn'), F('C_RESFM', 'C1'),
    F('C_LLMFM', 'C1'), F('C_HLMFM', 'C1'),
    { cond: (r) => (r.OPT_FLAG & 0x01) !== 0, fields: [F('LO_SPEC', 'R4'), F('HI_SPEC', 'R4')] },
  ] },
  '15.15': { name: 'MPR', fields: [
    F('TEST_NUM', 'U4'), F('HEAD_NUM', 'U1'), F('SITE_NUM', 'U1'), F('TEST_FLG', 'U1'),
    F('PARM_FLG', 'U1'), F('RTN_CNT', 'U2'), F('RSLT_CNT', 'U2'),
    { array: { countFrom: 'RTN_CNT', items: [F('RTN_STAT', 'U2'), F('RTN_RSLT', 'R4')] } },
    F('TEST_TXT', 'Cn'), F('ALARM_ID', 'Cn'), F('OPT_FLAG', 'U1'), F('RES_SCAL', 'I1'),
    F('LLM_SCAL', 'I1'), F('HLM_SCAL', 'I1'), F('LO_LIMIT', 'R4'), F('HI_LIMIT', 'R4'),
    F('START_IN', 'R4'), F('INCR_IN', 'R4'),
    { array: { countFrom: 'RSLT_CNT', items: [F('RTN_INDX', 'U2')] } },
    F('UNITS', 'Cn'), F('UNITS_IN', 'Cn'), F('C_RESFM', 'C1'), F('C_LLMFM', 'C1'), F('C_HLMFM', 'C1'),
    { cond: (r) => (r.OPT_FLAG & 0x01) !== 0, fields: [F('LO_SPEC', 'R4'), F('HI_SPEC', 'R4')] },
  ] },
  '15.20': { name: 'FTR', fields: [
    F('TEST_NUM', 'U4'), F('HEAD_NUM', 'U1'), F('SITE_NUM', 'U1'), F('TEST_FLG', 'U1'),
    F('OPT_FLAG', 'U1'), F('CYCL_CNT', 'U4'), F('REL_VADR', 'U4'), F('REPT_CNT', 'U4'),
    F('NUM_FAIL', 'U4'), F('XFAIL_AD', 'I4'), F('YFAIL_AD', 'I4'), F('VECT_OFF', 'I2'),
    F('RTN_ICNT', 'U2'), F('PGM_ICNT', 'U2'),
    { array: { countFrom: 'RTN_ICNT', items: [F('RTN_INDX', 'U2'), F('RTN_STAT', 'U2')] } },
    { array: { countFrom: 'PGM_ICNT', items: [F('PGM_INDX', 'U2'), F('PGM_STAT', 'U2')] } },
    F('FAIL_PIN', 'Dn'), F('VECT_NAM', 'Cn'), F('TIME_SET', 'Cn'), F('OP_CODE', 'Cn'),
    F('TEST_TXT', 'Cn'), F('ALARM_ID', 'Cn'), F('PROG_TXT', 'Cn'), F('RSRC_TXT', 'Cn'),
    // V4-2007 extension: cycle challenges present when OPT_FLAG bit 2 (0x04) is set.
    { cond: (r) => (r.OPT_FLAG & 0x04) !== 0, fields: [
      F('PGM_CHAL', 'U2'), F('REL_CHAL', 'U2'), F('INC_CHAL', 'U2'), F('CYC_OFS', 'R4'), F('FAIL_OFS', 'R4'),
    ] },
  ] },
  // 20x — program segments
  '20.10': { name: 'BPS', fields: [F('SEQ_NAME', 'Cn')] },
  '20.20': { name: 'EPS', fields: [] },
  // 50x — generic
  '50.10': { name: 'GDR', fields: [F('FLD_CNT', 'U2'), { array: { countFrom: 'FLD_CNT', items: [F('GEN_DATA', 'Vn')] } }] },
  '50.30': { name: 'DTR', fields: [F('TEXT_DAT', 'Cn')] },
}

/** Field type reader dispatch. */
function readField(r, type) {
  switch (type) {
    case 'U1': return r.u1()
    case 'U2': return r.u2()
    case 'U4': return r.u4()
    case 'I1': return r.i1()
    case 'I2': return r.i2()
    case 'I4': return r.i4()
    case 'R4': return r.r4()
    case 'R8': return r.r8()
    case 'C1': { const b = r.u1(); return b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '' }
    case 'Cn': return r.cstr()
    case 'Bn': return r.bstr()
    case 'Dn': return r.dstr()
    case 'Vn': return r.vstr()
    case 'N1': { const [lo, hi] = r.n1(); return [lo, hi] }
    default: throw new Error(`unknown field type ${type}`)
  }
}

/**
 * Parse one record body into { fields: {...}, arrays: {...} }.
 * Returns null when the record cannot be parsed; caller decides to skip.
 */
export function parseRecordBody(reader, schema) {
  const rec = {}
  const arrays = {}
  const order = []
  for (const f of schema.fields) {
    if (f.array) {
      const count = rec[f.array.countFrom]
      if (count === undefined) throw new Error(`array ${f.array.items[0].name}[]: count field ${f.array.countFrom} missing`)
      const items = []
      for (let i = 0; i < count; i++) {
        const item = {}
        for (const sf of f.array.items) item[sf.name] = readField(reader, sf.type)
        items.push(item)
      }
      arrays[f.array.items.map(s => s.name).join('_') + '[]'] = items
      continue
    }
    if (f.cond) {
      if (!f.cond(rec)) continue
      for (const sf of f.fields) {
        rec[sf.name] = readField(reader, sf.type)
        order.push(sf.name)
      }
      continue
    }
    rec[f.name] = readField(reader, f.type)
    order.push(f.name)
  }
  rec.__order = order
  return { fields: rec, arrays }
}

/**
 * Parse a whole STDF buffer.
 * @returns {{records: object[], stats: object, errors: string[], version?: {cpuType, stdfVer}}}
 */
export function parseStdf(buf) {
  const r = new Reader(buf)
  const records = []
  const errors = []
  const counts = new Map()      // 'TYP.SUB' -> n
  const unknown = []
  let far = null

  let recordIndex = 0
  while (r.remaining > 0) {
    if (r.remaining < 4) {
      errors.push(`trailing ${r.remaining} bytes after last record (offset ${r.off})`)
      break
    }
    const recLen = r.u2()
    const recTyp = r.u1()
    const recSub = r.u1()
    if (recLen < 4) {
      errors.push(`record #${recordIndex} at offset ${r.off - 4}: invalid REC_LEN=${recLen} (compressed/1KB forms are not supported)`)
      break
    }
    const bodyLen = recLen - 4
    if (r.remaining < bodyLen) {
      errors.push(`record #${recordIndex} (${recTyp}.${recSub}) truncated: header says ${bodyLen} body bytes, ${r.remaining} available`)
      break
    }
    const bodyStart = r.off
    const key = `${recTyp}.${recSub}`
    const schema = RECORDS[key]
    counts.set(key, (counts.get(key) || 0) + 1)

    if (!schema) {
      unknown.push(key)
      r.skip(bodyLen)
      records.push({ index: recordIndex, type: recTyp, sub: recSub, name: 'UNKNOWN', unknown: true, bodyBytes: bodyLen })
      recordIndex++
      continue
    }

    try {
      const parsed = parseRecordBody(r, schema)
      const bodyConsumed = r.off - bodyStart
      if (bodyConsumed > bodyLen) {
        throw new Error(`schema consumed ${bodyConsumed} bytes but record body is ${bodyLen}`)
      }
      if (bodyConsumed < bodyLen) r.skip(bodyLen - bodyConsumed)
      const rec = { index: recordIndex, type: recTyp, sub: recSub, name: schema.name, ...parsed.fields, _arrays: parsed.arrays }
      if (key === '0.10') far = { cpuType: rec.CPU_TYPE, stdfVer: rec.STDF_VER }
      records.push(rec)
    } catch (e) {
      errors.push(`record #${recordIndex} (${key} ${schema.name}): ${e.message}`)
      r.off = bodyStart + bodyLen // resync to record boundary
      records.push({ index: recordIndex, type: recTyp, sub: recSub, name: schema.name, parseError: e.message })
    }
    recordIndex++
  }

  return {
    records,
    far,
    stats: {
      recordCount: records.length,
      countByType: Object.fromEntries([...counts.entries()].sort()),
      unknownTypes: [...new Set(unknown)],
      parseErrors: errors.length,
    },
    errors: errors.slice(0, 20),
  }
}

/** PRR PART_FLG bit 0: device passed all tests (standard STDF semantics). */
export function partPassed(prr) { return (prr.PART_FLG & 0x01) !== 0 }

/** U4 timestamp: seconds since 1970-01-01 UTC (STDF convention). */
export function tsToIso(u4) {
  if (u4 === 0 || u4 === undefined) return ''
  const d = new Date(u4 * 1000)
  return d.toISOString().replace('T', ' ').slice(0, 19) + 'Z'
}
