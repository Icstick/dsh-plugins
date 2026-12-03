// 可枚举项的机械抽取（MAID-B20 M1）。
//
// 为什么要有这个模块：折叠区间里的路径/命令/编号这类东西是「可枚举」的——
// 它们不该由模型写进散文，否则就会出现实测的那种结果：区间 1,689 个事件、1,085 个路径，
// 摘要里只剩 31 个（3%）。LLM 摘要对重复细节的保留率上限本身就只有 16%。
//
// 原则：纯函数、零依赖、可单测；抽不到就不写（宁缺勿造）。

import { lintIndex, lintRegion } from './pointer-lint.mjs'

const PATTERNS = {
  // Windows 绝对路径（含盘符）
  winPath: /[A-Za-z]:[\\/][^\s"'`)\]]{3,160}/g,
  // 常见工程相对路径
  relPath: /(?:^|[\s("'`[])((?:(?:src|docs|test|tests|tools|scripts|lib|app|apps|packages|profiles|vendor)\/)[\w.@/-]{3,160})/g,
  // URL
  url: /https?:\/\/[^\s"'`)\]]{4,300}/g,
  // 事件/会话编号与论文编号
  evId: /\bev_[0-9a-f]{8,}\b/g,
  sessionId: /\bsession-[0-9a-f][0-9a-f-]{8,}\b/g,
  arxiv: /\barXiv:\d{4}\.\d{4,5}\b/gi,
  // issue / PR 编号（#123）
  issue: /(?:^|[\s(])#(\d{2,6})\b/g,
}

const COMMAND_RE = /(?:^|[\s，。；;、])((?:pnpm|npm|npx|node|git|ssh|scp|pwsh|powershell|python3?|docker|kubectl|cargo|go)[ \t][^\n]{2,200})/g

function normPath(p) {
  return p.replace(/\\/g, '/').replace(/\/+$/, '')
}

function bump(map, key, max = 1) {
  const cur = map.get(key) || { count: 0, sample: key }
  cur.count = Math.min(cur.count + 1, max)
  map.set(key, cur)
  return cur
}

/**
 * 从一段消息里机械抽取可枚举项。
 * @param {Array<{content?: any}>} messages
 * @returns {{files: Array<[string, number]>, urls: string[], ids: string[], commands: string[], chars: number}}
 */
export function extractIndex(messages = []) {
  const files = new Map()
  const urls = new Set()
  const ids = new Set()
  const commands = new Set()
  let chars = 0

  for (const m of Array.isArray(messages) ? messages : []) {
    const text = textOf(m)
    if (!text) continue
    chars += text.length

    for (const p of text.match(PATTERNS.winPath) || []) bump(files, normPath(p), 999)
    for (const hit of text.matchAll(PATTERNS.relPath)) if (hit[1]) bump(files, normPath(hit[1]), 999)
    for (const u of text.match(PATTERNS.url) || []) urls.add(u)
    for (const e of text.match(PATTERNS.evId) || []) ids.add(e)
    for (const s of text.match(PATTERNS.sessionId) || []) ids.add(s)
    for (const a of text.match(PATTERNS.arxiv) || []) ids.add(a)
    for (const hit of text.matchAll(PATTERNS.issue)) if (hit[1]) ids.add('#' + hit[1])
    for (const hit of text.matchAll(COMMAND_RE)) commands.add(hit[1].trim().replace(/\s+/g, ' '))
  }

  const filesSorted = [...files.entries()].sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
  return {
    files: filesSorted,
    urls: [...urls].sort(),
    ids: [...ids].sort(),
    commands: [...commands].sort(),
    chars,
  }
}

function textOf(m) {
  const c = m?.content ?? m?.message?.content ?? m?.text
  if (typeof c === 'string') return c
  if (Array.isArray(c)) return c.map(b => (typeof b === 'string' ? b : b?.text || '')).filter(Boolean).join('\n')
  if (c && typeof c === 'object') return textOf(c)
  return ''
}

/**
 * 各类清单的预算权重：命令最难从散文摘要里恢复（能直接重跑），路径次之，
 * 编号与链接再次。只做参考——某类用不完的配额会被下一类回收。
 */
const CLASS_WEIGHT = { files: 0.4, commands: 0.35, ids: 0.15, urls: 0.1 }
const CLASS_ORDER = ['commands', 'files', 'ids', 'urls']

/** 反引号：索引条目用行内代码包裹，这里不写字面量以免与模板串冲突 */
const TICK = String.fromCharCode(96)

/**
 * 渲染成一段 markdown。超出 maxChars 时按「文件优先（次数多在前）」截断，并标注省略数。
 *
 * M4（2026-11-13）：顶部加一行**回取指针**（session + seq 区间）。理由见 engine.compactRegion 注释——
 * 索引只回答"有哪些东西"，指针回答"原件在哪"。少了后者，97% 的路径仍然是不可回取的。
 * 指针放在最前面：截断只从后面的清单里砍，指针永远留得住。
 * @param {{files: any[], urls: string[], ids: string[], commands: string[]}} index
 * @param {{maxChars?: number, region?: {sessionId?: string, start?: number, end?: number}|null}} [opts]
 */
export function renderIndex(index, { maxChars = 3000, region = null } = {}) {
  const head = []
  if (region && (region.sessionId || Number.isFinite(region.start))) {
    const sid = region.sessionId || '（未知会话）'
    // 手动/空闲压缩（compactNow）拿不到区间——官方在那儿绕开了 compactRegion。
    // 降级成「只指会话」的指针：宁可少说，也不写一个猜出来的 seq 范围。
    if (Number.isFinite(region.start) && Number.isFinite(region.end)) {
      head.push('> 回取：' + sid + ' seq ' + region.start + '..' + region.end
        + ' —— 该区间原文在会话日志里，可按 seq 逐条读（session_event_read）；下面只是区间内出现过的可枚举项。')
    } else {
      head.push('> 回取：' + sid + ' —— 原文在该会话日志里，可按关键词搜（session_event_search）或按 seq 逐条读（session_event_read）；下面只是这段区间内出现过的可枚举项。')
    }
  }

  const groups = []
  if (index.files.length) {
    groups.push({
      key: 'files',
      header: '### 文件（共 ' + index.files.length + ' 个，按出现次数取前若干）',
      items: index.files.map(([p, meta]) => '- ' + TICK + p + TICK + (meta.count > 1 ? ' ×' + meta.count : '')),
      tail: (o) => '- …另有 ' + o + ' 个路径未列出',
    })
  }
  if (index.commands.length) {
    groups.push({
      key: 'commands',
      header: '### 命令（共 ' + index.commands.length + ' 条）',
      items: index.commands.map((c) => '- ' + TICK + c + TICK),
      tail: (o) => '- …另有 ' + o + ' 条命令未列出',
    })
  }
  if (index.ids.length) {
    groups.push({
      key: 'ids',
      header: '### 编号',
      items: index.ids.map((i) => '- ' + i),
      tail: (o) => '- …另有 ' + o + ' 个编号未列出',
    })
  }
  if (index.urls.length) {
    groups.push({
      key: 'urls',
      header: '### 链接',
      items: index.urls.map((u) => '- ' + u),
      tail: (o) => '- …另有 ' + o + ' 个链接未列出',
    })
  }

  if (!groups.length && !head.length) return ''

  // 2026-11-14 真实折叠抓到的饥饿问题：原来的 push() 是先到先得，260 条路径把
  // 3000 字符预算吃到见底，205 条命令 / 27 个编号 / 8 个链接**一条都没列出来**——
  // 探针实测 command 0/6、url 0/6 全是被饿死的，不是探针坏了。
  // 改成「保底一条 + 按权重配额 + 余量回收」，让每一类都有代表。
  const byKey = new Map(groups.map((g) => [g.key, g]))
  let budget = maxChars - head.reduce((n, l) => n + l.length + 1, 0)
  for (const g of groups) budget -= g.header.length + 1
  if (budget < 0) budget = 0

  const take = (g, from, capChars) => {
    let used = 0
    let i = from
    while (i < g.items.length) {
      const L = g.items[i].length + 1
      if (used + L > capChars) break
      used += L
      i += 1
    }
    return { n: i, used }
  }
  const picked = new Map(groups.map((g) => [g.key, { n: 0, used: 0 }]))
  const spent = () => { let n = 0; for (const p of picked.values()) n += p.used; return n }

  // ① 保底：每类先留一条（按 CLASS_ORDER，空间不够就先饿后面的）
  for (const key of CLASS_ORDER) {
    const g = byKey.get(key)
    if (!g) continue
    const L = g.items[0].length + 1
    if (spent() + L <= budget) picked.set(key, { n: 1, used: L })
  }
  // ② 权重配额
  for (const key of CLASS_ORDER) {
    const g = byKey.get(key)
    if (!g) continue
    const cur = picked.get(key)
    const target = Math.floor(budget * (CLASS_WEIGHT[key] ?? 0.1))
    if (cur.used >= target) continue
    const r = take(g, cur.n, target - cur.used)
    if (r.n > cur.n) picked.set(key, { n: r.n, used: cur.used + r.used })
  }
  // ③ 余量回收：某类用不完自己的配额，按 CLASS_ORDER 补给还有余项的类
  for (const key of CLASS_ORDER) {
    const g = byKey.get(key)
    if (!g) continue
    const room = budget - spent()
    if (room <= 0) break
    const cur = picked.get(key)
    if (cur.n >= g.items.length) continue
    const r = take(g, cur.n, room)
    if (r.n > cur.n) picked.set(key, { n: r.n, used: cur.used + r.used })
  }

  const out = [...head]
  for (const g of groups) {
    const p = picked.get(g.key)
    out.push(g.header)
    for (let i = 0; i < p.n; i++) out.push(g.items[i])
    if (p.n < g.items.length) out.push(g.tail(g.items.length - p.n))
  }
  return ['## 索引（机械抽取，非模型生成）', ...out].join('\n')
}


/**
 * 把索引段追加到摘要结果上。result 形状：{ summary: [{type:'text', text}] }
 * 不改动原数组元素，返回新对象。失败/无内容时原样返回。
 */
export function appendIndexToResult(result, messages, opts = {}) {
  try {
    if (!result || !Array.isArray(result.summary) || result.summary.length === 0) return result
    const raw = extractIndex(messages)
    // MAID-B20 M2（2026-11-13）：先过指针 lint。结构上不可能的丢掉（半截路径比没有更糟），
    // 结构上可能但本机核不了的保留并计入 unverified——不装成 ok。
    const linted = opts.lint === false ? { index: raw, stats: null, issues: [] } : lintIndex(raw, opts.lintOptions ?? {})
    const index = linted.index
    const region = lintRegion(opts.region)
    const section = renderIndex(index, { ...opts, region })
    if (!section) return result
    const summary = result.summary.map((b, i) => (i === 0 && b?.type === 'text'
      ? { ...b, text: String(b.text || '') + '\n\n' + section }
      : b))
    return {
      ...result,
      summary,
      maidIndex: {
        files: index.files.length,
        commands: index.commands.length,
        ids: index.ids.length,
        urls: index.urls.length,
        chars: section.length,
        region,
        ...(linted.stats ? { lint: linted.stats } : {}),
        ...(linted.issues.length ? { lintIssues: linted.issues.slice(0, 8) } : {}),
      },
    }
  } catch {
    return result
  }
}