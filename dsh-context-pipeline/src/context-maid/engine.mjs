// src/engine.mjs — MaidCompactionEngine：继承官方引擎，阈值/保留/摘要模型映射。
//
// 关键机制（设计文档 §5.1/§9）：
//  - cordis Service 构造即注册 ctx.compaction——maid 作为 ctx.compaction 提供者时，
//    宿主必须 disable 官方 compaction-basic（同 key 只能一个提供者）
//  - 阈值可调 = 官方原生 thresholdRatio：把 maid 的 trigger.userRatio 映射过去，
//    官方 pressure/overflow/manual 触发全保留，无需自建 pre-step 触发
//  - summarize() 官方唯一子类钩子：M4 知识感知摘要在此覆写
//  - 钉扎（M3 spike）：范围排除需在覆写点做，见设计 §5.2

import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import { maidSummarizeWithLlm } from './maid-summarizer.mjs'
import { appendIndexToResult } from './index-extract.mjs'
import { scanSweepCandidates } from './sweeper.mjs'
import { stubToolResultNode, getTokenMeter } from './slimmer.mjs'
import { buildConstraintManifest, verifyFoldConstraints } from './fold-verify.mjs'
import { findLastCheckpointIndex, selectIncrementalRange } from './fold.mjs'
import { classifyFoldGain } from './guard.mjs'
import { buildCheckpoint, renderCheckpointMarkdown, renderLintSection, renderResumeHint } from './checkpoint.mjs'
import { lintCheckpoint } from './checkpoint-lint.mjs'
import { extractFromSummary, describeExtract } from './summary-extract.mjs'
import { buildProbes, answerProbes, describeProbe } from './probe.mjs'
import { reconcile, describeReconcile } from './semantic-reconcile.mjs'
import { createUserMessage, BlockAssembler } from '@deepseek-ai/dsh-llm'
import { describePinDiag } from './pinner.mjs'

/** 折叠后约束校验的状态标签（审计 summary 用；取值域见 fold-verify.FOLD_VERIFY_STATUSES）。 */
const FOLD_VERIFY_LABEL = {
  ok: 'ok（约束全部保留）',
  partial: 'partial（部分丢失）',
  lost: 'lost（完全丢失）',
  unverifiable: 'unverifiable（无字面锚点，无从校验）',
  'not-injected': 'not-injected（未注入，路径断开）',
  'no-summary': 'no-summary（摘要为空，无从校验）',
  idle: 'idle（无约束）',
}
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/**
 * MAID-B24（2026-11-13）：折叠区间原文——把喂给模型的 messages 里的文本块拼起来。
 * 只用于「锚点是否在被折的那一段里」这一道门，不参与摘要、不落盘。
 * @param {Array<{content?: any}>} messages
 * @returns {string}
 */
function summaryCharsOf(result) {
  const blocks = Array.isArray(result?.summary) ? result.summary : []
  let n = 0
  for (const b of blocks) if (b && typeof b.text === 'string') n += b.text.length
  return n
}

/**
 * 把喂给模型的 messages 拼成一段文本（只用于计量，不参与摘要、不落盘——只在字符数上留痕）。
 * @param {Array<{content?: any}>} messages
 * @returns {string}
 */
function foldedTextOf(messages) {
  const parts = []
  for (const m of Array.isArray(messages) ? messages : []) {
    const content = m?.content
    if (typeof content === 'string') { parts.push(content); continue }
    if (!Array.isArray(content)) continue
    for (const b of content) if (b && typeof b.text === 'string') parts.push(b.text)
  }
  return parts.join(String.fromCharCode(10))
}

/**
 * 2026-12-02（R2）：摘要路由只读比对。
 *
 * 官方 0.2.3 的 summarize 把历史发给「产生最新助手消息的模型」（answered-route 投影，
 * 读 event.data.message.source 的 provider/model）。maid 自己解析目标（resolver →
 * 显式配置 → 官方回落），两边可能不一致——**先只记录，不改路由**：没有几次真实数据
 * 之前改路由，等于把「以为会发去哪」换成「猜它会发去哪」。
 *
 * @param {{provider?: string, model?: string}|null} maidTarget
 * @param {{provider?: string, model?: string}|null} answered
 * @returns {{mismatch: boolean, maid: string, answered: string}|null} 无任一侧或一致时 null
 */
export function describeRouteMismatch(maidTarget, answered) {
  const m = maidTarget && maidTarget.provider && maidTarget.model
    ? String(maidTarget.provider) + '/' + String(maidTarget.model) : ''
  const a = answered && answered.provider && answered.model
    ? String(answered.provider) + '/' + String(answered.model) : ''
  if (!m || !a) return null
  return { mismatch: m !== a, maid: m, answered: a }
}

/**
 * 2026-12-02（I3）：阶段门——最近 lookback 个 surface 节点里有没有失败的 tool/result。
 *
 * 依据：EMNLP 2026 的压缩失败综述把「压缩前决策错」（F1）列成一类失败；工具刚失败、
 * 模型正要复盘时把原文压掉，是最典型的 F1。默认关（改动生产触发时机的东西不默认启用），
 * 开了以后只在 pressure 路径让路，context-overflow 永远豁免。
 *
 * @param {Array<number>|undefined} nodes - surface 节点 seq 列表
 * @param {(seq: number) => object|undefined} eventAt
 * @param {number} lookback
 * @returns {{seq: number, tool: string}|null}
 */
export function findRecentToolFailure(nodes, eventAt, lookback = 6) {
  if (!Array.isArray(nodes) || nodes.length === 0 || typeof eventAt !== 'function') return null
  const from = Math.max(0, nodes.length - Math.max(1, lookback))
  for (let i = nodes.length - 1; i >= from; i--) {
    let ev
    try { ev = eventAt(nodes[i]) } catch { continue }
    if (ev?.type !== 'tool/result') continue
    const d = ev.data ?? {}
    if (d.isError !== true) continue
    const tool = d?.message?.source?.toolName ?? d?.name ?? d?.toolName ?? ''
    return { seq: nodes[i], tool: String(tool || 'tool') }
  }
  return null
}

/**
 * 读会话 surface 上最后一条 assistant/message 的 source.provider/model。
 * 与官方 answered-route 投影同一数据源（公开事件，不碰私有字段）。
 * @param {object} session
 * @returns {{provider: string, model: string}|null}
 */
function lastAnsweredRoute(session) {
  try {
    const nodes = session?.surface?.nodes
    if (!Array.isArray(nodes) || nodes.length === 0) return null
    for (let i = nodes.length - 1; i >= 0; i--) {
      const ev = typeof session.eventAt === 'function' ? session.eventAt(nodes[i]) : undefined
      if (ev?.type !== 'assistant/message') continue
      const src = ev?.data?.message?.source
      if (src && typeof src.provider === 'string' && typeof src.model === 'string') {
        return { provider: src.provider, model: src.model }
      }
    }
    return null
  } catch { return null }
}

/**
 * 把 maid Config 映射为官方 BasicCompactionConfig 子集。
 * 未配置项不传（官方默认）；userRatio 是核心旋钮。
 * @param {object} maid - maid 原始 Config（含点号键）
 * @returns {object} 官方 config 子集
 */
export function toOfficialConfig(maid = {}) {
  const out = { auto: maid.enabled !== false }
  const ratio = Number(maid['trigger.userRatio'])
  if (Number.isFinite(ratio) && ratio > 0) out.thresholdRatio = ratio
  const retain = Number(maid['fold.retainRatio'])
  if (Number.isFinite(retain) && retain > 0) out.retainRatio = retain
  const sp = String(maid['summarization.provider'] ?? '').trim()
  const sm = String(maid['summarization.model'] ?? '').trim()
  if (sp && sm) {
    out.summarizationProvider = sp
    out.summarizationModel = sm
  }
  return out
}

/**
 * MaidCompactionEngine：官方引擎 + maid 映射。
 * 保留官方全部事务/锁/收缩校验/影子价格语义。
 */
export class MaidCompactionEngine extends BasicCompactionEngine {
  // 2026-12-02：0.2.3-alpha.3 的官方构造依赖 ctx.sessionProjections（register answered-route
  // 投影）。loader 装载的行以 cordis.patch.yml 的 inject 为准；这一条是给 ctx.plugin(Class)
  // 这类程序化装载用的声明，两条路径都要，否则构造会早于服务就绪。
  static inject = ['llm', 'tokenMeter', 'sessions', 'sessionProjections']

  /**
   * @param {import('@deepseek-ai/cordis').Context} ctx
   * @param {object} maidConfig - maid Config（点号键全集）
   */
  constructor(ctx, maidConfig = {}) {
    super(ctx, toOfficialConfig(maidConfig))
    this.maidConfig = maidConfig
    this._slimProgress = new WeakMap()
    this._sweepState = new WeakMap()
    this._cleanupTicks = 0
    this._cleanupLastAt = null
    this._cleanupLastResult = null
    this._resolvers = []
    // C3（2026-10-05）：上次**成功压缩**的时刻（ms）。null = 本次进程内还没压过。
    this._lastCompactAt = null
    // B20 M5（2026-11-13）：连续「折完不变小」的计数。连续才升级成 error，单次只记 WARN。
    this._lowGainStreak = 0
    // C6②（2026-10-05）：上次用过的摘要模型（'provider/model'），用于切换留痕。
    this._lastModelKey = null
    // B19 R2（2026-11-13）：上次心跳时刻（ms）。null = 本次进程内还没打过。
    this._lastHeartbeatAt = null
  }

  // 状态字段全部用构造期普通属性（_x 前缀）而非 JS private field——
  // 原因（2026-09-08 实测）：cordis-plugin-hmr/loader 原型替换下 private field 槽位
  // 与新类方法失配（"Cannot read private member #cleanupTicks"），普通属性存实例上不受影响。
  // M5 eventSlim 增量游标：session → 已处理到的最大 seq（WeakMap 随会话生命周期回收）
  // M6 sweep 节流：session → { turns, maxSeq }
  // 诊断：runPreCleanup 调用统计（status/slim-now 展示）

  /** M5 前置清理入口（eventSlim；M6 将在此加入 sweep）——在官方测压/折叠之前执行。
   *  设计稿 §3：model-free、无锁、幂等；失败只 warn 不阻断官方路径（fail-open）；
   *  无模型信息（resolveModelInfo 失败）时官方永不清理的缺口在此被补上。 */
  async runPreCleanup(agent) {
    const maid = this.maidConfig ?? {}
    const session = agent?.session
    if (!session) return { eventSlim: null, sweep: null }
    this._cleanupTicks += 1
    this._cleanupLastAt = Date.now()
    // ① eventSlim 增量瘦身（trigger.eventSlim，默认 true）
    let eventSlim = null
    if (maid['trigger.eventSlim'] !== false) {
      try {
        const pruner = typeof this.ctx?.get === 'function' ? this.ctx.get('toolResultPruner') : undefined
        if (pruner && typeof pruner.pruneSession === 'function') {
          const fromSeq = this._slimProgress.get(session) ?? -1
          // B20 M7（2026-11-14）：slim.window=true 走「全表面窗口」——最近 N 条完整、更老的整条 stub。
          // 默认 false（改处置语义的东西不默认开，与 fold.incremental 同一条纪律）。
          if (maid['slim.window'] === true && typeof pruner.incrementalSlimWindow === 'function') {
            eventSlim = pruner.incrementalSlimWindow(session, {
              keepRecent: Number(maid['slim.keepRecent']) || 3,
              onRow: (row) => this._auditRow(row, session),
            })
          } else if (typeof pruner.incrementalSlim === 'function') {
            eventSlim = pruner.incrementalSlim(session, fromSeq, (row) => this._auditRow(row, session))
          } else {
            // 官方 pruner（maid slimmer 未接管）→ 全量退化（官方语义幂等）
            const out = pruner.pruneSession(session)
            eventSlim = out
            if (Array.isArray(out?.pruned) && out.pruned.length > 0) {
              this._auditRow({
                op: 'slim',
                unit: 'chars',
                producer: 'dsh-context-maid',
                summary: 'eventSlim（官方 pruner 全量退化）：' + out.pruned.length + ' 节点瘦身',
                detail: JSON.stringify({ kind: 'event-slim-fallback', pruned: out.pruned.length }),
              }, session)
            }
          }
          // 推进游标到当前 surface 最大 seq
          const nodes = session.surface?.nodes
          if (Array.isArray(nodes) && nodes.length > 0) {
            const maxSeq = Math.max(nodes[nodes.length - 1], eventSlim?.maxSeen ?? -1)
            this._slimProgress.set(session, maxSeq)
          }
        }
      } catch (err) {
        const msg = (err instanceof Error ? err.message : String(err))
        this.ctx?.logger?.warn?.('[context-maid] eventSlim failed: ' + msg + '——继续官方路径')
        eventSlim = { error: msg } // 暴露给 slim-now/status 诊断（fail-open 语义不变）
      }
    }
    // ② sweep 清扫（sweep.enabled，默认 false；M6）
    let sweep = null
    if (maid['sweep.enabled'] === true) {
      try {
        const state = this._sweepState.get(session) ?? { turns: 0, maxSeq: -1 }
        state.turns += 1
        const nodes = session.surface?.nodes
        const maxSeq = Array.isArray(nodes) && nodes.length > 0 ? nodes[nodes.length - 1] : -1
        const grown = maxSeq - state.maxSeq
        // 节流：距上次 ≥12 step 或 surface 新增 ≥8 节点才全量扫描（O(surface) 控制在低频）
        if (state.maxSeq < 0 || state.turns >= 12 || grown >= 8) {
          state.turns = 0
          // aggressive 规则未扩展（v1：保守档 superseded-read/failed-retry）；开关保留待后续
          const candidates = scanSweepCandidates(session)
          let swept = 0
          let charsRemoved = 0
          for (const c of candidates) {
            try {
              const out = stubToolResultNode(session, c.seq, c.kind, c.reason, {
                meter: getTokenMeter(this.ctx),
                onRow: (row) => this._auditRow({ ...row, sessionId: session?.id ?? '' }, session),
              })
              if (out) {
                swept += 1
                charsRemoved += out.charsBefore
              }
            } catch (err) {
              this.ctx?.logger?.warn?.('[context-maid] sweep stub failed on seq ' + c.seq + ': '
                + (err instanceof Error ? err.message : String(err)))
            }
          }
          state.maxSeq = maxSeq
          sweep = { candidates: candidates.length, swept, charsRemoved }
        }
        this._sweepState.set(session, state)
      } catch (err) {
        const msg = (err instanceof Error ? err.message : String(err))
        this.ctx?.logger?.warn?.('[context-maid] sweep failed: ' + msg + '——继续官方路径')
        sweep = { error: msg }
      }
    }
    const out = { eventSlim, sweep }
    this._cleanupLastResult = out
    return out
  }

  /**
   * MAID-B20 M4（2026-11-13）：折叠区间的**回取指针**。
   *
   * 动因：回放实测 751 个路径 → 摘要里只剩 24 个（3.2%）。剩下 97% 不是"被压缩了"，
   * 是**不可回取**——摘要里没有任何东西告诉后来的人"这些事件原来在哪"。
   * 有了区间，任何一条索引条目都能顺着 seq 找回原文。
   *
   * 为什么覆写 compactRegion 而不从 summarize 的 input 里取：官方
   * buildSummarizationInput 只返回 { tools?, messages }，区间（start/end）根本不在里面
   * （compaction-basic lib/index.js:695-704），它是在 compactSurfaceRegion 里用的局部量。
   * compactRegion 是实例方法，覆写一层就能在调用期间把区间放到手边。
   *
   * 并发安全：按 session.id 分槽、finally 还原——同一引擎实例可服务多个会话，
   * 折叠本身有 durable lock 保证同会话不重入，所以槽位不会互相踩。
   */
  async compactRegion(start, end, agent, signal) {
    const sid = agent?.session?.id
    if (!sid) return super.compactRegion(start, end, agent, signal)
    this._foldRanges ??= new Map()
    const prev = this._foldRanges.get(sid)
    this._foldRanges.set(sid, { start, end, sessionId: sid })
    try {
      return await super.compactRegion(start, end, agent, signal)
    } finally {
      if (prev) this._foldRanges.set(sid, prev)
      else this._foldRanges.delete(sid)
    }
  }

  /**
   * 手动/空闲压缩（/compact → compactNow）走的是另一条路：官方 compactNow 自己算区间并**直接**
   * 调 compactSurfaceRegion（compaction-basic lib/index.js:1009-1014），绕开了 compactRegion，
   * 所以 summarize 期间拿不到 start/end。区间在提交后才出现在 compaction/summary 事件里，
   * 那时摘要早已定稿——事后补不进去。
   *
   * 于是这里放一个「只有 sessionId」的降级槽位：指针仍然指向能回取的地方
   * （session_event_search 按词搜 / session_event_read 按 seq 读），只是不写死区间。
   * 不猜数字：宁可少说，不写一个假的 seq 范围。
   */
  async compactNow(agent, signal, sourceCommandId) {
    const sid = agent?.session?.id
    if (!sid) return super.compactNow(agent, signal, sourceCommandId)
    this._foldRanges ??= new Map()
    const prev = this._foldRanges.get(sid)
    this._foldRanges.set(sid, { sessionId: sid, start: null, end: null, source: 'compactNow' })
    try {
      return await super.compactNow(agent, signal, sourceCommandId)
    } finally {
      if (prev) this._foldRanges.set(sid, prev)
      else this._foldRanges.delete(sid)
    }
  }

  /** 取当前会话正在折叠的区间（无则 null）。 */
  _foldRangeOf(agent) {
    const sid = agent?.session?.id
    if (!sid || !this._foldRanges) return null
    return this._foldRanges.get(sid) ?? null
  }

  /** 审计落行（audit 由 index.apply 装配在 engine.maidAudit；审计失败不阻断） */
  /**
   * 2026-12-02：摘要失败留痕（R3）。挂在 engine 上，但**不依赖 engine 是否构造成功**——
   * 构造失败时的那条由 index.mjs 的 catch 落（kind=engine-fail）。
   * @param {{where: string, error: unknown, input?: object, agent?: object}} info
   */
  _summaryFailRow({ where, error, input, agent }) {
    try {
      const msg = error instanceof Error ? error.message : String(error)
      const cause = error && typeof error === 'object' && 'cause' in error && error.cause instanceof Error
        ? error.cause.message : ''
      const target = this.maidConfig ?? {}
      this._auditRow({
        op: 'status',
        unit: 'count',
        producer: 'dsh-context-maid',
        summary: '摘要失败（' + where + '）：' + msg,
        detail: JSON.stringify({
          kind: 'summary-fail',
          where,
          error: msg,
          cause,
          inputChars: foldedTextOf(input?.messages).length,
          target: {
            provider: String(target['summarization.provider'] ?? ''),
            model: String(target['summarization.model'] ?? ''),
          },
        }),
      }, agent?.session)
    } catch { /* 审计失败不掩盖原错误 */ }
  }

  _auditRow(row, session) {
    try {
      this.maidAudit?.append?.({ ...row, sessionId: session?.id ?? '' })
    } catch { /* 审计失败不阻断策展 */ }
  }

  /** 诊断落盘（仅 debug=true）：<auditDir>/maid-trace.log。任何失败都不阻断。 */
  _trace(line) {
    if (this.maidConfig?.debug !== true) return
    try {
      const dir = this.maidAuditDir
      if (!dir) return
      mkdirSync(dir, { recursive: true })
      appendFileSync(path.join(dir, 'maid-trace.log'), new Date().toISOString() + ' ' + line + '\n')
    } catch { /* 诊断失败不阻断 */ }
  }



  /**
   * B20 M4 层②（2026-11-14）：语义对账（可选 judge，默认关）。
   *
   * 与前两层的分工：层① 看结构，层③ 看「还能检索到多少」，本层看「意思有没有被保留」。
   * judge 必须与摘要模型不同（同模型自评有自偏好）；没配就是没配，落一条 skipped，不装作跑过。
   *
   * 为什么默认关：每次折叠多一次 LLM 调用，钱与延迟都是真的；而且没有基线之前
   * 「lost 多少算坏」没有判据。
   */
  async _reconcileIfEnabled(agent, summaryResult) {
    try {
      const maid = this.maidConfig ?? {}
      if (maid['reconcile.enabled'] !== true) return null
      const provider = String(maid['reconcile.provider'] ?? '').trim()
      const model = String(maid['reconcile.model'] ?? '').trim()
      if (!provider || !model) {
        this._auditRow({
          op: 'status', unit: 'count', producer: 'dsh-context-maid',
          summary: '语义对账：开了开关但没配 judge（reconcile.provider/model 为空）',
          detail: JSON.stringify({ kind: 'reconcile', skipped: 'no-judge' }),
        }, agent?.session)
        return null
      }
      const last = this._lastCheckpoint
      if (!last || last.sid !== agent?.session?.id) return null
      const text = Array.isArray(summaryResult?.summary)
        ? summaryResult.summary.map((b) => String(b?.text ?? '')).join('\n')
        : ''
      const r = await reconcile({
        cp: last.cp,
        summaryText: text,
        judge: this._makeJudge(provider, model, agent),
        maxItems: Number(maid['reconcile.maxItems']) || 12,
      })
      if (!r) {
        this._auditRow({
          op: 'status', unit: 'count', producer: 'dsh-context-maid',
          summary: '语义对账未完成（judge 无输出或解析失败）——不当作通过',
          detail: JSON.stringify({ kind: 'reconcile', skipped: 'judge-failed' }),
        }, agent?.session)
        return null
      }
      const lost = r.items.filter((x) => x.verdict === 'lost').slice(0, 5)
      this._auditRow({
        op: 'status', unit: 'count', producer: 'dsh-context-maid',
        summary: describeReconcile(r) + (lost.length ? ' · 丢失例：' + lost.map((x) => String(x.note || x.id).slice(0, 30)).join(' / ') : ''),
        detail: JSON.stringify({
          kind: 'reconcile',
          checked: r.checked, judged: r.judged, kept: r.kept, rewritten: r.rewritten,
          lost: r.lost, missing: r.missing, invalid: r.invalid, score: r.score,
          lostItems: lost.map((x) => ({ id: x.id, note: String(x.note || '').slice(0, 60) })),
        }),
      }, agent?.session)
      return r
    } catch { return null }
  }

  /** 把 ctx.llm 包装成一个「问题 → 文本」的 judge（与 maidSummarizeWithLlm 同一条通道） */
  _makeJudge(provider, model, agent) {
    const ctx = this.ctx
    return async (prompt) => {
      const assembler = new BlockAssembler()
      const messages = [createUserMessage({
        content: [{ type: 'text', text: prompt }],
        source: { kind: 'plugin:dsh-context-maid' },
      })]
      for await (const chunk of ctx.llm.stream({
        provider, model, messages, maxTokens: 1024,
        sessionId: agent?.session?.id, purpose: 'compaction',
      })) assembler.push(chunk)
      return assembler.blocks().filter((b) => b.type === 'text').map((b) => b.text).join('\n')
    }
  }

  /**
   * B20 M4 层③（2026-11-14）：探针门禁。
   *
   * 折叠前从区间原文生成 N 条唯一答案问题（路径/命令/编号/链接/用户原话），
   * 折叠后拿**摘要正文**（含机械索引段）作答——确定性包含判定，零模型成本。
   * 产出 passRate，是 M6「探针通过率」的原料。
   *
   * 边界：它测的是「折叠后还剩多少可检索的事实」，不测「模型能不能理解」。
   * fail-open：探针失败绝不影响折叠。
   */
  _runProbes(summaryResult, messages, agent) {
    try {
      const maid = this.maidConfig ?? {}
      if (maid['probe.enabled'] === false) return null
      const text = Array.isArray(summaryResult?.summary)
        ? summaryResult.summary.map((b) => String(b?.text ?? '')).join('\n')
        : ''
      if (!text) return null
      const probes = buildProbes(messages, {
        maxPerKind: Number(maid['probe.maxPerKind']) || 6,
        maxTotal: Number(maid['probe.maxTotal']) || 24,
      })
      if (!probes.length) {
        this._auditRow({
          op: 'status', unit: 'count', producer: 'dsh-context-maid',
          summary: '探针：本次折叠抽不出可验事实（不编问题）',
          detail: JSON.stringify({ kind: 'probe', total: 0, passRate: null }),
        }, agent?.session)
        return null
      }
      const r = answerProbes(probes, text)
      this._auditRow({
        op: 'status', unit: 'count', producer: 'dsh-context-maid',
        summary: describeProbe(r) + (r.miss ? ' · 缺失例：' + r.misses.slice(0, 3).map((m) => m.answer).join(' / ') : ''),
        detail: JSON.stringify({ kind: 'probe', ...r }),
      }, agent?.session)
      return r
    } catch { return null }
  }

  /**
   * B20 M3（2026-11-13）：把这次折叠钉成一份 CHECKPOINT 工件。
   *
   * 三层里 hot（摘要）与 index（机械索引）已经在手边，cold（原文）在 ACP；
   * 这里补的是「把它们钉在一起的那一页」，同时落成 md 供人直接贴进 handoff。
   *
   * 边界：intent/decisions/open 机械通道拿不到，一律写「未记录」——不编。
   * 那个字段要等 M4 的抽取步骤填。
   *
   * @param {object} agent
   * @param {{files:number,commands:number,ids:number,urls:number,chars?:number,lint?:object}|null} indexStat
   * @param {string[]} pinFacts
   * @param {{summary?: Array<{type?:string,text?:string}>}|null} [summaryResult] 本次摘要结果（M4 抽取用）
   * @returns {string|null} 写出的文件路径（没写返回 null）
   */
  _writeCheckpoint(agent, indexStat, pinFacts, summaryResult = null) {
    try {
      if (this.maidConfig?.['checkpoint.enabled'] === false) return null
      const session = agent?.session
      const sid = session?.id
      const baseDir = String(this.maidConfig?.['checkpoint.dir'] ?? '').trim()
        || (this.maidAuditDir ? path.join(this.maidAuditDir, 'checkpoints') : '')
      if (!sid || !baseDir) return null
      if (!this._checkpointSeq) this._checkpointSeq = new Map()
      const n = (this._checkpointSeq.get(sid) ?? 0) + 1
      this._checkpointSeq.set(sid, n)
      const region = this._foldRangeOf(agent)
      // B20 M4 抽取：摘要正文 → intent/decisions/open/next/constraints。抽不到就留「未记录」。
      const summaryText = Array.isArray(summaryResult?.summary)
        ? summaryResult.summary.map((b) => String(b?.text ?? '')).join('\n')
        : ''
      const extracted = summaryText ? extractFromSummary(summaryText) : null
      const cp = buildCheckpoint({
        sessionId: sid,
        fold: n,
        time: new Date().toISOString(),
        region,
        index: indexStat,
        constraints: Array.isArray(pinFacts) ? pinFacts.slice(0, 12) : [],
        summaryChars: null,
        foldDepth: indexStat?.foldDepth ?? null,
        extracted,
      })
      // B20 M4 层①：工件写完先过机器 lint。不通过不阻断折叠——抛在这里等于用新故障掩盖旧故障（同 M5）。
      // 但必须留痕：工件是给人读的，干净的工件和「自检没过」的工件不能长得一样。
      const lint = lintCheckpoint(cp)
      mkdirSync(baseDir, { recursive: true })
      const file = path.join(baseDir, sid + '-' + n + '.md')
      writeFileSync(file, renderCheckpointMarkdown(cp) + renderLintSection(lint), 'utf8')
      // I1 半步（2026-12-02）：恢复入口——「下一步该看什么」写出来、可查；
      // 主上下文注入通道还没有（那要改会话历史），所以这里只落审计 + status。
      try {
        const hint = renderResumeHint(cp)
        if (hint) {
          this._auditRow({
            op: 'status',
            unit: 'count',
            producer: 'dsh-context-maid',
            summary: '恢复入口：' + hint.split(String.fromCharCode(10)).join(' · ').slice(0, 300),
            detail: JSON.stringify({ kind: 'resume-hint', fold: n, file: path.basename(file), text: hint }),
          }, session)
        }
      } catch { /* 提示生成失败不阻断工件 */ }
      this._auditRow({
        op: 'status',
        unit: 'count',
        producer: 'dsh-context-maid',
        summary: '检查点工件 fold ' + n + ' → ' + path.basename(file) + '（' + describeExtract(extracted) + '）',
        detail: JSON.stringify({
          kind: 'checkpoint', fold: n, file: path.basename(file),
          lint: { ok: lint.ok, checked: lint.checked, errors: lint.errors.length, warnings: lint.warnings.length },
          extract: extracted?.sections ?? null,
        }),
      }, session)
      if (!lint.ok) {
        this._auditRow({
          op: 'status',
          unit: 'count',
          producer: 'dsh-context-maid',
          summary: '工件自检未过 fold ' + n + '：' + lint.errors.length + ' 项（首个 ' + (lint.errors[0]?.code ?? '?') + '）',
          detail: JSON.stringify({ kind: 'checkpoint-lint', fold: n, checked: lint.checked, errors: lint.errors.slice(0, 8), warnings: lint.warnings.slice(0, 4) }),
        }, session)
      }
      // B20 M4 层②：对账要用到这份工件本身（不是它的文件路径）
      this._lastCheckpoint = { sid, cp, file }
      return file
    } catch { return null }
  }

  /** B20 M5：当前会话的计量值；测不到返回 null（不猜）。 */
  _measureTokens(agent) {
    try {
      const meter = getTokenMeter(this.ctx)
      const m = meter?.measure?.(agent?.session)
      const n = Number(m?.totalTokens)
      return Number.isFinite(n) ? n : null
    } catch {
      return null
    }
  }

  /**
   * B20 M5（2026-11-13）：折叠收益护栏——「折完不变小」必须留痕，连续才升级。
   *
   * 折叠已经成功提交，这里**不抛错**：抛在 compactIfNeeded 里等于用新故障掩盖旧故障，
   * 会话会直接崩掉、更难查。升级路径是 error 级日志 + 审计，让人能看见并停手。
   *
   * @param {object} agent
   * @param {number|null} before - 折叠前的计量值
   */
  _auditFoldGain(agent, before) {
    try {
      if (before === null) return
      const after = this._measureTokens(agent)
      if (after === null) return
      const cls = classifyFoldGain({
        before,
        after,
        minRatio: this.maidConfig?.['fold.minGainRatio'],
        consecutive: this._lowGainStreak,
        thrashingRuns: this.maidConfig?.['fold.thrashingRuns'],
      })
      this._lowGainStreak = cls.consecutive
      const pct = cls.gain === null ? '—' : Math.round(cls.gain * 100) + '%'
      this._auditRow({
        op: 'status',
        unit: 'estTokens',
        producer: 'dsh-context-maid',
        summary: '折叠收益 ' + pct + '（' + before + ' → ' + after + '）'
          + (cls.escalate ? ' ⚠ 连续 ' + cls.consecutive + ' 次几乎没有收益' : ''),
        detail: JSON.stringify({
          kind: 'fold-gain',
          before,
          after,
          gain: cls.gain,
          low: cls.low,
          consecutive: cls.consecutive,
        }),
      }, agent?.session)
      if (cls.escalate) {
        this.ctx.logger?.error?.('[context-maid] 连续 ' + cls.consecutive + ' 次折叠几乎没有收益（'
          + pct + '，' + before + ' → ' + after + '）——继续折只会烧调用，先查区间选择与摘要指令')
      } else if (cls.low) {
        this.ctx.logger?.warn?.('[context-maid] 本次折叠收益偏低（' + pct + '，' + before + ' → ' + after + '）')
      }
    } catch { /* 护栏失败不影响折叠结果 */ }
  }

  /**
   * B19 R2（2026-11-13）：心跳——「阈值没到所以不折叠」必须可见。
   *
   * 动机：失效面 F2 是「插件加载了、但阈值配错，于是永远不折」。这种状态此前
   * 完全静默——没有 fold 行，也没有任何别的痕迹，只有会话越来越长。
   * 心跳把「我还活着、当前用量 X、阈值 Y」定期写进审计，让沉默和正常区分得开。
   *
   * 落 op=heartbeat，默认 30 分钟一条（heartbeat.everyMs），可用 heartbeat.enabled 关掉。
   * 只写审计、不改任何压缩行为。
   *
   * @param {object} agent
   * @param {'pressure'|'context-overflow'} trigger
   */
  _maybeHeartbeat(agent, trigger) {
    try {
      if (this.maidConfig?.['heartbeat.enabled'] === false) return
      const everyMs = Number(this.maidConfig?.['heartbeat.everyMs'] ?? 1800000)
      if (!Number.isFinite(everyMs) || everyMs <= 0) return
      const now = Date.now()
      if (this._lastHeartbeatAt !== null && now - this._lastHeartbeatAt < everyMs) return
      const session = agent?.session
      if (!session?.id) return
      this._lastHeartbeatAt = now
      let totalTokens = null
      try {
        const meter = getTokenMeter(this.ctx)
        const m = meter?.measure?.(session)
        if (m && Number.isFinite(Number(m.totalTokens))) totalTokens = Number(m.totalTokens)
      } catch { /* 测不到就留 null——心跳照样要发 */ }
      const ratio = Number(this.maidConfig?.['trigger.userRatio'] ?? 0.4)
      this._auditRow({
        op: 'heartbeat',
        unit: 'estTokens',
        producer: 'dsh-context-maid',
        summary: '心跳：未触发折叠（计量 ' + (totalTokens === null ? '—' : totalTokens)
          + ' / 阈值 ' + Math.round((Number.isFinite(ratio) ? ratio : 0.4) * 100) + '%）',
        detail: JSON.stringify({
          trigger,
          totalTokens,
          thresholdRatio: Number.isFinite(ratio) ? ratio : 0.4,
          everyMs,
        }),
      }, session)
    } catch { /* 心跳失败不影响压缩 */ }
  }

  /** 压力路径探针（仅 debug=true，节流 60s）：单独验证注入绑定与计量值。 */
  _probePressure(agent, trigger) {
    if (this.maidConfig?.debug !== true || trigger !== 'pressure') return
    const now = Date.now()
    if (this._probeLastAt !== undefined && now - this._probeLastAt < 60000) return
    this._probeLastAt = now
    try {
      const meter = this.ctx.tokenMeter // 属性访问 = 注入代理是否绑定
      const m = meter.measure(agent.session)
      this._trace('probe: tokenMeter=ok totalTokens=' + m.totalTokens + ' session=' + (agent?.session?.id ?? ''))
    } catch (err) {
      this._trace('probe: tokenMeter THREW: ' + (err?.message ?? err))
    }
    try {
      this._trace('probe: llm=' + (this.ctx.llm ? 'ok' : 'missing'))
    } catch (err) {
      this._trace('probe: llm THREW: ' + (err?.message ?? err))
    }
  }

  /**
   * M3+M4：覆写官方唯一子类钩子——PIN 注入 + 智能路由摘要。
   * 目标解析链：
   *   1. 注册的 resolver（外部智能路由插件 registerSummarizationResolver 接入；
   *      可返回 null/undefined 表示不决策，继续下一环）
   *   2. maid Config 显式 summarization.provider/model（用户配便宜/本地模型）
   *   3. 官方回落（最近路由对话模型）→ super.summarize
   * PIN 事实注入在 1/2 路径同样生效（消息末尾追加 pin user message）。
   * @param {object} input - SummarizationInput { system?, tools?, messages }
   * @param {object} agent - Agent
   * @param {AbortSignal} [signal]
   */
  async summarize(input, agent, signal) {
    const maid = this.maidConfig ?? {}
    // PIN 事实收集（两种路径共用）
    let pinMessage = null
    let pinFacts = []
    let pinPlan = null
    const pinDiag = {}
    try {
      if (maid['pin.enabled'] !== false) {
        const { collectPinnedFacts, planPinInstruction, pinPluginMessage } = await import('./pinner.mjs')
        const cwd = agent?.session?.cwd ?? ''
        const facts = await collectPinnedFacts(this.ctx, {
          scopeId: 'user-global',
          cwd,
          extra: Array.isArray(maid['pin.extra']) ? maid['pin.extra'] : [],
          diag: pinDiag,
        })
        pinFacts = Array.isArray(facts) ? facts : []
        // 2026-09-25：PIN 预算截断掉的事实**从未发给模型**——把注入记账留在手边，
        // 否则校验阶段会把「我们自己没发出去」算成「模型丢了」。
        const plan = planPinInstruction(pinFacts)
        pinPlan = { injected: plan.kept, omitted: plan.omitted, budget: plan.budget }
        if (plan.text) {
          pinMessage = pinPluginMessage(plan.text)
        }
      }
    } catch (err) {
      this.ctx.logger?.warn?.('[context-maid] pin collect failed: ' + (err instanceof Error ? err.message : String(err)))
    }
    const messages = pinMessage ? [...(input?.messages ?? []), pinMessage] : input?.messages

    // —— M4 智能路由目标解析 ——
    try {
      const defaultTarget = { provider: String(maid['summarization.provider'] ?? ''), model: String(maid['summarization.model'] ?? '') }
      const resolved = await this.resolveSummarizationTarget(agent, defaultTarget)
      if (resolved && resolved.provider && resolved.model) {
        // C6②：落模型切换留痕（同一个模型只落一次）
        this._trackModelSwitch(resolved, agent)
        // R2（2026-12-02）：只读比对——maid 解析出的目标 vs 官方 answered-route 规则。
        // 不一致时落审计，路由**不改**（改不改由数据决定）。
        const routeDiff = describeRouteMismatch(resolved, lastAnsweredRoute(agent?.session))
        if (routeDiff?.mismatch) {
          this._auditRow({
            op: 'status',
            unit: 'count',
            producer: 'dsh-context-maid',
            summary: '摘要路由不一致：maid→' + routeDiff.maid + '，answered→' + routeDiff.answered,
            detail: JSON.stringify({ kind: 'route-mismatch', ...routeDiff }),
          }, agent?.session)
        }
        // M9（2026-10-26）：doctrine 默认开——只对 maid 自己的摘要调用生效，官方回落路径不受影响。
        const result = await maidSummarizeWithLlm(this.ctx, { ...resolved, maxTokens: maid.summarizationMaxTokens ?? 8192 }, { ...input, messages }, agent, signal, { doctrine: maid['doctrine.enabled'] !== false })
        // 审计：路由决策
        try {
          this.ctx.logger?.info?.('[context-maid] summarize routed to ' + resolved.provider + '/' + resolved.model)
        } catch { /* ignore */ }
        this._verifyPinAnchors(pinFacts, result, agent, pinPlan, pinDiag, foldedTextOf(input?.messages))
        // 顺序有讲究：先校验模型摘要（对账口径量的是模型），再挂机械索引（不参与对账）
        const out = this._withMechanicalIndex(result, input, agent, pinFacts)
        await this._reconcileIfEnabled(agent, out)
        this._recordSummaryShape(input, out, agent, 'maid')
        return out
      }
    } catch (err) {
      const maidMsg = err instanceof Error ? err.message : String(err)
      this.ctx.logger?.warn?.('[context-maid] maid summarize failed, fallback to official: ' + maidMsg)
      this._summaryFailRow({ where: 'maid', error: err, input, agent })
    }
    // 回落：官方路径（maid 显式配置经 toOfficialConfig 已映射 summarizationProvider/Model）
    let fallbackResult
    try {
      fallbackResult = await super.summarize({ ...input, messages }, agent, signal)
    } catch (err) {
      // 2026-12-02（0.2.3-alpha.3）：官方 summarize 的失败必须留痕——/compact 只会回一句
      // 固定文案（ManualCompactionError code=summary），不记 cause 就永远只能猜。
      this._summaryFailRow({ where: 'official', error: err, input, agent })
      throw err
    }
    this._verifyPinAnchors(pinFacts, fallbackResult, agent, pinPlan, pinDiag, foldedTextOf(input?.messages))
    const out = this._withMechanicalIndex(fallbackResult, input, agent, pinFacts)
    await this._reconcileIfEnabled(agent, out)
    this._recordSummaryShape(input, out, agent, 'official')
    return out
  }

  /**
   * 2026-12-02（I6）：摘要形状留痕——输入字符数 → 摘要字符数。
   * 字符口径（不是 provider token）：用来做**同一口径下的趋势**，不冒充计量。
   * 折叠频率低（一天几次），每次摘要落一行不会刷库。
   * @param {object} input
   * @param {object} result
   * @param {object} agent
   * @param {string} where - 'maid' | 'official'
   */
  _recordSummaryShape(input, result, agent, where) {
    try {
      const inputChars = foldedTextOf(input?.messages).length
      const summaryChars = summaryCharsOf(result)
      if (!summaryChars) return
      const ratio = Number((inputChars / Math.max(1, summaryChars)).toFixed(2))
      this._auditRow({
        op: 'status',
        unit: 'count',
        producer: 'dsh-context-maid',
        summary: '摘要形状（' + where + '）：输入 ' + inputChars + ' → 摘要 ' + summaryChars + ' 字符（' + ratio + '×）',
        detail: JSON.stringify({ kind: 'summary-shape', where, inputChars, summaryChars, ratio }),
      }, agent?.session)
    } catch { /* 计量失败不影响摘要 */ }
  }

  /**
   * MAID-B20 M1（2026-11-13）：可枚举项的机械通道。
   *
   * 动因（本机回放实测）：23 次折叠里，折叠区间内的文件路径只有 **4.7%（中位数）** 留在摘要里，
   * 最差的一次 1,689 个事件、1,085 个路径，摘要只剩 31 个。而 LLM 摘要对重复细节的保留率上限
   * 本身就只有 ~16%（Compact-Bench, arXiv:2610.31710），机械抽取能到 ~79%。
   * 结论不是「摘要写得不好」，是**通道选错了**：路径/命令/编号属于可枚举项，不该由模型去写。
   *
   * 做法：在摘要结果后追加一段「## 索引（机械抽取，非模型生成）」。
   * 纪律：纯追加、不改模型输出；fail-open（抽取失败就原样返回）；落 op=index 审计。
   */
  _withMechanicalIndex(result, input, agent, pinFacts) {
    try {
      const maid = this.maidConfig ?? {}
      if (maid['fold.index.enabled'] === false) return result
      const maxChars = Number(maid['fold.index.maxChars'])
      const region = this._foldRangeOf(agent)   // M4：compactRegion 覆写在调用期间放入
      const out = appendIndexToResult(result, input?.messages, {
        maxChars: Number.isFinite(maxChars) && maxChars > 0 ? maxChars : 3000,
        region,
      })
      const stat = out?.maidIndex
      if (stat) {
        this._auditRow({
          op: 'index',
          unit: 'chars',
          producer: 'dsh-context-maid',
          summary: '机械索引 files=' + stat.files + ' cmds=' + stat.commands + ' ids=' + stat.ids + ' urls=' + stat.urls + '（' + stat.chars + ' 字符）'
            + (region ? ' range ' + region.start + '..' + region.end : ' range —'),
          detail: JSON.stringify({ kind: 'index', ...stat }),
        }, agent?.session)
      }
      // B20 M4 层③（2026-11-14）：探针门禁——折叠后上下文里还剩多少区间事实。
      this._runProbes(out, input?.messages, agent)
      // B20 M3：把这次折叠钉成 CHECKPOINT 工件（三层里的那一页）
      // B20 M4 抽取（2026-11-14）：把摘要正文一起交给工件——8 段模板本身就是结构。
      this._writeCheckpoint(agent, stat, pinFacts, out)
      return out
    } catch {
      return result
    }
  }

  /**
   * C6②（2026-10-05）：摘要模型的切换留痕与基线快照。
   *
   * 动因（C6 原文）：「最大扰动（模型升级/换 provider/摘要模型质量漂移）无观测、无回流」。
   * 此前 maid 每次摘要只写一行 logger（summarize routed to X/Y）——日志一滚就没了，
   * 换了模型之后想回头对齐「换之前的表现」无从下手。这里把切换落成审计行。
   *
   * 边界（诚实声明）：C6 原文要的完整基线是「tool 调用分布 / 纠错次数 / 注入占用均值」，
   * 那些分散在别的插件，maid 取不到，也不该跨插件去抓。此处只落 maid 自己能测的那部分——
   * 切换时刻 + 当时的上下文体量。够回答「什么时候换的、换的瞬间上下文多大」，
   * 不够做完整的 A/B。缺口写在这里，别当成已经做到了。
   * 纪律：fail-open——留痕失败绝不阻断摘要。
   */
  _trackModelSwitch(resolved, agent) {
    try {
      const key = String(resolved.provider) + '/' + String(resolved.model)
      if (this._lastModelKey === key) return
      const prev = this._lastModelKey
      this._lastModelKey = key
      let totalTokens = null
      try { totalTokens = this.ctx?.tokenMeter?.measure?.(agent?.session)?.totalTokens ?? null } catch { /* 测不到就留 null */ }
      this._auditRow({
        op: 'model-switch',
        unit: 'tokens',
        producer: 'dsh-context-maid',
        summary: (prev ? '摘要模型切换 ' + prev + ' → ' + key : '摘要模型基线 ' + key),
        detail: JSON.stringify({ kind: 'model-switch', from: prev || null, to: key, at: new Date().toISOString(), totalTokens }),
      }, agent?.session)
    } catch { /* fail-open */ }
  }

  /**
   * C6 v1（2026-09-09）+ 折叠后约束校验（2026-09-25）：PIN 事实有没有真的进摘要。
   *
   * 此前 PIN 只有「事前注入」这一半：摘要写完没有任何校验，丢没丢全靠猜。
   * 现在补上后半，且把结论做成**三态 + 注入记账**：
   *   - 折叠前的清单摘要：PIN 集合 + 每条约束的稳定标识（sha256，非 LLM）
   *   - 折叠后的可用性：ok / partial / lost / unverifiable / not-injected / no-summary
   *   - injectedFacts vs notInjectedFacts：区分「我们自己没发出去」与「模型丢了」
   * 结果落 audit op=pin（detail 带 status / lostIds / manifestIds），由 /context-maid status 展示。
   * 纪律：fail-open——任何异常只 warn，绝不阻断压缩；fold.verify.enabled=false 时不校验不落行。
   * 边界：只对摘要正文做字面锚点比对，**不读折叠后 session surface**——官方在 append
   * compaction/summary 之后才做 surface replace（compaction-basic lib/index.js:589→:605），
   * maid 的 summarize 钩子在其之前，此时 surface 仍是折叠前状态，读它只会假绿。
   * @param {string[]} facts - 收集到的 PIN 事实（原始文本，非渲染块）
   * @param {{summary?: Array<{type: string, text?: string}>}} result - summarize 返回
   * @param {object} agent
   * @param {{injected?: number, omitted?: number, budget?: number}} [plan] - planPinInstruction 的注入记账
   * @param {object} [diag] - collectPinnedFacts 写的收集诊断（哪条来源解析到、命中几条）
   */
  _verifyPinAnchors(facts, result, agent, plan, diag, sourceText) {
    try {
      if (this.maidConfig?.['fold.verify.enabled'] === false) return
      const list = Array.isArray(facts) ? facts : []
      if (list.length === 0) {
        // 2026-11-13（真实折叠 #534 暴露）：以前这里直接 return——「一条 PIN 都没收上来」
        // 在审计里完全不可见。那次 ACP 有 1091 条 pin-eligible observation，偏偏 acp 服务
        // 没解析到（pinner 只有 ctx.get 一路），于是六周来第一次「有 fold、没有 pin」，
        // 而且没有一行日志、没有一行审计。
        // 现在留痕，并把解析路径写进 detail——「我们没发出去」和「模型丢了」必须分得开。
        // audit 的 detail 在落盘时截到 500 字符——超限会写出半截 JSON，
        // 而 /context-maid status 的分布依赖它可解析（B12 的老教训）。先压长度。
        const brief = describePinDiag(diag)
        let payload = { kind: 'pin-nofacts', diag: diag ?? {} }
        let detailStr = JSON.stringify(payload)
        if (detailStr.length > 480) {
          payload = { kind: 'pin-nofacts', brief: brief.slice(0, 420) }
          detailStr = JSON.stringify(payload)
        }
        this._auditRow({
          op: 'pin',
          producer: 'dsh-context-maid',
          unit: 'count',
          summary: '折叠后约束校验：未收集到 PIN 事实（' + brief + '）',
          detail: detailStr,
        }, agent?.session)
        return
      }
      // 折叠前的清单摘要（确定性；注入记账来自 planPinInstruction，缺省视为全部注入）
      const injected = Number.isInteger(plan?.injected) ? plan.injected : list.length
      const manifest = buildConstraintManifest(list, { injected, budget: plan?.budget })
      const blocks = Array.isArray(result?.summary) ? result.summary : []
      const summaryText = blocks.map((b) => (b && typeof b.text === 'string' ? b.text : ''))
        .join(String.fromCharCode(10))
      const v = verifyFoldConstraints(manifest, summaryText, { sourceText })
      const checked = v.checked
      const pct = (x) => (x === null || x === undefined ? '—' : Math.round(x * 100) + '%')
      const verifiableRatio = manifest.injected > 0 ? manifest.verifiableFacts / manifest.injected : null
      // MAID-B12（2026-09-21）口径不能丢：可校验率与命中率必须同时出现，
      // 「没得验」不许被读成「验过了没丢」。
      const verifyText = '可校验 ' + manifest.verifiableFacts + '/' + manifest.injected
        + '（' + pct(verifiableRatio) + '）'
      const hitText = checked > 0
        ? '命中 ' + v.hits + '/' + checked + '（' + pct(v.ratio) + '）'
        : '命中 —（无可校验锚点）'
      // 只对两个硬信号告警（完全丢失 / 从未注入）。partial 只入审计——
      // 实测 partial 占比过半，每次 fold 都 warn 会变成噪声墙，反而没人看。
      if (v.status === 'lost') {
        this.ctx.logger?.warn?.('[context-maid] 折叠后约束完全丢失 0/' + checked + '：'
          + v.missed.join(', ') + '（本次摘要未携带任何可校验锚点）')
      } else if (v.status === 'not-injected') {
        this.ctx.logger?.warn?.('[context-maid] PIN 一条都没发出去（' + list.length
          + ' 条约束；PIN 预算 ' + (manifest.budget === null ? '—' : manifest.budget)
          + ' chars）——这是路径问题，不是模型丢失')
      }
      // audit 把 detail 截到 500 字符，而锚点/标识列表是变长的：
      // 超限会写出**半截 JSON**，而 /context-maid status 的分布正依赖它可解析（B12）。
      // 故先压长度再落盘；计数是独立标量字段，裁剪数组不影响口径。
      const pinDetail = {
        status: v.status,
        hits: v.hits,
        total: checked,
        checked,
        ratio: v.ratio,
        collectedFacts: list.length,
        injectedFacts: manifest.injected,
        notInjectedFacts: manifest.omitted,
        factsCount: list.length,
        verifiableFacts: manifest.verifiableFacts,
        verifiableRatio,
        budget: manifest.budget,
        manifestIdCount: manifest.idCount,
        manifestIds: manifest.ids.map((x) => x.id),
        anchors: manifest.anchors,
        missed: v.missed,
        lostIds: v.lostIds,
        // MAID-B24：不在折叠区间里的锚点单列，避免把「没折到」读成「模型丢了」
        outOfRangeCount: v.outOfRangeCount ?? 0,
        outOfRange: v.outOfRange ?? [],
        ...(v.reason ? { reason: v.reason } : {}),
      }
      const shrinkKeys = ['anchors', 'missed', 'lostIds', 'manifestIds', 'outOfRange']
      while (JSON.stringify(pinDetail).length > 480) {
        let target = null
        for (const k of shrinkKeys) {
          const arr = pinDetail[k]
          if (Array.isArray(arr) && arr.length > 1 && (target === null || arr.length > pinDetail[target].length)) target = k
        }
        if (target === null) break
        pinDetail[target] = pinDetail[target].slice(0, -1)
      }
      this._auditRow({
        op: 'pin',
        producer: 'dsh-context-maid',
        unit: 'chars',
        summary: '折叠后约束校验：' + (FOLD_VERIFY_LABEL[v.status] ?? v.status)
          + ' · ' + verifyText + ' · ' + hitText
          + (manifest.omitted > 0
            ? '；未注入 ' + manifest.omitted + ' 条（PIN 预算 '
              + (manifest.budget === null ? '—' : manifest.budget) + ' 截断，非模型丢失）'
            : '')
          + (manifest.unverifiableFacts > 0
            ? '；' + manifest.unverifiableFacts + ' 条事实无字面锚点（不可校验）'
            : '')
          + ((v.outOfRangeCount ?? 0) > 0
            ? '；' + v.outOfRangeCount + ' 个锚点不在折叠区间内（未折到，不计入命中率）'
            : ''),
        detail: JSON.stringify(pinDetail),
      }, agent?.session)
    } catch (err) {
      this.ctx.logger?.warn?.('[context-maid] pin anchor verify failed: '
        + (err instanceof Error ? err.message : String(err)))
    }
  }

  /**
   * M10（2026-10-26，取自 W 机未合并分支）：增量折叠——只压「最后一个 checkpoint 之后的增量」。
   *
   * 官方路径是「保留尾部 retainTokens、其余全压」，上次的 checkpoint 在头部，
   * 于是每轮都被重压一次，早期内容按 ρ^k 复合衰减（本机 retainRatio 0.16）。
   * 这里把区间换成增量段，已折叠的摘要原样留着；每份内容一生只折一次。
   *
   * 返回状态而不是裸 null，是因为三种「没压」的处理不同：
   *   - no-checkpoint：还没折叠过 → 交给官方从头压（第一次本来就该这样）
   *   - not-enough / below-gate / below-floor：增量不够 → **本轮不压**，
   *     不能回落官方（那会把全历史重压一遍，正是要避免的事）
   *   - error / no-target / no-window：拿不到判据 → 交给官方兜底
   *
   * 合并到 A 主线时的两处偏离（2026-11-13）：meter 走 getTokenMeter、llm 走 ctx.get 优先——
   * 属性访问在这种 ctx 上会抛 "cannot get property tokenMeter without inject"，
   * 抛出去就等于增量折叠永远停在 no-meter / no-window（B23 的教训：服务解析要走同一条链）。
   *
   * @param {object} agent
   * @param {AbortSignal} [signal]
   * @returns {Promise<{status: string, result?: object, range?: object, measurement?: object}>}
   */
  async tryIncrementalFold(agent, signal) {
    const maid = this.maidConfig ?? {}
    const session = agent?.session
    if (!session) return { status: 'no-session' }
    const meter = getTokenMeter(this.ctx)
    if (!meter?.measure) return { status: 'no-meter' }
    const target = typeof session.requestHeader === 'function' ? session.requestHeader()?.config : undefined
    if (!target?.provider || !target?.model) return { status: 'no-target' }
    let window = NaN
    try {
      const llm = this.ctx.get?.('llm') ?? this.ctx.llm
      const info = await llm.resolveModelInfo(target.provider, target.model, signal)
      window = Number(info?.context?.contextWindow)
    } catch {
      return { status: 'no-window' }
    }
    if (!Number.isFinite(window) || window <= 0) return { status: 'no-window' }

    const measurement = meter.measure(session)
    const retainRatio = Number(maid['fold.retainRatio'] ?? 0.16)
    // 用 window*ratio（比官方的 messageBudget*ratio 留得更多）——保留区偏大只会让区间更小，偏安全
    const retainTokens = Math.floor(window * (Number.isFinite(retainRatio) ? retainRatio : 0.16))
    const range = selectIncrementalRange(session, measurement, retainTokens)
    if (!range) {
      return { status: findLastCheckpointIndex(session) >= 0 ? 'not-enough' : 'no-checkpoint' }
    }
    const floorRatio = Number(maid['fold.incrementalFloorRatio'] ?? 0.45)
    if (Number(measurement.totalTokens) < floorRatio * window) return { status: 'below-floor' }
    const gate = Number(maid['fold.growthTokens'] ?? 20000)
    if (range.incrementTokens < gate) return { status: 'below-gate' }

    const result = await this.compactRegion(range.start, range.end, agent, signal)
    return { status: 'compacted', result, range, measurement }
  }

  /**
   * M5 覆写官方自动入口：先 runPreCleanup（eventSlim 增量瘦身），再走官方逻辑。
   * agent/pre-step 动态派发 → maid 覆写即成为每次 step 的入口；官方
   * pressure/overflow 触发与折叠事务语义全部保留在 super。
   * @param {object} agent - Agent
   * @param {'pressure'|'context-overflow'} trigger - 官方触发类型
   * @param {AbortSignal} signal
   */
  async compactIfNeeded(agent, trigger, signal) {
    // C3（2026-10-05）：压缩迟滞。刚压过就不再压，抑制阈值附近的抖动。
    // 默认 cooldownMs=0 → 本分支不生效，行为与改动前逐字一致。
    // context-overflow 豁免——那是硬约束，跳过会把 turn 撑崩（宁可多压一次）。
    const cooldownMs = Number(this.maidConfig?.['trigger.cooldownMs'] ?? 0)
    if (cooldownMs > 0 && trigger !== 'context-overflow' && this._lastCompactAt !== null) {
      const elapsed = Date.now() - this._lastCompactAt
      if (elapsed < cooldownMs) {
        this._trace('compactIfNeeded(' + trigger + ') → skip (C3 cooldown '
          + Math.round(elapsed / 1000) + 's / ' + Math.round(cooldownMs / 1000) + 's)')
        return null
      }
    }
    // I3（2026-12-02）：阶段门——刚有工具失败时先别压。默认关（trigger.stageGate=false）。
    if (trigger === 'pressure' && this.maidConfig?.['trigger.stageGate'] === true) {
      const lookback = Number(this.maidConfig['trigger.stageGateLookback']) || 6
      const failed = findRecentToolFailure(agent?.session?.surface?.nodes,
        (seq) => agent.session.eventAt(seq), lookback)
      if (failed) {
        this._trace('compactIfNeeded(' + trigger + ') → skip (I3 stage gate, failed tool seq ' + failed.seq + ')')
        this._auditRow({
          op: 'status',
          unit: 'count',
          producer: 'dsh-context-maid',
          summary: '阶段门：最近 ' + lookback + ' 个节点里有工具失败（' + failed.tool + ' seq ' + failed.seq + '），本次跳过',
          detail: JSON.stringify({ kind: 'stage-gate', seq: failed.seq, tool: failed.tool, lookback }),
        }, agent?.session)
        return null
      }
    }
    try {
      await this.runPreCleanup(agent)
    } catch (err) {
      this.ctx?.logger?.warn?.('[context-maid] runPreCleanup failed: '
        + (err instanceof Error ? err.message : String(err)))
    }
    // 诊断（2026-09-18）：官方路径抛错时，pre-step 处理器只 warn 到宿主日志——外部看不见。
    // debug=true 时把「注入是否可用 / 测得多大 / 抛了什么」写进 <auditDir>/maid-trace.log。
    this._probePressure(agent, trigger)
    // B19 R2（2026-11-13）：阈值内沉默也要留痕——先打心跳，再决定折不折。
    this._maybeHeartbeat(agent, trigger)
    // B20 M5：折叠前的计量，折叠完拿来算收益（测不到就是 null，不猜）
    const beforeTokens = this._measureTokens(agent)
    // M10（2026-10-26）：增量折叠——先试「只压 checkpoint 之后的增量」。
    // 只在 pressure 尝试；context-overflow 是硬约束，强制走官方（哪怕要把全历史压掉）。
    if (trigger === 'pressure' && this.maidConfig?.['fold.incremental'] === true) {
      try {
        const outcome = await this.tryIncrementalFold(agent, signal)
        if (outcome.status === 'compacted') {
          this._lastCompactAt = Date.now()
          const r = outcome.range
          this._trace('compactIfNeeded(' + trigger + ') → incremental fold idx['
            + r.startIdx + '..' + r.endIdx + '] +' + r.incrementTokens + 'tok')
          this._auditRow({
            op: 'fold',
            unit: 'estTokens',
            producer: 'dsh-context-maid',
            summary: '增量折叠（M10）：只压 checkpoint 之后的增量',
            detail: JSON.stringify({
              mode: 'incremental',
              startIdx: r.startIdx,
              endIdx: r.endIdx,
              incrementTokens: r.incrementTokens,
              totalTokens: outcome.measurement?.totalTokens ?? null,
            }),
          }, agent.session)
          this._auditFoldGain(agent, outcome.measurement?.totalTokens ?? beforeTokens)
          return outcome.result
        }
        if (outcome.status === 'not-enough' || outcome.status === 'below-gate' || outcome.status === 'below-floor') {
          // 有 checkpoint 但增量不够——本轮不压。**不能回落官方**：
          // 官方会保留尾部、把含 checkpoint 的头部全部重压，正是要避开的复合衰减。
          this._trace('compactIfNeeded(' + trigger + ') → skip（M10 ' + outcome.status + '）')
          return null
        }
        this._trace('compactIfNeeded(' + trigger + ') → M10 ' + outcome.status + '，回落官方路径')
      } catch (err) {
        this.ctx?.logger?.warn?.('[context-maid] incremental fold failed, fallback to official: '
          + (err instanceof Error ? err.message : String(err)))
      }
    }
    try {
      const res = await super.compactIfNeeded(agent, trigger, signal)
      // C3：只有**真的压了**才计时（返回 null = 未达阈值，不该占用冷却窗口）
      if (res) {
        this._lastCompactAt = Date.now()
        this._auditFoldGain(agent, beforeTokens)
      }
      this._trace('compactIfNeeded(' + trigger + ') → '
        + (res ? 'compacted ' + JSON.stringify(res.shadowedRange ?? null) : 'null（未达阈值或无范围）'))
      return res
    } catch (err) {
      this._trace('compactIfNeeded(' + trigger + ') THREW: ' + (err?.stack ?? err))
      throw err
    }
  }

  /** 智能路由解析器注册表（外部插件接入点）——见 constructor _resolvers */

  /**
   * 注册摘要目标解析器。解析器签名：
   *   async (agent, defaultTarget) => { provider, model } | null | undefined
   * 返回 null/undefined = 不决策（继续 maid Config → 官方回落）。
   * @param {(agent: object, defaultTarget: object) => Promise<object|null|undefined>|object|null|undefined} fn
   * @returns {() => void} 注销函数
   */
  registerSummarizationResolver(fn) {
    if (typeof fn !== 'function') throw new TypeError('registerSummarizationResolver: fn must be a function')
    this._resolvers.push(fn)
    return () => { this._resolvers = this._resolvers.filter((f) => f !== fn) }
  }

  /** 依次询问注册的 resolver；全不决策返回 maid Config 显式目标或 null。 */
  async resolveSummarizationTarget(agent, defaultTarget) {
    for (const fn of this._resolvers) {
      try {
        const out = await fn(agent, defaultTarget)
        if (out && typeof out.provider === 'string' && out.provider && typeof out.model === 'string' && out.model) {
          return { provider: out.provider, model: out.model }
        }
      } catch (err) {
        this.ctx.logger?.warn?.('[context-maid] summarization resolver error: '
          + (err instanceof Error ? err.message : String(err)))
      }
    }
    if (defaultTarget && defaultTarget.provider && defaultTarget.model) return defaultTarget
    return null
  }

  /** 诊断统计（status 命令展示）：compactIfNeeded/runPreCleanup 被调次数与最近结果 */
  cleanupStats() {
    return {
      ticks: this._cleanupTicks,
      lastAt: this._cleanupLastAt,
      lastResult: this._cleanupLastResult,
    }
  }
}

export default MaidCompactionEngine
