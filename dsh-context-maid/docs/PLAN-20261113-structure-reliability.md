---
id: DOC-PLAN-20261113-STRUCTURE-RELIABILITY
status: draft（待评审，未立项）
created: 2026-11-13
source: 本机 + B/W/C 四台实测（2026-11-13 只读取证）+ 2026-11-12 依赖断裂根因
---

# 结构层：让它可以坏，但坏了会喊（2026-11-13）

> 范围：装载/契约/心跳/降级/告警。**不改策展语义**——摘要怎么写、什么时候折、折多深，属于
> 状态化折叠那层（见 PLAN-20261113-STATE-FOLD.md）。这一层的唯一目标：任何一条失效路径都必须
> 在"我以为它在跑"之前被看见。

## 0. 一页摘要

| 项 | 现状 | 本层要做的 |
|---|---|---|
| 失效可见性 | 静默。四台机器同时停了十九天，零告警 | 哨兵 + 状态文件 + notify + 心跳 |
| 契约耦合 | 继承官方 BasicCompactionEngine 内部行为，无版本/形状检查 | 启动时契约指纹 + 不匹配即降级 |
| 装配纪律 | 靠人记得 disable 官方两行，忘了就自动旁路 | 旁路必须报错，不许只 warn |
| 跨机一致 | 各机各自装、各自死 | 一份只读巡检脚本，四台一张表 |
| 兜底 | 无。插件不在 = 一切回到官方默认（甚至没有压缩） | 明确"降级后还剩什么"并写进 status |

## 1. 取证：它到底怎么死的（2026-11-13 只读实测）

### 1.1 四台的时间线

| 机 | maid 版本 | 审计库最后写入 | 会话文件 / 总量 | 折叠证据 |
|---|---|---|---|---|
| A（DESKTOP-G4EAACD） | 0.3.0 | 2026-10-25 18:42 | 227 / 213 MB | 23 次 compaction/summary |
| B（Arknights-PRTS） | 0.3.0 | 2026-10-25 14:28 | 78 / 64 MB | 未测（需本机扫描） |
| W（STRIX-G18） | 0.3.0 | 2026-10-28 22:23（WAL 未 checkpoint） | 111 / 125 MB | 未测 |
| C（cloud-server） | 0.3.0 | 2026-11-07 16:03（WAL 2026-11-12 21:30） | 2 | 未测 |

四台同版本，几乎同一时间停止。**这不是使用波动，是系统性失效**：10 月下旬一次 DSH 升级把
`@deepseek-ai/dsh-*` 的版本推到插件 peer 上界之外，loader 吞掉 import 异常，插件整体不存在。
A 机 2026-11-12 用「peer 上界 <0.2.0-0 → <0.3.0-0」修好（commit 1ec2e26）；**B/W/C 未见同步**。

### 1.2 现在的失效面（读 `src/index.mjs` 得，非推测）

| 编号 | 失效路径 | 当前表现 | 后果 |
|---|---|---|---|
| F1 | 模块求值失败（依赖断裂 / 语法 / peer 越界） | **无任何输出** | 插件不存在，profile 里看不到痕迹，等于没装 |
| F2 | 装载后 inject 未绑定（如 2026-09-18 那类） | 构造或首调抛；loader 记一行 | 永不压缩，日志里那行没人看 |
| F3 | `ctx.compaction` 已被官方占用（忘了 disable） | `warn` + 自动旁路 | 半可用：瘦身可能还在，折叠不在 |
| F4 | 装载成功但从不触发（阈值口径 / token meter 失真） | 审计长期为空 | 与 F1 在外部表现上**完全一致** |
| F5 | 触发即抛（官方 pressure 分支 resolveModelInfo 失败早于清理） | 每次压都失败 | 长会话直接撑爆上下文 |
| F6 | 半接线（某机制注册了但无调用方） | 键在、审计无行 | 以为有保护，其实没有（P0-2 教训） |

F1 与 F4 无法从外部区分 —— 这是本层要解决的核心：**沉默和健康必须长得不一样。**

### 1.3 已存在但没被用起来的通道

- `~/.dsh/logs/notify.log`：已有 decl-drift / wv-sync / acp-memory-sync 在写，格式 `时间\t级别\t任务\t消息`。
- `~/.dsh/dsh-boot-status.json`、`fleet-state.json`：启动态与机队态已有落点。
- `/context-maid status`：命令已在，展示的是审计统计——**没有"我现在到底接管没接管"这一行**。

## 2. 设计

### S1 哨兵（maid-sentinel，独立包、零依赖、同 profile 加载）

哨兵不 import maid 的任何东西，因此 maid 死了它照样活。职责三条：

1. container ready 时断言：`ctx.compaction` / `ctx.toolResultPruner` 是否存在、构造器名是否以 `Maid` 开头、
   maid 包版本、官方 compaction 包版本。
2. 结论写两处：`~/.dsh/context-maid/maid-status.json`（机器读）与 `notify.log` 一行（人读）。
   非 ok 时级别写 `error`，正文给唯一修复动作。
3. 提供只读工具面 `maid_status`（可选，取决于工具面成本），让我在会话里一眼看到，不靠翻日志。

### S2 心跳

`compactIfNeeded` 入口写 `op=heartbeat`（节流：每会话 ≥10 分钟且压力 ≥ 阈值 80% 才写一行），
记录 `tokensBefore` / 阈值 / 是否触发。这样：

- 有 heartbeat 无 fold → 阈值问题（F4 里的"触发但不达标"）
- 无 heartbeat 无 fold → 入口没到（F1/F2/F3）
- 两者都没有且会话很长 → 沉默告警

### S3 契约指纹（降级而不是半运行）

不校验版本号，校验**形状**：必需方法存在（`compactIfNeeded`/`compactRegion`/`pruneSession`）、
`summarize` 钩子调用点仍在、事件类型与 surfaceOp 契约字段仍在（`compaction/summary` 的
`shadowedRange`/`shadowedTokenCount`、replace 相邻性）。任一项不成立：

- 不接管折叠，**保留瘦身与审计**（能降级就降级）；
- `status.json` 标 `degraded` + 差在哪一项；
- notify 一行 error。

半运行比不运行更坏——现在正是半运行的形态。

### S4 告警分级

| 级别 | 触发 | 落点 |
|---|---|---|
| error | F1/F5、契约不匹配、未接管折叠 | notify.log error + status \`level=error\` |
| warn | F3 旁路（官方占用）、连续 N 次折叠失败 | notify.log warn + status |
| info | 正常装载、心跳节流行 | 仅审计库 |

### S5 装配自动化（能消掉的失效面就别留）

目标：把"必须手工 disable 官方两行"从纪律变成代码。若 loader 允许在同一 profile 里 insert 一条
`id: compaction-basic, disabled: true` 的覆盖行，则 maid 的 bundle patch 自带它；不允许时，
退一步——哨兵检测到 F3 直接 error（不再静默旁路）。

### S6 跨机巡检

一个只读脚本（不进插件、走 ssh）：四台各跑一次，输出 机名 / maid 版本 / 官方包版本 / 装载态 /
最近一次 op 时间 / 会话文件数 / 有折叠的会话数，合成一张表。**月跑一次，贴进 work-state。**

## 3. 里程碑

| 里程碑 | 内容 | 验收判据 | 估工 |
|---|---|---|---|
| R0 基线 | 四台巡检表 + 现有失效面清单定稿 | 表能回答"每台现在接管没接管" | 0.5 天 |
| R1 哨兵 | maid-sentinel 包 + status.json + notify 行 | 把 A 机 peer 改回窄区间 → 重启后**不 import maid**，notify 里有 error 行、status 报 F1 | 1 天 |
| R2 心跳 | op=heartbeat + 沉默告警 | 人为把 userRatio 调到 0.9 → 长会话只出 heartbeat 不出 fold，status 指出阈值 | 0.5 天 |
| R3 指纹 | 形状自检 + degraded 降级 | 伪造官方包缺 `pruneSession` → 拒绝接管折叠、保留瘦身、status 标 degraded | 1 天 |
| R4 装配 | bundle 自带 disable（可行则做） | 新机按 README 装完不手工改 patch 也能接管 | 0.5 天 |
| R5 跨机 | 巡检脚本 + B/W/C 同步修复 | 四台表里 4/4 loaded 且最近 op 在 24h 内（有会话时） | 0.5 天 |

## 4. 不做

- 不重写官方压缩引擎（可以继承，但必须带指纹与降级）。
- 不做 UI（Web 端状态卡后置）；能进 notify.log 与 status 命令就够了。
- 不做自动重装修复（越自动越难查）；只做"说清楚哪里坏了"。

## 5. 风险

1. **告警通道被忽略**：notify.log 现在三条任务都在写，容易变成背景噪音。缓解：error 级要求人工确认
   （写进 agent 的启动检查），warn 才允许积压。
2. **契约指纹过严**：官方小改动就降级，等于长期半瘫。缓解：指纹只钉"我们真正依赖的行为"，
   且降级后仍保留瘦身与审计（有损但不空转）。
3. **哨兵本身也可能死**：零依赖、独立包、无 import 是最低风险形态；仍接受它可能死——所以 R0 的
   外部巡检脚本是兜底（它不依赖 DSH 活着）。

## 6. 验收（本层收口的总判据）

> 任取一条失效路径（F1-F6），制造它，重启，**不读代码、不看会话**，只看 notify.log 与
> /context-maid status，就能说出"哪一层坏了、下一步做什么"。

## 7. 进展（2026-11-13）

- **R1（哨兵）✅ 已上线**：`dsh-maid-sentinel` 独立零依赖包，写 `maid-sentinel/status.json`，
  断言 compaction/pruner 的归属；四台机全部加载。今天补了两个真问题：`agent/pre-step` 探针截断
  waterfall 链导致每轮开局即崩（`reading 'kind'`），以及 `maidDbTouched` 只看主库 mtime 在 WAL 模式下
  的假阴性（改看 `maid.db-wal`）。
- **R2（心跳）✅ 2026-11-13**：`op=heartbeat`（默认 30 分钟一条）+ `/context-maid status` 显示最近心跳，
  超过 3 小时未更新会提示「若这段时间有活跃会话，说明引擎没被调用」。**未做**：notify.log 侧的沉默告警
  （心跳断了由谁发现——目前靠 status 手看，R5 的巡检脚本可以补这一环）。
- **R5（跨机巡检）✅ 2026-11-13**：`scripts/fleet-check.mjs` + `fleet-probe.cjs`。探针通过 stdin 送进远端 node 执行，
  只读 `maid-sentinel/status.json` 与 `context-maid/maid.db`（WAL 先拷再开），**不依赖 DSH 活着、不 import 插件**。
  判定分三档：引擎不是 maid = FAILED（真坏了）；24h 内没有 op = WARN（可能只是没会话）；否则 OK。
  实测四台 4/4 OK。判定逻辑抽在 `scripts/fleet-verdict.mjs`，6 例单测覆盖每条分支。
- **R3（契约指纹 + 降级）✅ 2026-11-13**：`src/contract.mjs`。装配前验两层形状——
  compaction 要 `compactIfNeeded/compactRegion/compactNow/summarize` 四个（都是我们覆写后要调 super 的），
  pruner 要 `pruneSession`。**只钉真正依赖的行为**：钉多了官方随便加个方法我们就紧张，那是错的紧张。
  失败语义 = **fail-degraded**：该层不注册、另一层照常，同时写一条 `op=status`（`kind=degraded`，
  带缺哪个方法），`/context-maid status` 与启动日志都会显示 `DEGRADED(层名)`。
  分支判断抽成 `planRegistration` 纯函数，7 例单测覆盖「缺 compaction 不影响 pruner」等组合。
- **R4（装配自动化）✅ 2026-11-13（部分）**：bundle patch 里就地 disable `compaction-basic` /
  `tool-result-pruner`——新机装完即接管，不再要求手工改 profile patch。**边界**：只覆盖宿主平面；
  agent preset 若在自己的组里 `isolate` 另挂官方引擎（MAID-B23），那一步仍要单独改 preset。
  回归测试 `test/b19-bundle-patch.test.mjs` 守住「disable 不许被删掉」。
