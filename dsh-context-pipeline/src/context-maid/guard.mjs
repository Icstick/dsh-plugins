// src/guard.mjs —— B20 M5 第一刀：折叠收益护栏（纯函数，可单测）
//
// 动机（真实数据）：本机实测单会话折到 17 轮、另一个会话 6.7 分钟折 8 次。
// 递归本身不是缺陷（各家都在「压缩 + 自动继续」上打转），**折完不变小**才是：
// 那说明区间选错、或者摘要把该丢的又写回去了，而系统会一直重试，把 LLM 调用烧光。
// 对标：Letta 的 Irreducible、Claude Code 的 thrashing 检测。
//
// 这里的判据刻意保守：
//   · 只统计「压完之后总量少了多少」，不评价摘要质量（那是 M4 对账的事）；
//   · 单次收益低只记 WARN，**连续** N 次才升级成 error——一次可能是区间恰好很小；
//   · 不抛错打断 turn：折叠已经成功提交，抛出去只会把会话打崩，反而更难查。
//     （计划书原文写「必须抛错」，落地上改成「必须留痕 + 连续时用 error 级」，
//      理由：抛在 compactIfNeeded 里等于用一个新故障掩盖旧故障。）

/**
 * 折叠收益 = (折叠前 - 折叠后) / 折叠前。测不到（缺数/非正数）返回 null——不猜。
 * @param {number} before
 * @param {number} after
 * @returns {number|null}
 */
export function foldGain(before, after) {
  const b = Number(before)
  const a = Number(after)
  if (!Number.isFinite(b) || !Number.isFinite(a) || b <= 0) return null
  return (b - a) / b
}

/**
 * 给一次折叠定性。
 * @param {{before: number, after: number, minRatio?: number, consecutive?: number, thrashingRuns?: number}} p
 * @returns {{gain: number|null, low: boolean, escalate: boolean, consecutive: number}}
 */
export function classifyFoldGain({ before, after, minRatio = 0.05, consecutive = 0, thrashingRuns = 2 }) {
  const gain = foldGain(before, after)
  if (gain === null) return { gain: null, low: false, escalate: false, consecutive: 0 }
  const ratio = Number.isFinite(Number(minRatio)) ? Number(minRatio) : 0.05
  const limit = Number.isInteger(thrashingRuns) && thrashingRuns > 0 ? thrashingRuns : 2
  const low = gain < ratio
  const next = low ? consecutive + 1 : 0
  return { gain, low, escalate: next >= limit, consecutive: next }
}

export default { foldGain, classifyFoldGain }
