// dsh-common-ground —— 共识注入（2026-10-25 从 dsh-persona-spinner-mio 拆出）
//
// 干什么：把一批「大家都默认共享、无需每次重说的前提」注册成 system-prompt section，
// 让模型每一步都看得见。第一项是御影家三姐妹的分工骨架。
//
// 为什么独立成包：spinner 的本意是改运行状态文案（浏览器侧），姊妹互知是注入上下文（宿主侧），
// 作用面完全不同、没有数据流关系。绑在一起时，文案那半坏了会连累对『这个包还能不能用』的判断。
//
// 为什么写成清单：之后还会有别的共识（项目约定、环境事实、用户偏好）。每个来源一个 section，
// 各自 order、各自可关；加一项只加一行。
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const name = 'dsh-common-ground'
export const inject = []

const PKG = 'dsh-common-ground'
const PERSONA_ID = 'mio'
const FALLBACK_DISPLAY_NAME = '御影澪'
const STATE_PATH = join(homedir(), '.dsh', 'common-ground-state.json')

function readJson (relative) {
  try { return JSON.parse(readFileSync(new URL(relative, import.meta.url), 'utf8')) } catch { return undefined }
}

/** 本包自带的人格描述（从 spinner 拆出时复制了一份，各自独立）。 */
const PERSONA = readJson('./persona.json') ?? { id: PERSONA_ID, displayName: FALLBACK_DISPLAY_NAME, sisters: [] }

function text (value) { return typeof value === 'string' ? value.trim() : '' }

export function slotLine (persona) {
  const slot = persona.slot ?? {}
  const head = [text(slot.machine), text(slot.hostname)].filter(item => item !== '').join(' ')
  const device = text(slot.device)
  const base = head === '' ? '本机' : head
  return device === '' ? base : base + '（' + device + '）'
}

export function sistersSection (persona) {
  const self = persona ?? PERSONA
  const sisters = Array.isArray(self.sisters) ? self.sisters : []
  const lines = []
  lines.push('## 姐妹（跨机协作的接口）')
  lines.push('')
  lines.push('御影家的姐妹各守一台机器、共用同一位用户。你是 **'
    + (text(self.displayName) || FALLBACK_DISPLAY_NAME) + '（' + (text(self.id) || PERSONA_ID) + '）**，本机是 '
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
  return lines.join('\n')
}

/** 共识清单。加一项 = 加一行；order 决定它在 system-prompt 里的位置。 */
export const SOURCES = [
  { name: 'sisters', order: 120, build: sistersSection },
  // 将来：{ name: 'project-terms', order: 130, build: projectTermsSection },
  //       { name: 'user-prefs',   order: 140, build: userPrefsSection },
]

export function apply (ctx) {
  const state = { at: new Date().toISOString(), registered: [], errors: [], hasInject: typeof ctx.inject === 'function' }
  if (state.hasInject) {
    ctx.inject(['systemPrompt'], (scope) => {
      for (const source of SOURCES) {
        const sectionName = 'common-ground:' + source.name
        try {
          const body = source.build(PERSONA)
          scope.systemPrompt.section({ name: sectionName, order: source.order, text: body })
          state.registered.push({ source: source.name, section: sectionName, order: source.order, chars: body.length, lines: body.split('\n').length })
        } catch (error) {
          state.errors.push({ source: source.name, error: String((error && error.message) || error) })
        }
      }
      state.done = true
      try { writeFileSync(STATE_PATH, JSON.stringify(state, null, 2), 'utf8') } catch {}
    })
  }
  try { writeFileSync(STATE_PATH, JSON.stringify(state, null, 2), 'utf8') } catch {}
}

export default { name, inject, apply }
