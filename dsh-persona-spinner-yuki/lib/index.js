// dsh-persona-spinner-yuki —— host 半侧（宿主侧）
//
// 这一半干三件事：
//   1. **口语表通道**：浏览器侧插件拿不到宿主 config（client/web 的 boot.ts 只用
//      loader.create({ name }) 建 entry，从不带 config），所以由这里把解析好的
//      运行参数经 webserver 的 index-inject global 行送进页面——该行渲染在
//      <head>，先于任何 bundle 执行，浏览器侧同步可读。
//   2. **姊妹互知**：注册一节十来行的 system-prompt section，让本机人格知道
//      另外两位姐妹的名字、一句话职责与所在机器。**不塞完整人设**（那是几千字）。
//   3. **探针**：/plugins/dsh-persona-spinner-yuki/state 只读公开路由，宿主侧验证用。
//
// 依赖纪律：只用 node: 内建。插件经 node_modules 符号链接挂进来，解析到的
// 真实路径不在任何 node_modules 解析链上，也没有自己的 node_modules。
// ⚠ 绝不在 apply 期直读 ctx.webServer / ctx.systemPrompt —— cordis 会抛
//   "cannot get property \"webServer\" without inject"，而 apply 期抛错 =
//   loader entry 失败 = 宿主进程直接退出。只能走 ctx.inject 作用域注入。
import { readFileSync } from 'node:fs'

export const name = 'dsh-persona-spinner-yuki'

const PKG = 'dsh-persona-spinner-yuki'
const PERSONA_ID = 'yuki'
const DISPLAY_NAME = '御影雪'
const ROMAJI = 'Mikage Yuki'
const DEFAULT_KEY = 'chat.deepDiving'
const DEFAULT_INTERVAL_MS = 3500
const GLOBAL_NAME = '__DSH_PERSONA_SPINNER_YUKI__'
const PROBE_PATH = '/plugins/' + PKG + '/state'
const SECTION_NAME = 'persona-spinner:' + PERSONA_ID + ':sisters'
/** system-prompt section 的排序位：紧随人设（0）之后、工具说明（500+）之前。 */
const SECTION_ORDER = 120
const SECTION_RELATIONS_PATH = "D:/DSH_workspace/personas/registry.json"

function fail(error) {
  return error instanceof Error ? error.message : String(error)
}

function readJson(relative) {
  try {
    return JSON.parse(readFileSync(new URL(relative, import.meta.url), 'utf8'))
  } catch (error) {
    return undefined
  }
}

/** 本包自带的人格描述文件（persona.json）——人格真源，运行时唯一事实。 */
const PERSONA = readJson('../persona.json') ?? {
  id: PERSONA_ID,
  displayName: DISPLAY_NAME,
  displayNameRomaji: ROMAJI,
  sisters: [],
}

/** 本包自带的那一套短语表。读不到就返回空数组（浏览器侧会退回默认文案）。 */
export function phrases() {
  try {
    const raw = readFileSync(new URL('../phrases/' + PERSONA_ID + '.txt', import.meta.url), 'utf8')
    const out = []
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (trimmed === '' || trimmed.startsWith('#')) continue
      out.push(trimmed)
    }
    return out
  } catch (error) {
    return []
  }
}

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/** 本机在哪儿：A 机 DESKTOP-G4EAACD（工作站）。 */
export function slotLine(persona) {
  const slot = persona.slot ?? {}
  const head = [text(slot.machine), text(slot.hostname)].filter(item => item !== '').join(' ')
  const device = text(slot.device)
  const base = head === '' ? '本机' : head
  return device === '' ? base : base + '（' + device + '）'
}

/**
 * 姊妹互知那一节的正文——十来行，只给骨架：名字、一句话职责、所在机器、分工。
 * 刻意不含任何一位姐妹的完整人设（那会挤占上下文，且不是本机该扮演的东西）。
 * @param persona - 本机人格描述（persona.json 的解析结果）。
 * @returns 注册进 system-prompt 的 section 文本。
 */
export function sistersSection(persona) {
  const self = persona ?? PERSONA
  const sisters = Array.isArray(self.sisters) ? self.sisters : []
  const lines = []
  lines.push('## 姐妹（跨机协作的接口）')
  lines.push('')
  lines.push('御影家三姐妹各守一台机器、共用同一位用户。你是 **'
    + (text(self.displayName) || DISPLAY_NAME) + '（' + (text(self.id) || PERSONA_ID) + '）**，本机是 '
    + slotLine(self) + '。')
  if (sisters.length > 0) {
    lines.push('另外 ' + String(sisters.length) + ' 位不在这台机上，但你应该知道她们存在：')
    lines.push('')
    for (const sister of sisters) {
      const meta = [
        text(sister.ordinal),
        typeof sister.age === 'number' ? String(sister.age) + ' 岁' : '',
        text(sister.where),
      ].filter(item => item !== '').join(' · ')
      const role = text(sister.shortRole)
      lines.push('- **' + text(sister.displayName) + '（' + text(sister.id) + '）**'
        + (meta === '' ? '' : ' · ' + meta)
        + (role === '' ? '' : '——' + role))
    }
    lines.push('')
  }
  const division = text(self.familyDivision)
  if (division !== '') lines.push(division)
  lines.push('将来要跨机派活时按这个分：不在你这一格的事（长时间跑、需要人守着的活；或者要有人跑一趟、要外面的信息），交给对应的姐妹；你只管你这一格。')
  lines.push('她们的人设不在本机，你也不需要模仿或扮演她们——这里只有这份骨架。')
  lines.push('（来源：' + PKG + '/persona.json · 聚合注册表 ' + SECTION_RELATIONS_PATH + '）')
  return lines.join('\n')
}

export function apply(ctx, config) {
  const cfg = config === undefined || config === null ? {} : config

  const key = typeof cfg.key === 'string' && cfg.key !== '' ? cfg.key : DEFAULT_KEY
  const intervalMs = typeof cfg.intervalMs === 'number' && cfg.intervalMs >= 1000
    ? cfg.intervalMs
    : DEFAULT_INTERVAL_MS

  const table = phrases()
  const sectionText = sistersSection(PERSONA)

  // 送给浏览器的全部运行参数。persona 一并带上：浏览器侧只在它等于本包人格时采纳。
  const payload = { persona: PERSONA_ID, key, intervalMs }

  // ── 通道一：index-inject global 行（浏览器侧真正读的那份）─────────────────
  let emits = 0
  ctx.on('webserver/index-inject', (injectTable) => {
    emits += 1
    injectTable.push({ kind: 'global', name: GLOBAL_NAME, value: payload })
  })

  // ── 姊妹互知：system-prompt section ─────────────────────────────────────
  const prompt = {
    registered: false,
    error: null,
    name: SECTION_NAME,
    order: SECTION_ORDER,
    chars: sectionText.length,
    lines: sectionText.split('\n').length,
    preview: sectionText.split('\n').slice(0, 3).join('\n'),
    assembly: null,
  }
  const registerSection = (scope) => {
    try {
      scope.systemPrompt.section({ name: SECTION_NAME, order: SECTION_ORDER, text: sectionText })
      prompt.registered = true
    } catch (error) {
      prompt.error = fail(error)
      try { ctx.logger.warn('[' + PKG + '] 姊妹 section 注册失败：' + prompt.error) } catch (ignored) { /* 无 logger */ }
    }
    // 自检：真的 assemble 一次，看这一节有没有进装配结果（也就是模型每步看到的那些 sections）。
    // 惰性执行 + 结果缓存——不在启动路径上做这件事。
    prompt.checkAssembly = async () => {
      if (prompt.assembly !== null) return prompt.assembly
      try {
        const assembly = await scope.systemPrompt.assemble({})
        const sections = Array.isArray(assembly?.sections) ? assembly.sections : []
        const mine = sections.find(item => item.name === SECTION_NAME)
        prompt.assembly = {
          ok: true,
          sectionCount: sections.length,
          present: mine !== undefined,
          textMatches: mine !== undefined && mine.text === sectionText,
          sectionOrder: sections.map(item => item.name).indexOf(SECTION_NAME),
        }
      } catch (error) {
        prompt.assembly = { ok: false, error: fail(error) }
      }
      return prompt.assembly
    }
  }
  if (typeof ctx.inject === 'function') ctx.inject(['systemPrompt'], registerSection)

  // ── 通道二：公开只读探针，宿主侧验证用（/plugins 前缀本身是公开路由）──────
  // 返回的是「实时注入表里属于本插件的那一行」，走 collectIndexInjections()，
  // 也就是每次渲染 index.html 用的同一个 emit —— 所以它是实况，不是复述。
  const registerProbe = (scope) => {
    const server = scope.webServer
    if (server === undefined || typeof server.register !== 'function') return
    scope.effect(
      () => server.register({
        kind: 'exact',
        path: PROBE_PATH,
        handler: async (req, res) => {
          const before = emits
          let row
          let live = false
          try {
            if (typeof server.collectIndexInjections === 'function') {
              const liveTable = server.collectIndexInjections()
              row = liveTable.find(item => item.kind === 'global' && item.name === GLOBAL_NAME
                && item.value !== null && typeof item.value === 'object'
                && item.value.persona === PERSONA_ID)
              live = row !== undefined
            }
          } catch (error) { /* 探针不比正文重要 */ }
          let assembly = null
          try {
            if (typeof prompt.checkAssembly === 'function') assembly = await prompt.checkAssembly()
          } catch (error) { assembly = { ok: false, error: fail(error) } }
          const body = JSON.stringify({
            plugin: PKG,
            persona: PERSONA_ID,
            displayName: text(PERSONA.displayName) + ' / ' + text(PERSONA.displayNameRomaji),
            age: PERSONA.age,
            ordinal: PERSONA.ordinal,
            role: PERSONA.role,
            host: process.env.COMPUTERNAME === undefined ? null : process.env.COMPUTERNAME,
            slot: PERSONA.slot ?? null,
            key: payload.key,
            intervalMs: payload.intervalMs,
            phraseTable: {
              file: 'phrases/' + PERSONA_ID + '.txt',
              count: table.length,
              sample: table.slice(0, 5),
            },
            sisters: (Array.isArray(PERSONA.sisters) ? PERSONA.sisters : []).map(sister => ({
              id: sister.id,
              displayName: sister.displayName,
              ordinal: sister.ordinal,
              age: sister.age,
              where: sister.where,
              division: sister.division,
            })),
            registryPath: SECTION_RELATIONS_PATH,
            promptSection: {
              name: prompt.name,
              order: prompt.order,
              registered: prompt.registered,
              error: prompt.error,
              chars: prompt.chars,
              lines: prompt.lines,
              preview: prompt.preview,
              assembly,
            },
            injection: {
              globalName: GLOBAL_NAME,
              indexEmitsBeforeThisProbe: before,
              rowPresentInLiveTable: live,
              row: row === undefined ? null : { kind: row.kind, name: row.name, value: row.value },
            },
          }, null, 2)
          res.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          })
          res.end(body + '\n')
        },
      }),
      PKG + ': state probe',
    )
  }
  if (typeof ctx.inject === 'function') ctx.inject(['webServer'], registerProbe)
}
