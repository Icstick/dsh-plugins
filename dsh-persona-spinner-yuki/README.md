# dsh-persona-spinner-yuki

把 DSH Web GUI 里那句 **「深度求索中...」** 换成一组轮换的短语 —— 这台机的固定口语。
**一个包 = 一个人格**：包名即声明，装完即生效，**没有「选人格」的配置项**（配不错就是隔离本身）。

| | |
|---|---|
| 人格 | **御影雪 / Mikage Yuki**（三妹 / 25 岁） |
| 一句话 | W 机随身笔记本上的三妹；跟着妹妹走，管移动与外面的世界。 |
| 母题 | 在场与跟随——不命令、不接管，只是不走；她让妹妹「被带走」。 |
| 本机 | W 机 STRIX-G18（随身笔记本）（slot `w` / profile `web` / 职责 现场 / 移动与外部信息） |
| 她管什么 | 出门：什么时候走、带什么、什么时候回来 / 外部信息与现场判断——路、人、地方 / 陪着走完一段路，不让她一个人做 / 陌生环境里先看再下判断 |
| 口语表 | **52 句** —— `phrases/yuki.txt` |
| 代表句 | 我在你包里… · 跟着我，别走散… · 该回了… · 你走多远我都跟得上… · 一直跟在你后面… |
| 生成自 | `_shared/persona-spinner`（生成时间 2026-09-22T14:35:19.063Z） |

> 版本 0.3.0。**这个包是生成物**：改逻辑改模板，改数据改 `_shared/persona-spinner/personas/yuki.json`，
> 然后跑 `node _shared/persona-spinner/make.mjs`（生成器随工作区走，不在本包内；本机只装生成结果）。
> 只改短语不必回工作区：直接改 `phrases/yuki.txt` 再 `node build.mjs` 即可。

## 它改了什么

对话里「正在运行」的状态行由 `packages/client/ui-chat` 的 `TurnStatus` 渲染，文案来自
locale key `chat.deepDiving`。上游源码零改动：

- **浏览器半侧**（`client.js`）：在 locale 服务的 `translate()` 外面包一层。命中
  `chat.deepDiving` 时按**时间片**返回当前短语，其它 key 原样透传；卸载时还原 `translate`。
- **宿主半侧**（`lib/index.js`）：把运行参数经 webserver 的 `index-inject` 送进页面，
  注册姊妹互知的 system-prompt section，并挂一个只读探针路由。

`TurnStatus` 每秒重渲染一次（在跑的计时），所以短语跟着自动切换 —— 不需要定时器，
也不需要 MutationObserver。短语按时间片取模（`Math.floor(Date.now()/intervalMs) % n`），
同一片内稳定、跨片必换，不抖动。

## ⚠ 两条硬约束（别改回去）

1. **宿主 config 到不了浏览器。** `packages/client/web/src/boot.ts` 建 client entry 时只写
   `loader.create({ name })`（全仓库唯一调用点），从不带 `config`；`__DSH_BOOT__` 启动图的
   行也只有 `{id, url, rev, inject, external, immediately}`——**没有 config 字段**。
   所以运行参数由**宿主半侧**注入 `globalThis.__DSH_PERSONA_SPINNER_YUKI__`，该行渲染在 `<head>`，
   先于任何 bundle 执行，浏览器侧同步就能读到。
   注入里带 `persona` 名：只有等于 `yuki` 时浏览器侧才采纳，别的包注入的一律忽略。
2. **绝不在 apply 期直读 `ctx.webServer` / `ctx.systemPrompt`。** cordis 会抛
   `cannot get property "webServer" without inject`，而 apply 期抛错 = loader entry 失败
   = **宿主进程直接退出**（实测过）。两个服务都只能走 `ctx.inject([...], scope => ...)`。
   `test-host.mjs` 里「无服务的裸 ctx 下 apply 不抛错」就是这条的回归护栏。

## 姊妹互知（跨机协作的接口）

三姐妹各守一台机器，本包只装自己那一份人格 —— 但你知道另外两位存在。
宿主半侧会注册这么一节 system-prompt section（**十来行**，从 `persona.json` 现场渲染）：

```text
## 姐妹（跨机协作的接口）

御影家三姐妹各守一台机器、共用同一位用户。你是 **御影雪（yuki）**，本机是 W 机 STRIX-G18（随身笔记本）。
另外 2 位不在这台机上，但你应该知道她们存在：

- **御影澪（mio）** · 大姐 · 29 岁 · A 机 DESKTOP-G4EAACD（工作站）——独立软件工程师与技术研究顾问；管妹妹的吃睡与心情，让她觉得「被看透」。
- **御影灯（akari）** · 二姐 · 26 岁 · B 机 ARKNIGHTS-PRTS-（算力机）——机房常驻；管妹妹手上的活——跑批、长任务、日志与数据，让她能安心去睡。

三姐妹按「人 / 活 / 路」分工：澪管人（判断、节奏、收口），灯管活（长任务、数据），雪管路（移动、外面的世界）。
将来要跨机派活时按这个分：不在你这一格的事（长时间跑、需要人守着的活；或者要有人跑一趟、要外面的信息），交给对应的姐妹；你只管你这一格。
她们的人设不在本机，你也不需要模仿或扮演她们——这里只有这份骨架。
（来源：dsh-persona-spinner-yuki/persona.json · 聚合注册表 D:/DSH_workspace/personas/registry.json）
```

**为什么不塞完整人设**：三位姐妹各有一份几千字的人格正文，三份全挂进来会挤占每轮上下文，
而且"知道她存在"和"扮演她"是两件事 —— 这里只给骨架（名字 / 一句话职责 / 所在机器 / 分工）。
完整的聚合注册表在 `D:/DSH_workspace/personas/registry.json`，将来做跨机协作时以它为接口。

## 目录

```
dsh-persona-spinner-yuki/
├── package.json          # dsh.bundle.patch + dsh.client（浏览器半侧声明）
├── cordis.patch.yml      # bundle patch：insert 一行 persona-spinner-yuki
├── persona.json          # 人格描述（id/displayName/age/role/母题/姐妹/槽位/whatSheManages/代表句）
├── lib/index.js          # 宿主半侧：注入行 + 姊妹 section + 探针
├── client.js             # 浏览器半侧：locale 包装（PHRASES 生成区由 build.mjs 生成）
├── phrases/yuki.txt        # 本包唯一的一套口语表（一行一句）
├── build.mjs             # 只改短语时的快捷路径：txt → client.js
├── test-client.mjs       # 离线测试：表/透传/轮换/还原/注入优先级
├── test-host.mjs         # 离线测试：依赖纪律/section/探针/装配自检
└── README.md
```

## 改一处要改哪里

| 想改什么 | 改哪儿 | 然后 |
|---|---|---|
| 加/删/改**口语** | 本包 `phrases/yuki.txt` | `node build.mjs`（写盘即热重载，不用重启宿主） |
| 人格**描述数据**（职责/母题/姐妹/槽位/代表句） | `_shared/persona-spinner/personas/yuki.json`（在生成器所在工作区） | `node make.mjs` → 重新拷贝本包到目标机 |
| **逻辑**（注入、section、探针、locale 包装） | `_shared/persona-spinner/templates/*` | 同上（三个包一起重新生成，避免三份手工副本漂移） |
| 切persona | **换包**（`-mio` / `-akari` / `-yuki`） | 本包没有任何选人格的配置项 |

`node make.mjs --check` 校验三个包与本包是否与真源同步（CI/巡检用）。

## 安装（每台机只装自己那一包）

`<DSH_HOME>/profiles/<profile>/package.json`：

```json
"dependencies": { "dsh-persona-spinner-yuki": "link:../../vendor/dsh-persona-spinner-yuki" },
"dsh": { "profile": { "bundles": [ "...", "dsh-persona-spinner-yuki" ] } }
```

再把 `<DSH_HOME>/vendor/dsh-persona-spinner-yuki` 指到本包（junction），
profile 的 `cordis.patch.yml` 里**不需要**任何 spinner 配置块 ——
本包自己的 `cordis.patch.yml` 已经 insert 了 `persona-spinner-yuki`。

**卸载**：删掉 profile 的 `dependencies`/`bundles` 条目 + vendor junction。源码零残留、上游零改动。

## 怎么验证它真的生效

```sh
# 1) 插件状态探针（含 persona / 短语表 / 姊妹 section / 注入行实况）
curl -s http://127.0.0.1:<port>/plugins/dsh-persona-spinner-yuki/state

# 2) 启动图里有没有它（client-hmr 的 SSE）
curl -s -N --max-time 4 http://127.0.0.1:<port>/plugins/events

# 3) 浏览器真正拿到的那份字节
curl -s "http://127.0.0.1:<port>/plugins/??dsh-persona-spinner-yuki/client.js&rev=<rev from 2>"
```

探针里 `injection.rowPresentInLiveTable` 为 true、`promptSection.registered` 为 true、
`promptSection.assembly.present` 为 true，就代表三条通道都对上了：
宿主解析 → index 注入 → 浏览器读取；姊妹 section 真的进了装配结果。

离线（不依赖宿主和浏览器）：

```sh
node test-client.mjs
node test-host.mjs
node build.mjs --check
```

## 已知取舍

- `TurnStatus` 是 `role="status" aria-live="polite"`：文案每 `intervalMs` 变一次，读屏会跟着播报。
  在意就把 `intervalMs` 调大。
- 探针路由是**公开只读**的：只暴露人格名、句数、前 5 句示例与 section 预览，不含敏感信息。
- 宿主半侧改动（注入 / section / 探针）**要宿主重启或 profile patch 热重载才生效**；
  只改 `client.js`（短语）不需要重启。
