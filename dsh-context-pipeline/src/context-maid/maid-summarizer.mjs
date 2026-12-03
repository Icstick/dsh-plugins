// src/maid-summarizer.mjs — M4：知识感知/智能路由摘要调用。
//
// 官方 summarizeWithLlm 在 npm 发布物中不可达（仅在 workspace 源码），
// 因此 maid 复刻其调用语义（同 prompt / 同 BlockAssembler / 同 finish 检查），
// 但目标解析走 maid 的智能路由链：
//   1. 注册的 resolver（外部智能路由插件可 registerSummarizationResolver 接入）
//   2. → maid Config 显式 summarization.provider/model
//   3. → 最近路由的对话模型（官方回落）
// 复刻自 @deepseek-ai/dsh-compaction-basic src/summarizer.ts（0.1.2-alpha.1），
// 同步注意：若官方更新指令模板，此处需跟随。

import { contentHasImage, createUserMessage, BlockAssembler, LlmError } from '@deepseek-ai/dsh-llm'

/** 官方摘要指令（同步自 compaction-basic/summarizer.ts） */
export const COMPACTION_INSTRUCTION = [
  'You are now acting as a compaction engine for this AI coding assistant. Condense the conversation ABOVE into a structured checkpoint that lets another model resume the work with no loss of essential context.',
  '',
  'Output EXACTLY the Markdown structure below: keep every section, in order. Use terse bullets, not prose paragraphs. Write "(none)" for an empty section — never drop a section.',
  '',
  '## Primary Request and Intent',
  "- [the user's original and evolving goals; quote verbatim where the exact wording matters]",
  '',
  '## Key Technical Concepts',
  '- [technologies, frameworks, patterns, and conventions in play]',
  '',
  '## Files and Code',
  '- [exact path: why it matters, key changes or snippets]',
  '',
  '## Errors and Fixes',
  '- [error: how it was resolved, plus any related user feedback]',
  '',
  '## Pending Jobs',
  '- [explicitly requested work not yet completed]',
  '',
  '## Current Work',
  '- [precisely what was in progress at this checkpoint]',
  '',
  '## Next Step',
  '- [the single next action, directly in line with the most recent request, or "(none)"]',
  '',
  '## Critical Context',
  '- [decisions and their rationale, constraints, user preferences, open questions, data needed to continue]',
  '',
  'Rules:',
  '- Write concise English engineering prose. Preserve exact file paths, commands, error strings, identifiers, numeric values, function signatures, and syntax fragments.',
  '- Capture user feedback and explicit instructions faithfully, especially corrections.',
  '- Do NOT mention this summarization request or that the context was compacted.',
  '- Output only the checkpoint text: do not call any tool or take any other action.',
  '- If the conversation already contains a <compacted-summary> block, it is a PRIOR checkpoint. Do not copy it forward verbatim: preserve still-true facts, drop stale ones, and merge newer information into a single consolidated summary under the same structure.',
].join('\n')


/**
 * M9（2026-10-26）：压缩准则（doctrine）——补官方指令里最薄的那一段：取舍判据。
 *
 * 来源：billion-context 的 §4 Compression Doctrine。这里**只取判断规则**，
 * 不取它的架构（增量折叠、块级恢复是 M10 的事）。
 *
 * 为什么放在摘要指令里、而不是主上下文：
 *  - 摘要调用是独立的 LLM 调用，指令只活这一次；主上下文一行都不会多。
 *    billion-context 那种「压缩时注入、压完撤掉」，在摘要调用里天然成立。
 *  - 官方 COMPACTION_INSTRUCTION 规定了**输出结构**（8 段），缺的是**取舍**：
 *    什么该逐字留、什么该丢、预算紧时先保什么。
 *
 * 与官方 Rules 的关系：叠加，不替换——那条「旧的 <compacted-summary> 不要照抄」
 * 继续生效。
 */
export const COMPRESSION_DOCTRINE = [
  'Compression doctrine (applies on top of the rules above):',
  '',
  '- The only criterion is need — not age, not size. Keep content only if the next task step still needs it. "Old" is not a reason to drop; "small" is not a reason to keep.',
  '- Both failure modes are real: over-compression destroys detail needed later; under-compression keeps dead weight. Balance them — do not minimize length.',
  "- ALWAYS KEEP verbatim: exact file paths with line numbers; function and type signatures; exact error strings and exit codes; decisions together with their rationale; exact values (versions, thresholds, IDs, hashes); the user's original constraints and every explicit correction they made.",
  '- DROP: verbose logs once the result has been extracted; duplicate reads of the same file or URL; failed explorations — keep the lesson, not the journey; step-by-step reasoning that led to a conclusion you are already stating.',
  '- When the budget is tight, rank: goal > decisions and rationale > artifacts produced > conclusions > lessons learned.',
  '- Write for the model that will pick this work up, not for a reader browsing history: state what is true now and what to do next, not a narration of what happened.',
  // 2026-11-14：官方模板里 decisions 其实住在 Critical Context 段（原文说该段装
  // "decisions and their rationale, constraints, user preferences, open questions"）。
  // 不加标注就只能整段当成「约束」，于是工件的「决策」永远空、「约束」被污染。
  '- In "Critical Context", tag each bullet so it can be routed mechanically: [decision] for a choice already made together with its rationale, [constraint] for a rule that must keep holding, [preference] for how the user wants things done. An untagged bullet is treated as a constraint.',
].join('\n')

/** finish 非 stop → 抛错（对齐官方 fail-closed） */
function finishError(finish) {
  if (!finish) return undefined
  switch (finish.kind) {
    case 'error':
    case 'aborted': {
      const error = new Error(finish.failure?.message ?? 'summarization failed')
      error.code = finish.failure?.code
      return error
    }
    case 'max-tokens': {
      const error = new Error('summarization truncated at the token cap (incomplete checkpoint)')
      error.code = 'MAX_TOKENS'
      return error
    }
    default:
      return undefined
  }
}

/**
 * M9：组装本次摘要调用的指令文本。
 * doctrine 默认开；关掉时**逐字**返回官方指令——关掉即等于改前行为。
 * @param {{doctrine?: boolean}} [opts]
 * @returns {string}
 */
export function buildSummarizationInstruction(opts = {}) {
  return opts.doctrine === false
    ? COMPACTION_INSTRUCTION
    : COMPACTION_INSTRUCTION + '\n\n' + COMPRESSION_DOCTRINE
}

/**
 * 用指定 provider/model 跑一次摘要（maid 复刻官方调用语义）。
 * @param {object} ctx - cordis Context（ctx.llm 必需）
 * @param {object} target - { provider, model, maxTokens? }
 * @param {object} input - { system?, tools?, messages }
 * @param {object} agent - { session }
 * @param {AbortSignal} [signal]
 * @param {{doctrine?: boolean}} [opts] - doctrine:false → 只用官方指令（M9 回滚开关）
 * @returns {Promise<object>} SummaryResult 形状
 */
export async function maidSummarizeWithLlm(ctx, target, input, agent, signal, opts = {}) {
  const maxTokens = target.maxTokens ?? 8192
  const assembler = new BlockAssembler()
  const instruction = buildSummarizationInstruction(opts)
  const messages = [
    ...(input?.messages ?? []),
    createUserMessage({
      content: [{ type: 'text', text: instruction }],
      source: { kind: 'plugin:dsh-context-maid' },
    }),
  ]
  const options = {
    provider: target.provider,
    model: target.model,
    messages,
    ...input?.system === undefined ? {} : { system: input.system },
    ...input?.tools === undefined ? {} : { tools: [...input.tools] },
    maxTokens,
    sessionId: agent?.session?.id,
    purpose: 'compaction',
    ...signal === undefined ? {} : { signal },
  }
  for await (const chunk of ctx.llm.stream(options)) assembler.push(chunk)
  const error = finishError(assembler.finish)
  if (error !== undefined) throw error

  const rawOutput = assembler.blocks()
  const summary = rawOutput.filter((b) => b.type === 'text')
  if (contentHasImage(rawOutput)) {
    throw new LlmError('compaction summary cannot contain image output', 'UNSUPPORTED_CONTENT')
  }
  if (!summary.some((b) => b.text.trim().length > 0)) {
    throw new Error('summarization produced no text summary content')
  }
  return {
    summary,
    rawOutput,
    llmStreamCall: true,
    provider: options.provider,
    model: options.model,
    maxTokens,
    ...(assembler.usage === undefined ? {} : { usage: assembler.usage }),
  }
}

export default maidSummarizeWithLlm
