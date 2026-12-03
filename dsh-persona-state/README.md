# dsh-persona-state

把 **work_state 的推进状态**作为**每步重装**的 prompt context 注入。
一句话：让她每一轮都看得见自己答应了什么、还欠着什么。

## 为什么是这一层

认知层（persona 正文）是**静态**的——§0 认知协议、USER 卡、判断纪律都在那里，每轮不变。
但「状态」是**动态**的：会话推进到哪、上次说要做的做完没有。静态前缀塞不进会变的东西。

本插件走 `ctx.systemPrompt.context()`：它渲染成 **loop 拥有的运行时快照**（user 角色的一条独立消息），
**每步重新组装**，因此不进 prefix 缓存、不污染人格正文。

## 装了什么

一块 ≤400 字的状态块，形如：

    运行状态（harness 记的，不是她说的）
    · 现在：2026-09-27 13:33 周日 下午
    · 进度：状态 in_review｜焦点「认知层」｜未完成 3 条｜未决 2 条
    · 最近一条待办：认知层 WP2 动态层

块头那句是**硬要求**：这块是 harness 记的，不是她说的。少了它，模型会把状态当成她的话。

## 设计取舍（v1 只放事实）

- **只读**：用 node:sqlite 的 readOnly 打开 work.db，不写、不加锁。
- **fail-open**：读不到库 / node:sqlite 不存在 / ctx 坏掉——一律降级，返回空块时快照里就不出现这一节。
- **没有 export const Config**：本插件经 junction 从 workspace 装载，realpath 不在 profile 树里，
  import 宿主包会 MODULE_NOT_FOUND（dev-lessons「环境与路径」29）。省掉 schema，默认值在 apply 里兜。
- **不重复时间**：若同机已装 dsh-time-ink，时间会重复一次；两选一即可（enabled 设 false 可关）。

## 配置（写在 preset 的 row 里）

| 键 | 默认 | 说明 |
|---|---|---|
| enabled | true | 关掉注入，不用卸插件 |
| dbPath | DSH_HOME/dsh-work-continuity/work.db | 空串 = 自动推断 |
| scopeId | "" | 只取这个 scope 的行；空 = 取最近更新的一行 |
| order | 200 | 快照里的排序位（sandbox 110 / approval 115 / subagent 120 之后） |
| maxChars | 400 | 块长上限 |
| header | 运行状态（harness 记的，不是她说的） | 块头文案 |

## 目录

- src/index.mjs —— 入口（apply / context 注册 / 双层 fail-open）
- src/state.mjs —— 纯函数（时间戳、时段、块组装、work_state 归一）
- src/workstate.mjs —— 只读读 work.db
- test/*.test.mjs —— node:test（含接线守卫）
- cordis.patch.yml —— bundle 装配补丁

## 测试

    node --test test/*.test.mjs

## 局限（v2 候选）

- **不知道「距她上次开口多久」**：AssembleContext 只有 {scope, signal}，拿不到会话信息。
  要做得监听 session/event 自己记时间，并解决「provider 不知道是哪个会话在组装」。
- **读不到 A/B 两机在线状态**：本机无从判断，宁可空着也不编。
- **没有 Settings 页**：没写 Config schema，配置只能写 yml。
