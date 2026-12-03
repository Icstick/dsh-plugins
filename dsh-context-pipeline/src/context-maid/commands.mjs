// src/commands.mjs — /context-maid 命令族：status / config / help
//
// M1：status（引擎提供者 + 阈值 + 近 7 天策展统计）与 config（当前生效配置）。
// 执行类命令暂不提供（sweep/slim 随官方折叠压力路径自动执行；0.3.0 M5/M6 落地后按需评估手动触发）。
//
// 2026-09-21（MAID-B12/B14）：status 从「最近一次结果」改为**历史分布 + 本会话折叠深度**——
// 只报最近一次会形成幸存者偏差（实测：只查最近 12 行全是 4/4，误判为「保护 100% 有效」）。

import { summarizePinHistory } from './anchor.mjs'
import { summarizeFoldVerify } from './fold-verify.mjs'
import { summarizeLintHistory } from './checkpoint-lint.mjs'
import { summarizeProbeHistory } from './probe.mjs'
import { summarizeReconcileHistory } from './semantic-reconcile.mjs'
import { summarizeDerefHistory, pointerFromRange } from './deref.mjs'

const USAGE = [
  'Usage: /context-maid <verb>',
  '  status         查看引擎提供者、阈值映射、近 7 天策展统计、PIN 校验历史分布、本会话折叠深度与最近记录',
  '  config         查看当前生效配置',
  '  slim-now       手动执行一次前置清理（eventSlim 增量瘦身 + sweep 清扫；0.3.0 验证/诊断口）',
  '  help           本帮助',
].join('\n')

/**
 * 注册 /context-maid 命令（commands 可选服务，缺失等待其就绪——对齐 work-continuity 模式）。
 * @param {object} ctx
 * @param {object} deps - { config, audit, getCompaction }
 */
export function registerMaidCommands(ctx, deps) {
  const { config, audit, getCompaction, getContract } = deps
  const withService = (name, fn) => {
    const existing = ctx.get(name)
    if (existing !== undefined && existing !== null) { fn(existing); return }
    const off = ctx.on('internal/service', (svcName) => {
      if (svcName !== name) return
      const svc = ctx.get(name)
      if (svc !== undefined && svc !== null) { off(); fn(svc) }
    })
  }

  withService('commands', (commands) => {
    if (!commands || typeof commands.register !== 'function') return
    commands.register({
      name: 'context-maid',
      description: '上下文策展状态与配置查看',
      input: { hint: '/context-maid status | config | help' },
      handler: async (invocation) => {
        try {
          const raw = String(invocation?.rawInput ?? '').trim()
          const [verb] = raw.split(/\s+/)
          if (verb === 'status') return { kind: 'success', text: renderStatus(ctx, config, audit, getCompaction, invocation, getContract) }
          if (verb === 'config') return { kind: 'success', text: renderConfig(config) }
          if (verb === 'slim-now') return runSlimNow(ctx, invocation, getCompaction)
          return { kind: 'success', text: USAGE }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return { kind: 'error', text: 'context-maid error: ' + message }
        }
      },
    })
    ctx.logger?.info?.('[context-maid] /context-maid command registered')
  })
}

/** 手动前置清理（0.3.0 诊断/验证口）：eventSlim + sweep 全跑一次并回报统计。 */
async function runSlimNow(ctx, invocation, getCompaction) {
  try {
    const comp = getCompaction()
    if (!comp || typeof comp.runPreCleanup !== 'function') {
      return { kind: 'error', text: 'context-maid: 引擎未接管（runPreCleanup 不可用）——engine 旁路或 maid 0.3.0 未加载' }
    }
    const agent = invocation?.agent
    if (!agent?.session) {
      return { kind: 'error', text: 'context-maid: 无法解析当前会话（invocation.agent.session 缺失）' }
    }
    const out = await comp.runPreCleanup(agent)
    const es = out?.eventSlim
    const sw = out?.sweep
    const lines = ['[context-maid] slim-now 完成']
    lines.push('eventSlim: ' + (es?.error ? 'ERROR: ' + es.error : es ? es.pruned + ' pruned / ' + es.processed + ' checked（charsRemoved ' + es.charsRemoved + '）' : '跳过（未启用或无 pruner）'))
    lines.push('sweep: ' + (sw?.error ? 'ERROR: ' + sw.error : sw ? sw.swept + ' swept / ' + sw.candidates + ' candidates（charsRemoved ' + sw.charsRemoved + '）' : '跳过（未启用或节流中）'))
    return { kind: 'success', text: lines.join('\n') }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { kind: 'error', text: 'context-maid slim-now error: ' + message }
  }
}

function renderConfig(config) {
  const lines = ['[context-maid] config']
  const flat = {}
  for (const [k, v] of Object.entries(config)) flat[k] = v
  for (const [k, v] of Object.entries(flat).sort()) lines.push('  ' + k + ' = ' + v)
  return lines.join('\n')
}

function renderStatus(ctx, config, audit, getCompaction, invocation, getContract) {
  const lines = ['[context-maid] status']
  // B19 R3（2026-11-13）：契约指纹是装配期结论——降级必须在这里一眼看到，
  // 而不是等人去翻启动日志。
  try {
    const c = typeof getContract === 'function' ? getContract() : null
    if (c && !c.ok) {
      const bad = (c.layers || []).filter((l) => !l.ok)
      lines.push('契约: 降级（' + bad.map((l) => l.layer + ' 缺 ' + (l.missing.join('/') || '—')).join('；') + '）')
    } else if (c && c.ok) {
      lines.push('契约: ok（' + (c.layers || []).length + ' 层）')
    }
  } catch { /* 契约读取失败不阻断 status */ }
  let engineNote = ''
  try {
    const comp = getCompaction()
    if (comp) {
      const name = comp?.constructor?.name ?? ''
      engineNote = name === 'MaidCompactionEngine'
        ? 'ctx.compaction = MaidCompactionEngine（maid 提供，阈值映射生效）'
        : 'ctx.compaction = ' + name + '（maid 未接管；如需 maid 阈值需 disable 官方 compaction-basic）'
    } else {
      engineNote = 'ctx.compaction 未提供（宿主未挂载任何引擎）'
    }
  } catch (e) { engineNote = 'ctx.compaction 读取失败: ' + (e?.message ?? e) }
  lines.push('engine: ' + engineNote)
  lines.push('userRatio: ' + config['trigger.userRatio'] + '（→ 官方 thresholdRatio）')
  lines.push('enabled: ' + config.enabled)
  // 0.3.0 诊断：引擎清理 tick + pruner 提供者
  try {
    const comp = getCompaction()
    if (comp && typeof comp.cleanupStats === 'function') {
      const st = comp.cleanupStats()
      lines.push('cleanupTicks: ' + st.ticks + (st.lastAt ? '（last ' + new Date(st.lastAt).toISOString().slice(11, 19) + ' UTC）' : '') + ' eventSlim=' + config['trigger.eventSlim'] + ' sweep=' + (config['sweep.enabled'] === true))
      if (st.lastResult && (st.lastResult.eventSlim || st.lastResult.sweep)) {
        const es = st.lastResult.eventSlim
        const sw = st.lastResult.sweep
        lines.push('lastCleanup: slim=' + (es ? es.pruned + ' pruned/' + es.processed + ' checked' : 'skip') + ' sweep=' + (sw ? sw.swept + ' swept/' + sw.candidates + ' cand' : 'skip'))
      }
    }
    let prunerNote = '未探测'
    try {
      const p = ctx.get('toolResultPruner')
      prunerNote = p ? (p.constructor?.name || '实例') : '无（toolResultPruner 未注册）'
    } catch { prunerNote = '解析失败' }
    lines.push('pruner: ' + prunerNote)
  } catch { /* 诊断失败不阻断 */ }

  let stats = []
  try { stats = typeof audit?.stats === 'function' ? audit.stats(7) : [] } catch {}
  if (stats.length) {
    lines.push('近 7 天策展:')
    for (const s of stats) {
      lines.push('  ' + s.op + ': ' + s.n + ' 次' + (s.saved ? '（约省 ' + s.saved + ' tokens）' : ''))
    }
  } else {
    lines.push('近 7 天策展: （无记录）')
  }
  // C6（2026-09-09）+ MAID-B12（2026-09-21）：PIN 校验改报**近 N 次分布**。
  // 只看最近一次 = 幸存者偏差；实测 18 次里既有 4/4 也有 0/4 全丢，只看一条会得出相反结论。
  try {
    const all = typeof audit?.recent === 'function' ? audit.recent(200) : []
    const h = summarizePinHistory(all, { maxRuns: 20 })
    if (h.runs > 0) {
      const dist = h.buckets.map((b) => b.key + ' ×' + b.n).join('、')
      lines.push('PIN 锚点校验（近 ' + h.runs + ' 次）: ' + (dist || '（全为不可校验）')
        + (h.noAnchorRuns > 0 ? ' · 无锚点 ' + h.noAnchorRuns + ' 次' : '')
        + (h.verifiableRatio === null ? '' : ' · 可校验 ' + Math.round(h.verifiableRatio * 100) + '%'))
      if (h.zeroRuns > 0) {
        lines.push('  ⚠ ' + h.zeroRuns + ' 次把 PIN 锚点全丢了（0/N）——软保护不是「永远有效」')
      }
    } else {
      lines.push('PIN 锚点校验: （无记录）')
    }
  } catch { /* 诊断失败不阻断 */ }
  // 折叠后约束校验（2026-09-25）：三态分布——比「命中率」更直接回答「约束还在不在」。
  // 未注入 / 无从校验 单独列：这两个都不是「模型丢了」，混进 lost 会误导排查方向。
  try {
    const rows = typeof audit?.recent === 'function' ? audit.recent(200) : []
    const fv = summarizeFoldVerify(rows, { maxRuns: 20 })
    if (fv.runs > 0) {
      lines.push('折叠后约束校验（近 ' + fv.runs + ' 次）: ok ' + fv.ok + ' · partial ' + fv.partial + ' · lost ' + fv.lost
        + (fv.unverifiable > 0 ? ' · 无从校验 ' + fv.unverifiable : '')
        + (fv.notInjected > 0 ? ' · 未注入 ' + fv.notInjected : '')
        + (fv.unstated > 0 ? ' · 旧记录 ' + fv.unstated : ''))
      if (fv.lost > 0) {
        lines.push('  ⚠ ' + fv.lost + ' 次把约束完全丢了（lost）——软保护不是「永远有效」')
      }
    }
  } catch { /* 诊断失败不阻断 */ }
  // MAID-B14（2026-09-21）：本会话折叠深度。深度是「这个会话还要不要继续」的判据，
  // 此前只能靠 count(op=fold) group by session_id 反推。
  try {
    const sid = String(invocation?.agent?.session?.id ?? '')
    if (!sid) {
      lines.push('foldDepth: （无法解析当前会话）')
    } else {
      const rows = typeof audit?.recent === 'function' ? audit.recent(500) : []
      let n = 0
      let maxDepth = 0
      for (const r of rows) {
        if (!r || r.op !== 'fold' || String(r.sessionId ?? '') !== sid) continue
        n += 1
        const m = /"foldDepth"\s*:\s*(\d+)/.exec(String(r.detail ?? ''))
        if (m) maxDepth = Math.max(maxDepth, Number(m[1]))
      }
      const depth = Math.max(n, maxDepth)
      lines.push('foldDepth: ' + depth + '（本会话）'
        + (depth > 10 ? '  ⚠ 超过阈值 10——该考虑收尾或开新会话了' : ''))
    }
  } catch { /* 诊断失败不阻断 */ }
  // B19 R2（2026-11-13）：最近一次心跳——「活着但没折」和「已经死了」要分得开。
  try {
    const rows = typeof audit?.recent === 'function' ? audit.recent(200) : []
    const beat = rows.find((r) => r && r.op === 'heartbeat')
    if (beat) {
      let d = null
      try { d = JSON.parse(String(beat.detail ?? '')) } catch { d = null }
      const ageMin = Math.round((Date.now() - new Date(beat.ts).getTime()) / 60000)
      lines.push('心跳: ' + new Date(beat.ts).toISOString().slice(0, 19)
        + '（' + ageMin + ' 分钟前）'
        + (d && Number.isFinite(d.totalTokens) ? ' · 计量 ' + d.totalTokens : '')
        + (d && Number.isFinite(d.thresholdRatio) ? ' · 阈值 ' + Math.round(d.thresholdRatio * 100) + '%' : ''))
      if (ageMin > 180) lines.push('  ⚠ 心跳超过 3 小时没有更新——若这段时间有活跃会话，说明引擎没被调用')
    }
  } catch { /* 心跳缺失不阻断 status */ }
  // B20 M4 层①（2026-11-14）：工件自检分布——「写出来了」和「写出来是干净的」是两件事。
  // 只报通过数不看未过的那几次，等于用总数把问题平均掉（和 B12 的「只看最近一次」同一种错）。
  try {
    const rows = typeof audit?.recent === 'function' ? audit.recent(300) : []
    const { total, pass, fail, lastBad } = summarizeLintHistory(rows)
    if (total > 0) {
      lines.push('工件自检（近 ' + total + ' 份）: ' + pass + ' 通过'
        + (fail > 0 ? ' · ⚠ ' + fail + ' 份未过' : ''))
      if (lastBad) {
        const first = lastBad.errors[0]
        lines.push('  最近一次未过: fold ' + (lastBad.fold ?? '?') + (first ? ' · [' + first.code + '] ' + first.path : ''))
      }
    } else {
      lines.push('工件自检: （还没有带 lint 结论的检查点——本次改动重启后写入的第一份才有）')
    }
  } catch { /* 诊断失败不阻断 */ }
  // B20 M4 层③（2026-11-14）：探针通过率——折叠后上下文里还剩多少区间事实。
  // 三项一起报：平均会被「某几次几乎全丢」抹平，最好/最差才看得出波动。
  try {
    const rows = typeof audit?.recent === 'function' ? audit.recent(300) : []
    const p = summarizeProbeHistory(rows)
    if (p.runs > 0) {
      const pct = (x) => Math.round(x * 100) + '%'
      lines.push('探针通过率（近 ' + p.runs + ' 次折叠）: 平均 ' + pct(p.avg) + ' · 最好 ' + pct(p.best) + ' · 最差 ' + pct(p.worst))
      const kinds = Object.keys(p.byKind).sort()
        .map((k) => k + ' ' + p.byKind[k].hit + '/' + p.byKind[k].total).join(' · ')
      if (kinds) lines.push('  分类: ' + kinds)
      if (p.worst < 0.5) lines.push('  ⚠ 最差一次不到 50%——折叠后有一半以上的区间事实在上下文里找不回来了')
    }
  } catch { /* 诊断失败不阻断 */ }
  // I6（2026-12-02）：摘要形状——输入 → 摘要的字符比。字符口径，只用来做趋势，
  // 不冒充 provider 计量；与探针/锚点放在一起，才是「压了多少、丢了多少」的一对尺子。
  try {
    const rows = typeof audit?.recent === 'function' ? audit.recent(300) : []
    const shapes = rows
      .filter((row) => row && row.op === 'status')
      .map((row) => { try { return JSON.parse(String(row.detail ?? '')) } catch { return null } })
      .filter((d) => d && d.kind === 'summary-shape' && Number.isFinite(d.ratio))
      .slice(0, 20)
    if (shapes.length > 0) {
      const sorted = shapes.map((s) => s.ratio).sort((a, b) => a - b)
      const median = sorted[Math.floor(sorted.length / 2)]
      const last = shapes[0]
      lines.push('摘要形状（近 ' + shapes.length + ' 次）: 中位 ' + median.toFixed(1) + '×（输入/摘要字符）'
        + ' · 最近 ' + last.where + ' ' + last.inputChars + '→' + last.summaryChars)
      if (last.ratio < 3) lines.push('  ⚠ 最近一次压不到 3×——摘要可能太长，或折叠区间太小')
    }
  } catch { /* 诊断失败不阻断 */ }
  // I1 半步（2026-12-02）：上次折叠的恢复入口——「下一步该看什么」写出来了，但**不注入**。
  try {
    const rows = typeof audit?.recent === 'function' ? audit.recent(300) : []
    const hit = rows
      .filter((row) => row && row.op === 'status')
      .map((row) => { try { return JSON.parse(String(row.detail ?? '')) } catch { return null } })
      .find((d) => d && d.kind === 'resume-hint')
    if (hit) {
      lines.push('恢复入口（fold ' + (hit.fold ?? '?') + '）:')
      for (const line of String(hit.text ?? '').split(String.fromCharCode(10)).slice(0, 5)) lines.push('  ' + line)
      lines.push('  只写不注入——主上下文注入还没接线（要改会话历史，待定）')
    }
  } catch { /* 诊断失败不阻断 */ }
  // B20 M4 层②（2026-11-14）：语义对账——默认关，跑过才有数。
  try {
    const rows = typeof audit?.recent === 'function' ? audit.recent(300) : []
    const r = summarizeReconcileHistory(rows)
    if (r.runs > 0) {
      lines.push('语义对账（近 ' + r.runs + ' 次）: kept ' + r.kept + ' · rewritten ' + r.rewritten + ' · lost ' + r.lost
        + (r.avgScore === null ? '' : ' · 平均 kept ' + Math.round(r.avgScore * 100) + '%')
        + (r.skipped ? ' · 跳过 ' + r.skipped : ''))
      if (r.lost > 0) lines.push('  ⚠ 有 ' + r.lost + ' 条决策/约束在摘要里语义丢失——工件记得住，摘要没带过去')
    } else if (r.skipped > 0) {
      lines.push('语义对账: 开关开过但没跑成（' + r.skipped + ' 次 skipped）——检查 reconcile.provider/model')
    }
  } catch { /* 诊断失败不阻断 */ }
  // B20 M2 剩余（2026-11-16）：回取记账——指针写进摘要之后，到底有没有人顺着它回去读。
  // 这一项是 M5「从未 deref 的指针标黄」的数据源，也是 M6 三项基线里唯一还空着的一项。
  try {
    const rows = typeof audit?.recent === 'function' ? audit.recent(300) : []
    const d = summarizeDerefHistory(rows)
    if (d.pointers > 0) {
      lines.push('回取记账（近 ' + d.pointers + ' 个折叠指针 / ' + d.derefRows + ' 次回取）: '
        + d.derefed + '/' + d.pointers + ' 被回取过'
        + '（read ' + d.byKind.read + ' · search ' + d.byKind.search
        + (d.byKind['search-unbounded'] ? ' · 无限定 ' + d.byKind['search-unbounded'] : '') + '）')
      if (d.derefed === 0) {
        lines.push('  ⚠ 一个都没被回取过——这些指针目前只是装饰，不是承诺（考虑收回 recover 的说法，或在摘要里给更强的回取指引）')
      } else if (d.never.length > 0) {
        lines.push('  未被回取: ' + d.never.slice(0, 3).join(', ')
          + (d.never.length > 3 ? ' 等 ' + d.never.length + ' 个' : ''))
      }
    } else if (d.derefRows > 0) {
      lines.push('回取记账: ' + d.derefRows + ' 次回取，但审计窗口里没有可解析的折叠区间')
    }
    // B20 M5（2026-11-16）：原文入口。折叠是 shadowed，不是删除——事件流完整保留，
    // 实测 session_event_read 能按 seq 取回折叠前的原文（2026-11-16 用 session-bd238ed0 的 seq 100 验过）。
    // 但「可回取」≠「可回滚」：把 shadowed 事件重新放回 surface 需要上游 API，当前没有，
    // 所以这一行只给入口，不承诺撤销（未接线不宣称）。
    const lastFold = rows.find((r) => r && r.op === 'fold' && r.range)
    if (lastFold) {
      const p = pointerFromRange(lastFold.range, String(lastFold.sessionId ?? ''))
      if (p) {
        lines.push('原文入口: ' + (p.sessionId || '（未知会话）') + ' seq ' + p.start + '..' + p.end
          + '（可按 seq 回取；撤销折叠需上游 API，当前不可——这里只给取，不给撤）')
      }
    }
  } catch { /* 诊断失败不阻断 */ }
  let recent = []
  try { recent = typeof audit?.recent === 'function' ? audit.recent(5) : [] } catch {}
  for (const r of recent) {
    lines.push('  ' + new Date(r.ts).toISOString().slice(0, 19) + ' ' + r.op
      + (r.range ? ' [' + r.range + ']' : '') + (r.summary ? ' ' + r.summary.slice(0, 60) : ''))
  }
  return lines.join('\n')
}

export default registerMaidCommands
