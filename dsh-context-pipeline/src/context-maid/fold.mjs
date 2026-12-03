// src/fold.mjs — M10（2026-10-26）：增量折叠的区间选择。
//
// 问题（对照 billion-context §3.6 / §4.2）：
//   官方 selectCompactableRange 的规则是「保留尾部 retainTokens，其余全压」，
//   而上一次 FOLD 生成的 checkpoint 摘要正好位于头部——它会被下一次压缩**再压一遍**。
//   保留率因此按 ρ^k 复合衰减（本机实测 retainRatio 0.16，四轮后早期内容不足 0.1%），
//   与 foldDepth 爬到 10 层、PIN 全丢占 53% 的现象一致。
//
// 这里改的不是摘要，是**压哪一段**：
//   只压「最后一个 checkpoint 之后新增的增量」，已折叠的摘要原样留着。
//   每份内容一生只被折一次，保留率停在 ρ₁ 不再复合衰减。
//
// 本模块是纯函数——只读 session.surface / session.eventAt / measurement，不做任何写入。
// 真正的压缩事务仍由官方 compactRegion 执行（锁、定价、replace、summarize 全不变）。

/** 官方 checkpoint 消息的 source.kind（compaction/src/checkpoint.ts COMPACT_CHECKPOINT_MARKER） */
export const CHECKPOINT_SOURCE_KIND = 'compact-checkpoint'

/**
 * 这个事件是不是 FOLD checkpoint（压缩后替换原区间的那条 user/message）。
 *
 * 注意落盘形状（2026-10-26 对真实会话核实）：user/message 事件的 data 是**扁平**的
 * { role, content, source, id }，source 直接在 data.source——不是 data.message.source。
 * 两种都认，避免宿主序列化形态变化时静默失效（后者是内存对象的形状）。
 *
 * @param {object} event - session.eventAt(seq) 的返回值
 * @returns {boolean}
 */
export function isCompactionCheckpointEvent(event) {
  const source = event?.data?.source ?? event?.data?.message?.source
  return source?.kind === CHECKPOINT_SOURCE_KIND
}

/**
 * 最后一个 checkpoint 在 surface 上的位置。没有则返回 -1。
 * @param {object} session
 * @returns {number}
 */
export function findLastCheckpointIndex(session) {
  const nodes = session?.surface?.nodes
  if (!Array.isArray(nodes) || nodes.length === 0) return -1
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    if (isCompactionCheckpointEvent(session.eventAt(nodes[index]))) return index
  }
  return -1
}

/** 一条 surface 事件贡献的 tool-pairing 计数：assistant/message 的 tool-call 为 +1，tool/result 为 -1 */
export function eventPairingDelta(event) {
  if (event?.type === 'assistant/message') {
    const blocks = event?.data?.message?.content
    if (!Array.isArray(blocks)) return 0
    let calls = 0
    for (const block of blocks) {
      if (block?.type === 'tool-call') calls += 1
    }
    return calls
  }
  if (event?.type === 'tool/result') return -1
  return 0
}

/**
 * [0..upToIdx] 的 tool-pairing 累计值。0 = 该位置之前 call 与 result 已配平。
 * @param {object} session
 * @param {number} upToIdx
 * @returns {number}
 */
export function pairingBalanceThrough(session, upToIdx) {
  const nodes = session?.surface?.nodes
  if (!Array.isArray(nodes)) return 0
  let balance = 0
  const last = Math.min(upToIdx, nodes.length - 1)
  for (let index = 0; index <= last; index += 1) {
    balance += eventPairingDelta(session.eventAt(nodes[index]))
  }
  return balance
}

/**
 * 尾部保留窗口的起点：从尾部往前累加到 retainTokens。
 * 与官方 selectCompactableRange 的保留算法一致（不切配对由调用方再收边）。
 * @param {Array<{tokens?: number}>} pricedNodes - measurement.nodes
 * @param {number} retainTokens
 * @returns {number} keepFromIdx（保留区第一个位置）
 */
export function selectTailWindow(pricedNodes, retainTokens) {
  const nodes = Array.isArray(pricedNodes) ? pricedNodes : []
  let accumulated = 0
  let keepFromIdx = nodes.length
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    accumulated += Number(nodes[index]?.tokens ?? 0)
    keepFromIdx = index
    if (accumulated >= retainTokens) break
  }
  return keepFromIdx
}

/**
 * 增量区间：[最后一个 checkpoint 之后, 尾部保留窗口之前]，并向后收边保证 tool-pairing 平衡。
 *
 * 返回 null 的三种情形都是**明确交给调用方回落官方路径**，不是错误：
 *   1. 还没有 checkpoint——第一次压缩本来就该从头压，交给官方；
 *   2. 增量区为空或不足一个完整交换；
 *   3. 收边到起点仍不平衡（正在执行的 tool 循环）——这一轮不压。
 *
 * @param {object} session
 * @param {{totalTokens?: number, nodes?: Array<{seq: number, tokens?: number}>}} measurement
 * @param {number} retainTokens - 尾部保留预算
 * @returns {{start: number, end: number, startIdx: number, endIdx: number, incrementTokens: number} | null}
 */
export function selectIncrementalRange(session, measurement, retainTokens) {
  const nodes = session?.surface?.nodes
  const priced = measurement?.nodes
  if (!Array.isArray(nodes) || !Array.isArray(priced)) return null
  if (nodes.length === 0 || nodes.length !== priced.length) return null
  // 计量的 surface 必须与当前 surface 一一对应（官方同样假设；不一致就不猜）
  for (let index = 0; index < nodes.length; index += 1) {
    if (nodes[index] !== priced[index]?.seq) return null
  }
  const checkpointIdx = findLastCheckpointIndex(session)
  if (checkpointIdx < 0) return null
  const startIdx = checkpointIdx + 1
  const keepFromIdx = selectTailWindow(priced, retainTokens)
  let endIdx = keepFromIdx - 1
  if (endIdx <= startIdx) return null
  // case A：起点之前必须配平（不把 checkpoint 里已闭合的一对切开）
  if (pairingBalanceThrough(session, startIdx - 1) !== 0) return null
  // case B：终点向后收边到配平（正在执行的 tool 循环不压）
  while (endIdx > startIdx && pairingBalanceThrough(session, endIdx) !== 0) {
    endIdx -= 1
  }
  if (endIdx <= startIdx) return null
  if (pairingBalanceThrough(session, endIdx) !== 0) return null
  let incrementTokens = 0
  for (let index = startIdx; index <= endIdx; index += 1) {
    incrementTokens += Number(priced[index]?.tokens ?? 0)
  }
  return { start: nodes[startIdx], end: nodes[endIdx], startIdx, endIdx, incrementTokens }
}
