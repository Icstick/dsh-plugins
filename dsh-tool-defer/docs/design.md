# 设计记录 —— dsh-tool-defer

> 定稿 2026-09-25（W 机 STRIX-G18）· 上游 `D:\deepseek-harness` 零改动
> 上游调研：`D:\DSH_workspace\research-2026-09-25\G-deferred-tool-loading.md`

## 0. 一句话

DSH 的 provider 级延迟加载在本机**不可能**（协议无字段 + 序列化器拒绝），
所以本插件做**客户端掩码**：`ctx.tools.restrict()` 把可延迟组从 agent 可见集里拿走，
再补一个「发现 / 揭示」入口。收益实测 ≈ 30k（PTC）/ 45k（native）token 每请求。

## 1. 候选方案与取舍

| 方案 | 做法 | 改动面 | 结论 |
|---|---|---|---|
| **C** 目录瘦身 | 把 `mcp-cua` 行 `disabled: true` 或搬进专用 preset | 0 源文件 / 1 行配置 | 收益大（cua 一家 = 53.1%），但**能力直接消失**，模型没有补救入口 |
| **A** 本地插件掩码（本仓） | `restrict()` 掩码 + `tool_search`/`tool_load` | 新插件 1 个，上游 0 | **采用**。收益与 C 同量级，且能力可按下需取回 |
| **B** 上游 provider 接线 | 让 `deferLoading` 真的生效 | ≥6–10 个上游文件 + 大量既有断言 | **不推进**。最终仍要自己发明"揭示协议"，等于把方案 A 搬进 core，却同时触碰序列化不变量、V4 会话格式准入、缓存前缀契约三处 |

方案 A 与 C 不冲突：C 是「不要这个能力」，A 是「能力在，但不在默认视野里」。

## 2. 为什么用 `restrict()`，以及它的确切语义

选用理由（均经源码核对，行号为 2026-09-25 的 checkout）：

- **插件可用**：`restrict()` 是公开方法（`packages/core/tools/src/index.ts:1107`），不是内部钩子。
- **按 agent scope 生效**：要求 scoped ctx（`:1108-1111`），也就是 `agent.ctx`。
  同型先例 `packages/subagent/subagent/src/child-agent.ts:218` 与
  `packages/experimental/browser-use-runtime/src/mcp.ts:108-122`。
- **活读**：可见集每次读时重算（`:1188-1229`），下一次 `assemble`（`agent.ts:271`）就生效，
  不需要重建 agent。
- **只作用于继承面**：自己层的注册不受掩码影响（`:1214-1219`）。
  这条既是本插件把 `tool_search`/`tool_load` 注册进 agent 自己层的依据，
  也是它们构成硬保护的理由（写进 deny 反而会让 `restrict()` 抛错，见 §4）。

### 2.1 `agent.ctx.tools.restrict()` 为什么作用在 agent 的 scope 上

`restrict()` 内部读的是 `scopeOf(this.ctx)`（`:1108`），而 `this.ctx` 是**访问者上下文**——
cordis 的 `Service` 给每个服务实例挂了 `Tracker{ associate: name, property: 'ctx' }`
（`@deepseek-ai/cordis/src/service.ts:46-55`），服务代理在 `utils.ts:176` 处
`if (prop === tracker.property) return ctx`，即按**取用它的那个 ctx** 重绑定 `this.ctx`。
所以 `agent.ctx.tools.restrict(...)` 确实落在 agent 的 scope 上。这一条本轮专门核对过，
因为它是整个方案成立的前提。

### 2.2 掩码的算法：先 lift 再读

`tools.schemas(agent)` 返回的是**已掩码后的**可见集；直接用它会漏掉已经掩掉的名字，
掩码会提前收敛（第二次重算就再也看不见它们，无法在新工具加入时并集）。

因此同步流程固定为：

```
lift(自己的旧掩码)  →  tools.schemas(agent)  →  选命中  →  restrict({ deny })  →  记下新 disposer
```

三段之间**没有任何 await**，所以不存在"掩码暂时缺席"的可观测窗口。
`lift()` 与 `restrict()` 都会**同步** emit `tools/change`
（`core/scope/src/store.ts:260,262`），因此有一个重入护栏 `syncing`，
且护栏必须在 `ensureState()`（会 `register()` 两个工具 → 也会 emit）之前亮起。

## 3. 反方证据如何改变设计

G 调研列出的四条代价，逐条落到实现上：

1. **缓存前缀失效**（`packages/core/tools/README.md:173,206`；本机 PTC 实测缓存命中 ≈80.5%）
   → 掩码**静态优先**：一次会话内只在模型显式 `tool_load` 时收缩；
   `tools/change` 重算只在"新增"方向增长 deny，**从不自动揭示**。
   注意：重算时如果 deny 内容与上次完全相同，请求里的工具列表也没有变化
   （`agent.ts:288 toolsChanged()` 比对组装结果），不构成新的前缀失效。
2. **+1 次往返**（`core/tools/src/ptc.ts:684-692` 绑定表按程序快照）
   → 不试图在同一次调用里"发现并调用"；两个工具**都回传完整 JSON schema**，
   并把"下一轮才能用"写进工具描述。
3. **工具可见性副作用**（PTC 的 SDK 类型与执行入口同源）
   → 发现工具必须给完整 schema，而不是只给名字；`tool_load` 也再给一遍，
   避免"搜到了但第二轮写不出程序"。
4. **DSH 自身的相反取向**（plan mode："工具目录跨模式保持不变，为了请求缓存稳定"）
   → 掩码**不按呈现模式变**：native / ptc / both 共用同一份清单与同一套判定。

## 4. 硬保护名单的由来

`ALWAYS_PROTECT = ['run_code', 'tool_search', 'tool_load']`，配置改不动。
理由不是"觉得不该掩"，而是**掩了会直接抛错、把整个掩码废掉**：

- `run_code`：`index.ts:1121-1123` 明令 `restrict()` 不得命名该保留传输。
- `tool_search` / `tool_load`：注册在 agent 自己层，而 `restrict()` 要求名字出现在
  `restrictableNames`（= 继承面，`:1124-1128`），自己层不在其中。

这条在写测试时被真实打出来过：最初 `selectDeferred` 只把保护清单从配置读，
配置写 `protect: []` 时两个发现工具就会进入 deny —— 于是改成了硬保护，并补了用例。

## 5. fail-open 的边界

任何一步出错都只 `logger.warn`，绝不阻断回合。具体：

| 故障 | 处理 |
|---|---|
| `ctx.inject(['tools'])` 失败 / tools 服务没来 | 整个插件不挂载，无事发生 |
| `tools.schemas(agent)` 抛错 | 保留上一次掩码，不再重算 |
| `restrict()` 抛错 | **整体退让**：不留下半个掩码（宁可全部可见） |
| `register()` 抛错 | 只 warn，掩码照常 |
| 日志本身抛错 | 吞掉（日志不该影响主链路） |

## 6. 与 G 建议的差异

G 的方案 A 建议"在 `tools/change` 上重算，规避 `restrict()` 对未注册名的硬校验"。
本实现**额外**确定了三件事（G 未定，本轮定）：

1. 重算必须**先 lift 再读**，否则掩码会提前收敛。
2. 重入护栏要放在 `ensureState()` **之前**（注册也会 emit `tools/change`）。
3. `tool_search`/`tool_load` 是**硬保护**，不是可配置的保护清单 —— 否则自定义配置会把它们写进 deny，
   导致 `restrict()` 抛错。

G 的"未决问题：`tool_search`/`tool_load` 自己要不要在后续 reveal 中被掩掉"
→ 结论：**不掩，且不可配置**（理由同上）。

## 7. 明确不做的事

- 不做自动揭示（按使用频率/模型行为预测该 load 谁）——那正是把省下的 token 还回去的路径。
- 不按呈现模式或权限模式切换清单——与 DSH 自己的缓存取向冲突。
- 不碰 `deferLoading` 字段（本机 provider 会直接拒），不碰上游任何文件。
- 不写任何持久化状态（进程内 Map 而已），因此没有需要清理的落盘残留。
