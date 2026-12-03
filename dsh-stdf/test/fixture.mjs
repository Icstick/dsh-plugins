// Synthetic STDF V4 writer for tests — produces a small, valid lot.
// Layout: FAR, ATR, MIR, PTR x3, (PIR+PRR) x4, HBR x2, SBR x2, MRR, TSR x3

class ByteWriter {
  constructor() { this.chunks = [] }
  u1(v) { this.chunks.push(Uint8Array.of(v & 0xff)) }
  u2(v) { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v); this.chunks.push(b) }
  u4(v) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v); this.chunks.push(b) }
  i1(v) { this.chunks.push(Uint8Array.of(v & 0xff)) }
  i2(v) { const b = new Uint8Array(2); new DataView(b.buffer).setInt16(0, v); this.chunks.push(b) }
  i4(v) { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, v); this.chunks.push(b) }
  r4(v) { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, v); this.chunks.push(b) }
  c1(c) { this.chunks.push(Uint8Array.of((c || ' ').charCodeAt(0) & 0xff)) }
  cn(s) {
    const bytes = [...(s || '')].map((c) => c.charCodeAt(0) & 0xff).slice(0, 255)
    this.u1(bytes.length)
    this.chunks.push(Uint8Array.from(bytes))
  }
  dn(bits, nbytes) { this.u2(bits); this.chunks.push(new Uint8Array(nbytes)) }
  rec(typ, sub, body) {
    this.u2(4 + body.length); this.u1(typ); this.u1(sub)
    this.chunks.push(body)
  }
  far() { const b = new ByteWriter(); b.u1(2); b.u1(4); this.rec(0, 10, b.toBytes()) }
  atr(cmd) { const b = new ByteWriter(); b.u4(1750000000); b.cn(cmd); this.rec(0, 20, b.toBytes()) }
  mir(o) {
    const b = new ByteWriter()
    b.u4(o.setupT); b.u4(o.startT); b.u1(o.statNum)
    b.c1(' '); b.c1(' '); b.c1(' '); b.u2(0); b.c1(' ')
    b.cn(o.lotId); b.cn(o.partTyp); b.cn(o.nodeNam); b.cn(o.tstrTyp)
    for (let i = 0; i < 30; i++) b.cn('') // remaining C*n fields
    this.rec(1, 10, b.toBytes())
  }
  ptr(num, site, failBit, result, txt, units, o = {}) {
    const b = new ByteWriter()
    b.u4(num); b.u1(1); b.u1(site)
    b.u1(failBit ? 0x80 : 0x00)      // TEST_FLG bit 7 = device failed
    b.u1(failBit ? 0x14 : 0x10)      // PARM_FLG: 0x10 PF_FAIL when failed
    b.r4(result); b.cn(txt); b.cn('')
    const optFlag = o.lo !== undefined ? 0x01 : 0x00
    b.u1(optFlag)
    b.i1(0); b.i1(0); b.i1(0)
    b.r4(o.lo ?? 0); b.r4(o.hi ?? 0)
    b.cn(units)
    b.c1(' '); b.c1(' '); b.c1(' ')
    if (optFlag & 0x01) { b.r4(o.lo); b.r4(o.hi) }
    this.rec(15, 10, b.toBytes())
  }
  pir() { const b = new ByteWriter(); b.u1(1); b.u1(0); this.rec(5, 10, b.toBytes()) }
  prr(o) {
    const b = new ByteWriter()
    b.u1(1); b.u1(0)
    b.u1(o.pass ? 0x01 : 0x00)
    b.u2(3); b.u2(o.hardBin); b.u2(o.softBin)
    b.i2(0); b.i2(0); b.u4(o.testT)
    b.cn(o.partId); b.cn(''); b.cn('')
    this.rec(5, 20, b.toBytes())
  }
  hbr(bin, cnt, pf) { const b = new ByteWriter(); b.u1(1); b.u1(0); b.u1(bin); b.u4(cnt); b.c1(pf ? 'P' : 'F'); b.cn(''); this.rec(1, 40, b.toBytes()) }
  sbr(bin, cnt, pf) { const b = new ByteWriter(); b.u1(1); b.u1(0); b.u1(bin); b.u4(cnt); b.c1(pf ? 'P' : 'F'); b.cn(''); this.rec(1, 50, b.toBytes()) }
  mrr(o) { const b = new ByteWriter(); b.u4(o.finishT); b.c1(o.dispCod); b.cn(''); b.cn(''); this.rec(1, 20, b.toBytes()) }
  tsr(num, exec, fail, name) {
    const b = new ByteWriter()
    b.u1(1); b.u1(0); b.c1('P'); b.u4(num)
    b.u4(exec); b.u4(fail); b.u4(0)
    b.cn(name); b.cn(''); b.cn('')
    b.u1(0x01); b.r4(0.5); b.r4(0.1); b.r4(0.9); b.r4(0.2); b.r4(0.4)
    this.rec(10, 30, b.toBytes())
  }
  toBytes() {
    const total = this.chunks.reduce((n, c) => n + c.length, 0)
    const out = new Uint8Array(total)
    let off = 0
    for (const c of this.chunks) { out.set(c, off); off += c.length }
    return out
  }
}

export function buildFixture() {
  const startT = 1750000000
  const w = new ByteWriter()
  w.far()
  w.atr('stdf-fixture-generator')
  w.mir({ setupT: startT - 60, startT, statNum: 1, lotId: 'ABC123', partTyp: 'XYZ-9000', tstrTyp: 'DSH-FIX', nodeNam: 'SITE1' })
  w.ptr(100, 0, false, 1.234, 'continuity', 'A')
  w.ptr(200, 0, false, 3.299, 'VDD', 'V', { lo: 3.0, hi: 3.6 })
  w.ptr(300, 0, true, 4.5, 'leakage', 'uA', { lo: 0, hi: 1.0 })
  for (let i = 0; i < 4; i++) {
    w.pir()
    w.prr({ pass: i !== 2, hardBin: i === 2 ? 3 : 1, softBin: i === 2 ? 30 : 10, testT: startT + i, partId: 'DEV' + i })
  }
  w.hbr(1, 3, 1)
  w.hbr(3, 1, 0)
  w.sbr(10, 3, 1)
  w.sbr(30, 1, 0)
  w.mrr({ finishT: startT + 120, dispCod: 'P' })
  w.tsr(100, 4, 0, 'continuity')
  w.tsr(200, 4, 0, 'VDD')
  w.tsr(300, 4, 1, 'leakage')
  return w.toBytes()
}
