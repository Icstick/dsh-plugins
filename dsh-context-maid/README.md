# dsh-context-maid

[![Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com)

DeepSeek Harness (dsh) 的**自动上下文策展**插件——帮你把越来越臃肿的上下文收拾干净：
优先清掉工具输出和无效日志，保护正在进行的工作和你在意的重点，压缩前先把值得留的存进记忆。

> 女仆的工作不是把房间一把火烧了，而是把垃圾扔掉、把重要的东西收进抽屉、把桌子擦干净——
> 你随时能打开抽屉找回东西。

## 为什么需要它

长会话跑久了，上下文里堆满了没人再看的东西：一次失败的构建刷了几百行 stderr、同一个文件被
读了五遍、某次实验的中间输出早被后来的结果取代。对话本身没多长，**工具输出和无效日志才是
占地方的大头**。

与此同时，真正重要的东西——你半小时前说"这个必须用 pnpm"、当前进行到一半的目标、上一步
刚确认的决策——夹在垃圾堆里，一旦触发压缩，可能连同垃圾一起被压成一段模糊的摘要。

dsh-context-maid 把这两件事分开处理：**垃圾按垃圾清，重点按重点护**。

## 一个小故事

你在调一个 FFT 工具的精度 bug，来回跑了十几轮。上下文里躺着：三次失败的调试输出（每次 300 行）、
两份过时的频谱截图描述、五轮"再试一次"的中间结论……而真正的关键是——你中途说过"参考 ADI 的
窗口函数实现，别自己发明"。

没有 maid：上下文到了阈值，一把梭压缩——你的关键要求可能被压成"用户提过窗口函数"。
有 maid：它先把过时工具输出清掉、把失败日志收走，你的原话被钉在不可压缩区，每次压缩前
还会把它带进摘要指令："以下为用户明确要求，必须保留"。

## 核心能力

| 能力 | 说明 |
|---|---|
| **接管官方压缩** | MaidCompactionEngine 继承 BasicCompactionEngine 注册为 ctx.compaction（须 disable 官方 compaction-basic）；阈值经 trigger.userRatio 映射官方 thresholdRatio，官方 pressure/overflow/manual 三路触发全保留 |
| **压缩摘要增强** | 覆写官方 summarize：折叠前把高权威 PIN 事实注入摘要指令（软保护——官方压缩从头部压连续段，无法硬性排除中段）；注入消息用 `source.kind: plugin:dsh-context-maid` 标记生产者；摘要模型可配（便宜/本地/智能路由 resolver 链，回落官方） |
| **tool 输出瘦身** | MaidSlimmer 继承官方 ToolResultPruner 注册为 ctx.toolResultPruner：错误留尾、JSON 留骨架、日志留头尾；**eventSlim 落地即瘦身**（M5：每次 step 前对新增超预算 tool 结果增量瘦身，默认开）+ 官方折叠压力路径全量瘦身 |
| **垃圾清扫（sweep）** | sweeper 确定性识别（M6：真实事件模型 + surface 视角）——同工具同参数重复读取/失败后重试成功的前序结果 → **model-free stub 整节点清理**（无 LLM）；sweep.enabled 默认 false，开启后 step 边界节流清扫 |
| **先归档后压缩** | 折叠摘要经 ACP ledger 归档（agent_authored/single_observation/experience/private，sourceRef 含 compactionId）；归档为普通 observation，无 supersedes 链 |
| **阈值用户可调 + 迟滞** | trigger.userRatio 主旋钮（默认 0.40）映射官方 thresholdRatio；trigger.cooldownMs 防阈值抖动（C3）；slim.thresholdChars/headChars/tailChars 可调 |
| **compact 模型可配** | 摘要可用便宜小模型/本地模型（OpenAI 兼容网关），也可接智能路由端点（registerSummarizationResolver） |
| **工件可核对（B20 M4 层①，2026-11-14）** | 检查点工件写完即过机器 lint：结构（顶层字段/类型/枚举）+ 证据（decision 必须有 source、dropped 必须有 recover——D2 的「没有回取入口就不许丢」从形容词变成可判定条件）+ 膨胀（单字段 4000 / 工件总量 12000 / 控制字符）。结论双落点：工件尾段给人看，`op=status(kind=checkpoint-lint)` 给机器读。**层③ 探针门禁（同轮）**：折叠前从区间抽 N 条唯一答案问题（路径/命令/编号/链接/用户原话），折叠后拿摘要正文确定性作答，落 `op=status(kind=probe)` 带 passRate。**层② 语义对账（M4.3，ea511ee）**：折叠后逐条判定工件字段是否被摘要保住（kept/rewritten/lost），judge 必须换模型，默认关。**2026-11-14 第一次真实折叠验收**：工件 64 行，lint 36 项 0 错 0 警；抽取 6/7 段（缺 decisions——那份摘要本来就没有 Key Decisions 段，不编）；索引 files=260/cmds=205/ids=27/urls=8。**同轮修正三处**：① 审计 detail 超 500 被切成半截 JSON，探针通过率静默消失；② Errors and Fixes 冒充 decisions（9 条 bug 修复被写成「决策」），拆成独立「踩坑与修复」段；③ 索引预算先到先得，260 个路径把命令/编号/链接全饿死 |
| **回取记账（B20 M2 剩余，2026-11-16）** | 折叠时写进摘要的**区间指针**（`session-x seq a..b`），到底有没有被模型顺着回取过——这一行数字回答「可回滚」是承诺还是装饰。观测点：官方事件模型里**没有** `tool/call` 事件，工具调用嵌在 `assistant/message` 的 content blocks（`type:'tool-call'`）里；会话回读只有 `session_event_read`（按 seq）与 `session_event_search`（按词+区间）两条路，命中折叠区间即落 `op=deref`。**口径三条**：①只认能定位到区间的调用（`session_search` 跨会话按词搜会让同一句话的副本造成假阳性，不记）；②无边界的 `session_event_search` 单列 `search-unbounded`，**不并入主计数**（它覆盖全会话，证明力弱）；③指针没有区间（`compactNow` 的降级槽位）时一律不匹配。status 报「N/M 个指针被回取过」；一个都没有时明说「它们目前只是装饰」。只留痕，不改任何折叠/瘦身行为。**同轮补原文入口（M5 收口）**：折叠是 shadowed 不是删除，实测 `session-bd238ed0` seq 100（区间 8:2875 内）原文完整可读；status 增「原文入口: session seq a..b」一行。**边界**：可回取 ≠ 可回滚——把 shadowed 事件放回 surface 要上游 API，当前没有 |
| **可观测** | 压缩（fold）/落地瘦身（slim）/垃圾清扫（sweep）写审计行，每行显式声明 `unit`（slim/sweep=chars，fold=estTokens）与 `producer`；**C6 v1（2026-09-09）**：压缩后对 PIN 事实做确定性锚点校验（`op=pin`，命中率 + 丢失锚点 + 不可校验事实数）；**B12/B14（2026-09-21）**：`op=pin` 同时报「可校验 V/F」与「命中 H/T」（只报命中率会把「没得验」算成「验过了没丢」），全丢时 warn；`fold` 行的 `detail` 带 `foldDepth`。**折叠后约束校验（2026-09-25）**：折叠前记「不可丢约束清单」摘要（PIN 集合 + 每条约束的 sha256 稳定标识 + 注入记账），折叠后给出三态结论 `ok / partial / lost` 并列出**具体丢了哪些约束**（`lostIds`），`detail` 增 `status`/`checked`/`lostIds`/`manifestIds`/`injectedFacts`/`notInjectedFacts`；**被 PIN 预算截断、从未发给模型的事实单列，不再被算成「模型丢了」**。`/context-maid status` 查引擎/瘦身器接线、配置、**PIN 校验近 20 次分布**、**折叠后约束校验三态分布**、**本会话折叠深度**与最近记录。**2026-11-13（B21）**：PIN 一条都没收到时也落 `op=pin`（`unit=count`，`detail.kind=pin-nofacts`，带 acp/work 各自的解析路径），不再静默跳过；归档预算 4000→7800——原来的「实证 4024」是循环论证，真上限是 ACP 的 `MAX_EVIDENCE_CONTENT_CHARS=8000`。**2026-11-13（B23）**：每次折叠后自查「这次折叠是不是本引擎做的」——写 fold 行时若本会话近 60s 没有 `op=pin`/`op=index` 行，补一条 `op=status`（`detail.kind=foreign-fold`）。动因是 16:41:53 那次 `/compact` 由 preset realm 里另一份官方引擎执行：fold 行看着一切正常，PIN 与索引却一条都没有 |

> **折叠后约束校验的边界（未接线，勿夸大）**：校验只比对**摘要正文**里的字面锚点，**不读折叠后的
> session surface**。不是省事——观测点在时序上不成立：官方 `compaction-basic` 先 append
> `compaction/summary`、**其后**才 append 带 `surfaceOp: replace` 的 checkpoint 消息
> （`dsh-compaction-basic/lib/index.js:589` → `:605`），而 maid 的 `summarize` 钩子在两者之前被调用；
> 此刻读 surface 拿到的是**折叠前**的节点，任何「约束仍在上下文里」的判定都会假绿。
> 也因此，**校验结论默认只告警不阻塞**：`fold.verify.enabled=false` 只关掉校验与留痕，
> 不改写任何折叠行为；本仓也刻意**不提供**「校验失败即阻断折叠」的开关（软保护本就不可靠，
> 把校验变硬门只会制造新的失败面）。

> 另一个口径事实：约束分两种下场——`notInjectedFacts`（我们自己没发出去：超 PIN 预算被整条截断）
> 与 `missed/lostIds`（发出去了、摘要没带）。混在一起算会让命中率被系统性低估，排查方向也会从一开始就错。


## Agent 安装指南（面向自动化装配）

> 给需要在本机 dsh 装配本插件的 agent/脚本读；人工装配见下一节。
> 硬约束：① **必须 disable 官方 compaction-basic 与 tool-result-pruner**（maid 接管
> 同一 ctx.compaction 服务，官方不禁用则 maid 自动旁路不生效——防呆，见日志 warn）；
> ② pnpm install 前先停 dsh（Windows native DLL 锁）；③ 同 id patch 条目整体覆盖。

**1. 定位 profile**：`<DSH_HOME>/profiles/<profile>/`；先读 `package.json`，无
`dsh.profile.bundles` 键则 profile 未初始化，先初始化再继续。

**2. 添加依赖**（二选一）：

```bash
# A. GitHub 源：CLI 自动把声明 dsh.bundle 的包加入 dsh.profile.bundles
dsh plugin --profile <profile> add github:Icstick/dsh-context-maid
# B. 本地开发：profile package.json dependencies 加 "dsh-context-maid": "link:<绝对路径>",
#    并在同文件 dsh.profile.bundles 数组追加 "dsh-context-maid"
```

⚠️ `dsh plugin add` 不会写配置条目——第 3 步必须做。

**3. 装配（profile 根 `cordis.patch.yml`，无则新建）**

> 2026-11-13（B19 R4）起，本包自带的 bundle patch 已经 disable 了官方
> `compaction-basic` 与 `tool-result-pruner`——**正常安装即可接管，这一条不再是必做项**。
> 只有下面两种情形才需要写：① 你的 profile 在更晚的位置又把它覆盖回去；②
> **agent preset 在自己的组里用 `isolate` 另挂了一份官方引擎**（那是另一个 realm，
> bundle patch 管不到，见 MAID-B23）。

如果要显式写（或需要配 config），照下例（先 disable 两个官方引擎，再挂 maid）：

```yaml
- id: compaction-basic      # 必须：官方默认引擎禁用，否则 maid 旁路
  disabled: true
- id: tool-result-pruner    # 必须：官方瘦身器禁用
  disabled: true
- id: context-maid
  name: dsh-context-maid
  config:
    auditDir: C:\path\to\context-maid   # 建议显式（默认 $DSH_HOME/context-maid）
    'trigger.userRatio': 0.4   # 可选：扁平点号键（schema 是扁平键，嵌套写法不生效）
```

**4. 安装并重启**：停 dsh → profile 目录 `pnpm install` → 重启 dsh。

**5. 验证**：对话里 `/context-maid status` 应输出
`engine: ctx.compaction = MaidCompactionEngine（maid 提供，阈值映射生效）`。

**故障速查**：status 显示 BasicCompactionEngine（官方）→ 官方没 disable，回去查第 3 步
前两条；audit 目录落在意外位置 → auditDir 未显式配置；/context-maid 命令不存在 →
commands 服务时序（插件会等待注册）或 bundle 未挂载。

## 安装与装配（重要）
> **GitHub 一键安装**：`dsh plugin --profile <name> add github:Icstick/dsh-context-maid`
> 会挂载 context-maid 条目；2026-11-13 起 bundle patch 自带 disable，**装完即接管**。
> 例外是 agent preset 用 `isolate` 另挂官方引擎的写法（B23），那一步要单独改 preset。
> auditDir 建议显式配置。


maid 接管官方引擎（继承 BasicCompactionEngine 注册为 ctx.compaction）与官方瘦身器
（ctx.toolResultPruner）——cordis 同 key 服务只能有一个提供者，因此**必须 disable 官方
实例**，否则 maid 自动进入旁路模式（防呆，见日志 warn）：

```yaml
# profile cordis.patch.yml（如 web profile）
- id: compaction-basic
  disabled: true
- id: tool-result-pruner
  disabled: true
```

然后在 profile package.json 加依赖并 insert maid：

```json
{ "dependencies": { "dsh-context-maid": "link:D:/path/to/dsh-context-maid" },
  "dsh": { "profile": { "bundles": ["dsh-context-maid"] } } }
```

```yaml
# 同一 cordis.patch.yml
- insert:
    - id: context-maid
      name: dsh-context-maid
```

重启后 `/context-maid status` 应显示 `ctx.compaction = MaidCompactionEngine（maid 提供）`。

## 配置（用户可调）

| 键 | 默认 | 说明 |
|---|---|---|
| trigger.userRatio | 0.4 | **主旋钮**：上下文阈值（占模型窗口比例）。映射官方 thresholdRatio，0.05-0.95 |
| trigger.cooldownMs | 0 | **压缩迟滞（C3，2026-10-05）**：0 = 关（默认，行为与改动前逐字一致）；设为毫秒值后，距上次**成功压缩**不足该时长的 pressure 触发会被静默跳过。`context-overflow` 永远豁免（硬约束，跳过会把 turn 撑崩）。本机用 300000（5 分钟） |
| trigger.eventSlim | true | **落地即瘦身**（M5）：step 边界对新增超预算 tool 结果增量瘦身；关掉 = 仅官方折叠压力路径内瘦身 |
| trigger.stageGate / stageGateLookback | false / 6 | **阶段门（I3，2026-12-02）**：pressure 触发时，若最近 lookback 个 surface 节点里有失败的 tool/result，这次先不压——工具刚失败、模型正要复盘时把原文压掉是最典型的「压缩前决策错」（EMNLP 2026 综述 F1）。默认关；context-overflow 永远豁免 |
| slim.thresholdChars | 4000 | tool 输出超过即内容感知瘦身（eventSlim 与官方折叠压力路径） |
| slim.headChars / tailChars | 800 / 800 | 瘦身保留预算 |
| slim.window / keepRecent | false / 3 | **全表面窗口瘦身（B20 M7，2026-11-14）**：true = surface 上最后 keepRecent 条 tool/result 完整保留，更老的超预算结果**整条换一行回取指针**（原字符数 + `session-x seq N`），不再做头尾截断。默认关——它改的是处置语义（保住的是完整语义单元，不是头尾各一段）。实测全表面扫一遍 4–28µs（200–2000 节点），不需要增量缓存 |
| sweep.enabled / aggressive | false / false | 垃圾清扫（M6）：开启后 step 边界节流识别并 stub 结构性垃圾（aggressive 档规则未扩展，保留开关） |
| fold.retainRatio | 0.16 | 压缩保留尾比例 |
| fold.incremental | false | **增量折叠（M10，2026-10-26，2026-11-13 自 W 机合入）**：true = 只压「最后一个 checkpoint 之后的增量」，已折叠的摘要不再重压（每份内容一生只折一次）；false = 官方「保留尾部、其余全压」。**默认关**——改压缩区间的机制不默认启用。只在 pressure 生效，context-overflow 强制走官方 |
| fold.growthTokens | 20000 | 增量门：增量不足这么多 token 不折（一次折叠一次 LLM 调用，太小不划算）。billion-context 的对应值是 50K 门 / 22.5K 有效下限 |
| fold.incrementalFloorRatio | 0.45 | 窗口下限：总上下文不到 窗口×该比例 时不折（避免还很空就压） |
| checkpoint.enabled / dir | true / ''（→ <auditDir>/checkpoints） | **检查点工件（B20 M3，2026-11-13）**：每次折叠落一份 `<session>-<n>.md`，把三层钉在一起（hot=摘要 / index=机械索引 / cold=ACP 原文指针）。机械通道拿不到的 intent/decisions/open 一律写「未记录」，不编。**写盘后跑机器 lint（B20 M4 层①，2026-11-14）**：字段缺失、decision 无 source、dropped 无 recover、指针枚举越界、超长/控制字符都判失败，结论写进工件尾段「## 工件自检」并落 `op=status(kind=checkpoint-lint)`。**只留痕不阻断**（折叠已提交，抛错等于用新故障掩盖旧故障）。工件段：目标 / 决策 / **踩坑与修复**（Errors and Fixes；M4 修正前它冒充 decisions，9 条 bug 修复被写成「决策」）/ 未决 / 产物（含 Files and Code 抽出的文件指针）/ 约束 / 这次丢了什么 / 下一步 / 机械索引 / 工件自检 |
| fold.minGainRatio / thrashingRuns | 0.05 / 2 | **折叠收益护栏（B20 M5，2026-11-13）**：收益 =(折叠前−折叠后)/折叠前。单次低于 minGainRatio 记 WARN，连续 thrashingRuns 次升级成 error 级日志 + `op=status(kind=fold-gain)`。**不抛错**——折叠已提交，抛出去只会用新故障掩盖旧故障 |
| heartbeat.enabled / everyMs | true / 1800000 | **心跳（B19 R2，2026-11-13）**：没到阈值、没折叠时每 30 分钟落一条 `op=heartbeat`（计量 + 阈值）。只写审计、不改压缩行为——用来把「活着但没折」和「已经死了」分开 |
| reconcile.enabled / provider / model / maxItems | false / '' / '' / 12 | **语义对账（B20 M4 层②，2026-11-14）**：折叠后把工件的 decisions/constraints 逐条交给**另一个模型**判定 kept/rewritten/lost。字面匹配证明不了「意思还在」，这一层补的就是那个。**默认关**：每次折叠多一次 LLM 调用，且没有基线之前「lost 多少算坏」没有判据。judge 必须与摘要模型不同（同模型自评有偏）；未配 provider/model 时落 skipped，不装作跑过。结果落 `op=status(kind=reconcile)`，status 报近 N 次分布（skipped 单独计数） |
| probe.enabled / maxPerKind / maxTotal | true / 6 / 24 | **探针门禁（B20 M4 层③，2026-11-14）**：折叠前从区间抽唯一答案问题（路径/命令/编号/链接/用户原话五类），折叠后拿摘要正文（含机械索引）做确定性包含判定 → 通过率。零模型成本、可重复；结果是 M6「探针通过率」的原料。**它测的是「折叠后还剩多少可检索的事实」，不测「模型能不能理解」**（那是层②）。抽不出探针就落 total=0，不编 0% |
| deref.enabled | true | **回取记账（B20 M2 剩余，2026-11-16）**：监听 `assistant/message` 里的 `tool-call`，命中本会话折叠区间（来源 = 审计库 `op=fold` 行的 `range`，按会话查、缓存 60s）即落 `op=deref`（`unit=count`，detail 带 pointer/hit/tool）。只写审计、不改行为；记账失败不阻断会话。关掉它 = 不观测，折叠与瘦身照旧 |
| fold.index.enabled / maxChars | true / 3000 | **机械索引**（B20 M1，2026-11-13）：折叠摘要后追加「## 索引（机械抽取，非模型生成）」——路径/命令/编号/链接由代码抽取，不由模型写；顶部带一行**回取指针**（`session-x seq a..b`，M2 第一刀；手动压缩路径拿不到区间时降级为只指会话）。纯追加、不改模型输出，每次落 `op=index` 审计。**预算分配（2026-11-14）**：保底一类一条 + 按权重配额（commands .35 / files .40 / ids .15 / urls .10）+ 余量回收，任何一类都不许被别的类饿死——旧写法是先到先得，真实折叠里 260 个路径把 205 条命令一条不剩地挤了出去 |
| fold.verify.enabled | true | **折叠后约束校验**（2026-09-25）：折叠前记「不可丢约束清单」摘要（PIN 集合 + sha256 稳定标识 + 注入记账），折叠后校验约束是否仍可用，`ok/partial/lost` 落审计 `op=pin`。**默认只告警不阻塞**；置 false = 不校验、不留痕，折叠行为不变 |
| pin.enabled / extra | true / [] | 钉扎软保护：折叠摘要注入高权威事实（M3）；逐轮注入由 ACP Composer 单轨承担（pin.inject 已删 0.3.0） |
| archive.enabled | true | 先归档后压缩（需 ACP） |
| summarization.provider / model | '' / '' | **摘要模型可配**（空=跟随对话模型；可填便宜模型或本地 OpenAI 兼容网关） |
| doctrine.enabled | true | **压缩准则注入（M9，2026-10-26，2026-11-13 自 W 机合入）**：在摘要指令后追加 KEEP/DROP 判据（唯一判据=下一步还需不需要；逐字保留路径/签名/错误串/决策理由/精确值；丢弃已提取结果的日志与重复读取；预算紧时按 目标>决策>产物>结论>教训 排序）。只作用于**摘要调用**，主上下文零占用；置 false = 逐字回到官方 8 段模板 |
| auditDir | $DSH_HOME/context-maid | 审计库位置 |

## 巡检

四机状态一条命令：`node scripts/fleet-check.mjs`（`--json` 给脚本用，`--only A B` 抽查）。
探针经 ssh 送到远端 node 执行，只读 `maid-sentinel/status.json` 与 `context-maid/maid.db`，
不依赖 DSH 活着。判定：引擎不是 maid = FAILED，24h 内没有 op = WARN（可能只是没会话）。

## 设计文档

完整设计（五级策展模型、模块架构、配置全表、M1-M4 里程碑、测试计划）见
[docs/design.md](docs/design.md)。

仓库级开发计划与问题登记（backlog）：[docs/DEVELOPMENT-PLAN.md](docs/DEVELOPMENT-PLAN.md)。

## 开发

```bash
node --test "test/*.test.mjs"
```

## License

MIT License。