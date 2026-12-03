#!/usr/bin/env node
// scripts/measure-surface-scan.mjs —— M7 前置：量一次「全表面窗口扫描」的成本
//
// 为什么先量：M7 要把 keepRecent 从「按批次」改成「按全表面窗口」——后者每个 step 都要
// 扫一遍 surface 的全部节点（数百量级）。如果这段开销是毫秒级，它会被塞进每个 step 的
// 关键路径；如果是微秒级，就不用为它设计增量缓存。先拿数再改。
//
// 做法：用合成 surface（Set<seq> + Map<seq, {chars}>）模拟真实结构，量 N=200/500/1000/2000
// 各 2000 轮的平均耗时。合成数据与真实节点的差别只在内容，遍历与判定的形态一致。

const SIZES = [200, 500, 1000, 2000]
const ROUNDS = 2000

function makeSurface(n) {
  const nodes = new Set()
  const meta = new Map()
  for (let i = 1; i <= n; i++) {
    nodes.add(i)
    // chars 要跨过 4000 的门槛，否则没有候选、stub 恒 0（首版就是这样，sanity=false 抓到的）
    meta.set(i, { chars: i % 3 === 0 ? 4200 + (i % 50) * 120 : 300, kind: i % 3 === 0 ? 'tool' : 'text' })
  }
  return { nodes, meta }
}

/** 方案二的最小形态：扫全表面，取最后 keepRecent 条 tool/result，其余超预算的整条 stub */
function scanWindow(surface, keepRecent) {
  const tail = []
  let candidates = 0
  for (const seq of surface.nodes) {
    const m = surface.meta.get(seq)
    if (!m) continue
    if (m.kind !== 'tool') continue
    if (m.chars <= 4000) continue
    candidates += 1
    tail.push(seq)
  }
  tail.sort((a, b) => b - a)
  const keep = new Set(tail.slice(0, keepRecent))
  let stub = 0
  for (const seq of tail) if (!keep.has(seq)) stub += 1
  return { candidates, stub }
}

const out = []
for (const n of SIZES) {
  const surface = makeSurface(n)
  // 预热
  for (let i = 0; i < 50; i++) scanWindow(surface, 3)
  const t0 = process.hrtime.bigint()
  let acc = 0
  for (let i = 0; i < ROUNDS; i++) acc += scanWindow(surface, 3).stub
  const t1 = process.hrtime.bigint()
  const avgUs = Number(t1 - t0) / 1000 / ROUNDS
  out.push({ nodes: n, avgMs: Number((avgUs / 1000).toFixed(4)), avgUs: Number(avgUs.toFixed(2)), rounds: ROUNDS, sanity: acc > 0 })
}
console.log(JSON.stringify({ at: new Date().toISOString(), node: process.version, results: out }, null, 1))
