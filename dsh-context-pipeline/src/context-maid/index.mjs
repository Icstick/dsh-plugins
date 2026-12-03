// dsh-context-maid — function plugin entry。
//
// 自动上下文策展：五级内容分级（PIN/KEEP/SLIM/SWEEP/FOLD）→ 清理主战场
// （tool 输出瘦身 + 无效日志清理）→ 钉扎保护（工作流/记忆/用户重点）→ 先归档后压缩。
// 设计文档：docs/dsh-context-maid-design.md（v0.2，2026-09-03 用户拍板）
//
// M1：引擎接管（阈值映射）+ 审计库 + /context-maid 命令。
//   装配注意：maid 继承 BasicCompactionEngine 并作为 ctx.compaction 提供者时，
//   宿主 profile 必须 disable 官方 compaction-basic（同 key 只能一个提供者）。

import z from '@deepseek-ai/schemastery'
import path from 'node:path'
import os from 'node:os'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import { ToolResultPruner } from '@deepseek-ai/dsh-compaction-tool-result-pruner'
import { MaidCompactionEngine } from './engine.mjs'
import { checkMaidContract, planRegistration } from './contract.mjs'
import { openMaidAudit } from './audit.mjs'
import { registerMaidCommands } from './commands.mjs'
import { MaidSlimmer } from './slimmer.mjs'
import { registerArchiver } from './archiver.mjs'
import { registerDerefTracker } from './deref.mjs'
import { markLoad } from './load-mark.mjs'

export const name = 'context-maid'
// 注入声明（2026-09-18 定论·更正）：对「loader 装载的行」，模块级 export 的 inject
// **不生效** —— loader 建 fiber 注入表用的是 entry.options.inject
// （cordis-plugin-loader/lib/index.js:548）。真正生效的声明在 cordis.patch.yml 的行上：
//     inject: [llm, tokenMeter, sessions]
// 下面这行只是给 ctx.plugin(mod) 这类程序化装载留的声明，保留但不承担 loader 行。
export const inject = ['llm', 'tokenMeter', 'sessions']

export const Config = z.object({
  enabled: z.boolean().default(true),
  // —— 触发（M1：userRatio 映射官方 thresholdRatio）——
  'trigger.userRatio': z.number().step(0.01).min(0.05).max(0.95).default(0.4),
  // C3（2026-10-05）：压缩迟滞/冷却。0 = 关闭（默认，保持原行为）。
  // 一次 FOLD 是重操作（要调 LLM 出摘要），阈值附近的抖动会让它反复触发；
  // 设为正值后，距上次**成功压缩**不足该毫秒数的 pressure 触发会被静默跳过。
  // context-overflow 永远豁免（那是硬约束，跳过会把 turn 撑崩）。
  'trigger.cooldownMs': z.number().step(1000).min(0).default(0),
  // M5（0.3.0）：eventSlim = 落地即瘦身——step 边界对新增超预算 tool/result 增量瘦身（默认开；阈值见 slim.*）
  'trigger.eventSlim': z.boolean().default(true),
  // I3（2026-12-02）：阶段门——pressure 触发时，若最近 lookback 个节点里有失败的 tool/result，
  // 这次先不压（让模型在原文上复盘）。默认关：改生产触发时机的开关不默认启用；
  // context-overflow 永远豁免（硬约束）。
  'trigger.stageGate': z.boolean().default(false),
  'trigger.stageGateLookback': z.number().step(1).min(2).max(30).default(6),
  // —— 瘦身（M2）——
  // B20 M7（2026-11-14）：全表面窗口瘦身——最近 N 条完整、更老的整条 stub（一行回取指针）。
  // 默认关：它改的是「处置语义」（不保留头尾，只留入口），不能默认替换 M5 的行为。
  'slim.window': z.boolean().default(false),
  'slim.keepRecent': z.number().step(1).min(0).max(20).default(3),
  'slim.thresholdChars': z.number().step(1).min(100).default(30000), // 2026-09-09 调高：4000(≈1k tokens) 对信息摄取工作流过低（模型不见 >4k 输出中部全文）；30k≈7.5k tokens 覆盖单页网页/单文件
  'slim.tailChars': z.number().step(1).min(0).default(800),
  'slim.headChars': z.number().step(1).min(0).default(800),
  // —— 清理（M2）——
  'sweep.enabled': z.boolean().default(false),
  'sweep.aggressive': z.boolean().default(false), // 未接线（2026-09-07 审计 P0-2）：sweeper.mjs 只产建议区间，无执行器/调用方；保留意见：是否加审批门待用户后续定
  // —— 压缩 ——
  'fold.retainRatio': z.number().step(0.01).min(0.01).max(0.9).default(0.16),
  // 折叠后「不可丢约束」校验（2026-09-25）：折叠前记清单摘要（PIN 集 + 稳定标识），
  // 折叠后校验约束是否仍可用，三态结论（ok/partial/lost）落审计 op=pin。
  // **默认只告警不阻塞**——本仓「审计 first」，校验结论不改写折叠行为。
  // 刻意不提供「阻断折叠」开关：软保护本就不可靠，把校验变成硬门会制造新的失败面。
  'fold.verify.enabled': z.boolean().default(true),
  // M10（2026-10-26）：增量折叠——只压最后一个 checkpoint 之后的增量，已折叠的摘要不再重压。
  // **默认关**（与 C3 cooldown 同纪律：改动生产压缩区间的机制不默认启用）。
  // 置 true = 走增量路径；false = 逐字回到官方「保留尾部、其余全压」。
  // 注意：只在 pressure 触发时生效；context-overflow 强制走官方（硬约束）。
  'fold.incremental': z.boolean().default(false),
  // 增量门：增量不足这么多 token 就不折（一次折叠要调一次 LLM，太小不划算）。
  // billion-context 的对应值是 50K 门 / 22.5K 有效下限；我们默认 20K 保守起步。
  'fold.growthTokens': z.number().step(1000).min(1000).default(20000),
  // 窗口下限比例：总上下文不到 窗口×该比例 时不折（避免「还很空就压」）。
  'fold.incrementalFloorRatio': z.number().step(0.01).min(0.1).max(0.95).default(0.45),
  // B19 R2（2026-11-13）：心跳——「阈值没到所以没折」必须可见（op=heartbeat）。
  // 只写审计、不改行为；30 分钟一条足够，别把审计库刷成流水账。
  'heartbeat.enabled': z.boolean().default(true),
  'heartbeat.everyMs': z.number().step(60000).min(60000).default(1800000),
  // B20 M5（2026-11-13）：折叠收益护栏。收益 = (折叠前-折叠后)/折叠前；
  // 低于 minGainRatio 记 WARN，连续 thrashingRuns 次升级成 error（不抛错，见 guard.mjs 头注）。
  'fold.minGainRatio': z.number().step(0.01).min(0).max(0.5).default(0.05),
  'fold.thrashingRuns': z.number().step(1).min(1).max(10).default(2),
  // B20 M3（2026-11-13）：检查点工件——每次折叠落一份人读 md（machine 侧走审计 + ACP）。
  // 三层里的 hot/index/cold 都在别处，这里补的是把它们钉在一起的那一页。
  'checkpoint.enabled': z.boolean().default(true),
  'checkpoint.dir': z.string().default(''), // 空 → <auditDir>/checkpoints
  // B20 M4 层②（2026-11-14）：语义对账——默认关。judge 必须与摘要模型不同。
  'reconcile.enabled': z.boolean().default(false),
  'reconcile.provider': z.string().default(''),
  'reconcile.model': z.string().default(''),
  'reconcile.maxItems': z.number().step(1).min(1).max(24).default(12),
  // B20 M4 层③（2026-11-14）：探针门禁——折叠前从区间生成唯一答案问题，折叠后拿摘要正文作答。
  // 确定性检索、零模型成本；产出 passRate 是 M6「探针通过率」的原料。
  'probe.enabled': z.boolean().default(true),
  'probe.maxPerKind': z.number().step(1).min(1).max(12).default(6),
  'probe.maxTotal': z.number().step(1).min(1).max(48).default(24),
  // MAID-B20 M1（2026-11-13）：可枚举项的机械通道。实测折叠后路径保留率中位数 4.7%，
  // 因为路径/命令/编号被交给生成式摘要了。这里把它们改成机械抽取、追加在摘要之后。
  // 预算单位是字符；超出时按「出现次数多的文件优先」截断并标注省略数。
  'fold.index.enabled': z.boolean().default(true),
  'fold.index.maxChars': z.number().step(100).min(200).default(3000),
  // —— 钉扎（M3）——
  'pin.enabled': z.boolean().default(true),
  'pin.extra': z.array(z.string()).default([]), // 用户显式钉扎清单（如 ['必须用 pnpm']）
  // —— 归档（M3）——
  'archive.enabled': z.boolean().default(true),
  // —— 摘要模型（用户 2026-09-03：可配便宜/本地模型 + 智能路由端点）——
  'summarization.provider': z.string().default(''),
  'summarization.model': z.string().default(''),
  // M9（2026-10-26）：压缩准则（doctrine）注入摘要指令，默认开。
  // 关掉 = 逐字回到官方 8 段模板（代码与行为分离，可单独回滚）。
  // 只影响 maid 自持的摘要调用；官方回落路径（super.summarize）不受影响。
  'doctrine.enabled': z.boolean().default(true),
  // —— maid 自身 ——
  auditDir: z.string().default(''), // 空 → $DSH_HOME/context-maid（与 ACP ledger 同层）
  // B20 M2 剩余（2026-11-16）：deref 记账——折叠后写进摘要的区间指针，到底有没有被模型回取过。
  // 只写审计（op=deref），不改任何行为；默认开（开销 = 每条 assistant/message 扫一遍 block 列表）。
  'deref.enabled': z.boolean().default(true),
  debug: z.boolean().default(false),
})

export function apply(ctx, config = {}) {
  // —— 装配纪律（cordis Service 同 key 只能一个提供者）——
  //   ctx.compaction：maid 继承 BasicCompactionEngine 注册；若宿主未 disable 官方
  //     compaction-basic，官方已先注册 → cordis 抛 "service has been registered"。
  //     防呆：检测到占用 → warn 并跳过引擎接管（其余模块仍运行）；文档要求
  //     profile patch 加 `- id: compaction-basic\n  disabled: true`（同 tool-result-pruner）。
  // 审计库先开（B19 R3：契约降级必须在装配期就能留痕，不能等命令注册完）
  const auditDir = config.auditDir || path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'context-maid')
  const audit = openMaidAudit(auditDir)

  // B20 收尾（2026-11-20）：装配打点。有这行 = apply 进来了；没有 = 模块解析阶段就挂了。
  // 与 audit 的 status/degraded 行互补：那条要契约检查过了才写，这条一进来就写。
  markLoad(auditDir, { entry: 'context-maid', enabled: config.enabled !== false })

  // B19 R3（2026-11-13）：装配前先验官方包的形状。
  // 失败语义 = fail-degraded：拒绝接管那一层，另一层照常，并且**降级本身可见**。
  const contract = checkMaidContract({ engine: BasicCompactionEngine, pruner: ToolResultPruner })
  const plan = planRegistration(contract)
  const degraded = plan.degraded
  for (const l of degraded) {
    ctx.logger?.error?.('[context-maid] 契约指纹不通过：' + l.layer + ' 缺 ' + l.missing.join(', ')
      + '——拒绝接管该层（另一层照常运行）')
  }
  const engineBlocked = plan.engineBlocked
  const prunerBlocked = plan.prunerBlocked
  if (degraded.length > 0) {
    try {
      audit.append({
        op: 'status',
        unit: 'count',
        producer: 'dsh-context-maid',
        summary: '降级：' + degraded.map((l) => l.layer + ' 缺 ' + (l.missing.join('/') || '—')).join('；'),
        detail: JSON.stringify({ kind: 'degraded', layers: degraded }),
        sessionId: '',
      })
    } catch { /* 审计失败不阻断装配 */ }
  }

  let engine = null
  if (!engineBlocked) try {
    const existing = typeof ctx.get === 'function' ? ctx.get('compaction') : undefined
    if (existing) {
      ctx.logger?.warn?.('[context-maid] ctx.compaction 已被 ' + (existing?.constructor?.name ?? '其他实现')
        + ' 占用——maid 未接管。请在 profile patch disable 官方 compaction-basic 后重启（见 README）')
    } else {
      engine = new MaidCompactionEngine(ctx, config)
      ctx.logger?.info?.('[context-maid] MaidCompactionEngine 已注册为 ctx.compaction')
    }
  } catch (e) {
    const msg = e?.message ?? String(e)
    ctx.logger?.warn?.('[context-maid] 引擎接管失败（' + msg + '）——继续旁路模式')
    // 2026-12-02（C 机实证）：构造失败时 super(ctx) 已经把 ctx.compaction 注册成半初始化对象，
    // 自动压缩静默停摆、/compact 却还能调到它并炸在官方 summarize 里。这条必须落审计——
    // 此时 engine 为 null，engine.maidAudit 还没挂上，所以直接写 apply 作用域的 audit。
    try {
      audit.append({
        op: 'status',
        unit: 'count',
        producer: 'dsh-context-maid',
        summary: '引擎接管失败：' + msg,
        detail: JSON.stringify({
          kind: 'engine-fail',
          error: msg,
          stack: e instanceof Error ? String(e.stack).split(String.fromCharCode(10)).slice(0, 5).join(' | ') : '',
        }),
        sessionId: '',
      })
    } catch { /* 审计失败不阻断装配 */ }
  }

  // MaidSlimmer 注册为 ctx.toolResultPruner（M2；同样要求宿主 disable 官方 tool-result-pruner）
  let slimmer = null
  if (!prunerBlocked) try {
    const existing = typeof ctx.get === 'function' ? ctx.get('toolResultPruner') : undefined
    if (existing) {
      ctx.logger?.warn?.('[context-maid] ctx.toolResultPruner 已被占用——maid 瘦身器未接管（如需 maid 瘦身请 disable 官方 tool-result-pruner）')
    } else {
      slimmer = new MaidSlimmer(ctx, config)
      ctx.logger?.info?.('[context-maid] MaidSlimmer 已注册为 ctx.toolResultPruner')
    }
  } catch (e) {
    ctx.logger?.warn?.('[context-maid] 瘦身器注册失败（' + (e?.message ?? e) + '）')
  }

  // 命令 + 装配自述
  if (engine) {
    engine.maidAudit = audit // M5：engine 前置清理（eventSlim/sweep）审计通道（engine 构造早于 audit，运行时挂接）
    engine.maidAuditDir = auditDir // 诊断日志（debug=true）与审计同目录
  }

  // M3：归档——消费 compaction/summary → ACP ledger（摘要即证据；ACP 可选，离线跳过）
  registerArchiver(ctx, { enabled: config['archive.enabled'] !== false, audit })

  // B20 M2 剩余（2026-11-16）：deref 记账——指针是不是装饰，靠这一行数字回答。
  // 只留痕：记账失败不阻断会话（内部 try/catch）；关掉它不影响折叠与瘦身。
  registerDerefTracker(ctx, {
    enabled: config['deref.enabled'] !== false,
    audit,
    recentFolds: (sid) => (typeof audit.recentFolds === 'function' ? audit.recentFolds(sid, 10) : []),
  })

  registerMaidCommands(ctx, {
    config,
    audit,
    getCompaction: () => { try { return ctx.get('compaction') } catch { return undefined } },
    // B19 R3：装配期的契约结论交给 status 展示——「降级」不能只活在启动日志里
    getContract: () => ({ ok: contract.ok, layers: contract.layers }),
  })

  ctx.logger?.info?.('[context-maid] loaded; userRatio=' + config['trigger.userRatio']
    + ' enabled=' + (config.enabled !== false)
    + ' engine=' + (engine ? 'maid' : '旁路') + ' slimmer=' + (slimmer ? 'maid' : '官方/无')
    + ' eventSlim=' + (config['trigger.eventSlim'] !== false)
    + (contract.ok ? '' : ' DEGRADED(' + degraded.map((l) => l.layer).join(',') + ')'))

  ctx.effect(() => () => {
    try { audit.close() } catch {}
  })
}

export default { name, Config, apply }
