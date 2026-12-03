# dsh-tool-defer

> DSH 本地插件 · **客户端延迟工具加载（掩码式）** · 零运行时依赖 · 不动 `D:\deepseek-harness`

把「可延迟组」——MCP 服务器（`mcp__cua__*`、`mcp__chromedevtools__*`）、浏览器扩展
（`browser_*`）、网络扩展（`web_*`）——从 agent 的可见工具集里**掩掉**，
模型用 `tool_search` 按需发现、用 `tool_load` 揭示。

本机实测收益（口径见「§5 测量」）：

| 呈现模式 | 掩掉 | 省下 |
|---|---|---|
| 原生内联（172 工具） | 123 个 / 152,088 字节（**75.6%**） | ≈ **45,515 token/请求** |
| PTC / run_code | 122 个 / 98,682 字符（SDK 成员的 **67.1%**） | ≈ **30,079 token/请求**（该次提示的 59.2%） |

新增两个发现工具只花 1,548 字节（原生口径精确值）。

---

## 1. 为什么是「掩码」而不是 provider 级 `deferLoading`

DSH 的延迟加载**管道是通的**：`defineTool({ deferLoading: true })` → `core/tools/src/index.ts:1292 schemaOf`
（`deferLoading` 在 :1302 透传）→ `core/system-prompt/src/index.ts:558 assemble`（:586-591 原样透传）
→ `core/agent-loop/src/agent.ts:271`（每步重新组装）→ `:407 buildRequest`。

**但终点被闸住**：

- `packages/llm/llm-deepseek/src/serialize.ts:87` —— 只要请求里有任何 `deferLoading`，直接
  `unsupported('deferred tool loading')`，整条路由失败。
- `packages/llm/llm-pi-ai/src/context.ts:131` —— 抛 `UNSUPPORTED_CONTENT`；
  `catalog.ts:256,269` 把上游的 `deferredToolsMode` / `supportsToolSearch` 归类为**有意不暴露**。
- `packages/llm/llm-deepseek/src/wire-types.ts:32` —— 线上协议里 `tools` 只有
  `{ name, description, input_schema }`，**根本没有 defer 字段**。

结论：本机不可能做服务端延迟加载。可行的形态只有「客户端把定义从请求里拿掉 + 提供发现入口」，
而 DSH 里现成能做这件事的公开 API 就是 `ctx.tools.restrict()`——按 agent scope 生效、活读
（`packages/core/tools/src/index.ts:1188-1229`），仓库里已有同型先例
（`packages/experimental/browser-use-runtime/src/mcp.ts:108-122`、
`packages/subagent/subagent/src/child-agent.ts:218`）。本插件走的就是这条路，**上游零改动**。

## 2. 机制

```
agent/created
   ├─ 在 agent 自己的层注册 tool_search / tool_load
   │    （自己层的注册不受掩码影响 —— index.ts:1214-1219，所以它们永远可见、永远可调）
   └─ 同步：先 lift 旧掩码 → 读完整继承视图 tools.schemas(agent) → 选命中名字
           → agent.ctx.tools.restrict({ deny })          （:1107-1134）

tools/change  → 全部已建状态的 agent 重算掩码（新增工具纳入 deny；已 load 的不回收）

tool_search(query) → 命中工具的名字 + 描述 + **完整 JSON schema**
tool_load(names[]) → 新启用名字 + **完整 JSON schema** + 剩余延迟数
```

### 2.1 三条被反方证据钉死的纪律

1. **静态掩码优先。** 掩码集合在一次会话内**只在模型显式 `tool_load` 时收缩**，绝不按需自动增删。
   理由：可见定义/顺序/掩码一变就打断 prompt cache 的前缀复用
   （`packages/core/tools/README.md:173,206`："may invalidate reuse from the first changed schema token"），
   而本机 PTC 会话实测缓存确实在用（`cacheReadTokens` 41,344 / 51,341 ≈ 80.5%）。
2. **只增不减。** `enabled` 单调增长、`deny` 单调收缩；重复 `tool_load` 同名不改变任何集合
   （见 `test/mask.test.mjs` 断言）。
3. **+1 次往返是硬代价，不假装能省掉。** `packages/core/tools/src/ptc.ts:684-692`：`run_code` 的绑定表在
   **程序启动时**按 `registry.schemas(exec.agent)` 快照，所以「先发现、后调用」在同一段程序里不可能。
   顺序永远是 **tool_search → tool_load → 下一轮调用**；两个工具因此**必须回传完整 JSON schema**，
   否则模型第二轮也写不出程序。

### 2.2 呈现模式无关

native / ptc / both 用同一份掩码清单、同一套判定，不按模式变。
这与 DSH 自己的取向一致（plan mode 的提示明说"工具目录跨模式保持不变，为了请求缓存稳定"）。

## 3. 装配

插件是纯 ESM、**零运行时依赖**（`src/` 下不 import 任何包，参数 schema 手写 JSON Schema），
所以不依赖 profile 的 `node_modules` 安装状态。

装配方式二选一（**本机活配置未改动**，由用户决定何时接）：

**A. 作为 bundle 引入**（与其它本机插件同法）

```
# 1) junction/软链到 profile 的 vendor 目录
mklink /J "%USERPROFILE%\.dsh\vendor\dsh-tool-defer" "D:\DSH_workspace\my-plugins\dsh-tool-defer"
# 2) ~/.dsh/profiles/web/package.json → dependencies 增加
#      "dsh-tool-defer": "link:../../vendor/dsh-tool-defer"
#    并在 dsh.profile.bundles 里追加 "dsh-tool-defer"
# 3) 重新 pnpm install（profile 目录）后重启 dsh
```

**B. 只用 patch 行**（`~/.dsh/profiles/web/cordis.patch.yml` 末尾追加）

```yaml
- insert:
    - id: tool-defer
      name: dsh-tool-defer
      config:
        enabled: true
        defer: [mcp__*, browser_*, web_*]
```

（其余字段走 `cordis.patch.yml` 里的默认值；同 id 的 patch entry 是**整行替换**不是合并。）

## 4. 配置

| 键 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | **逃生开关**。`false` = 完全不干预：不注册工具、不挂监听、不上掩码 |
| `defer` | `['mcp__*','browser_*','web_*']` | 掩码清单。扁平字符串键：`name` 精确、`prefix*` 前缀通配、`*` 全匹配 |
| `protect` | `['tool_search','tool_load']` | 保护清单（同通配语法），命中的名字永不被掩 |
| `searchMaxResults` | `5` | `tool_search` 默认返回条数（1–20） |
| `searchMaxChars` | `30000` | `tool_search` 返回文本字符上限，超了会明确列出被省略的工具名 |
| `loadMaxChars` | `40000` | `tool_load` 上限 |
| `descriptionMaxChars` | `600` | 单条描述截断长度 |

**硬保护（配置改不动）**：`run_code` 与 `tool_search`/`tool_load` 永远不进 deny。
前者的理由是 `index.ts:1121` 明令 `restrict()` 不得命名该保留传输（写进去会直接抛错，
整个掩码随之作废）；后两者的理由是自己层的注册本就不在 `restrictableNames` 里
（`index.ts:1124-1128`），写进 deny 同样会让 `restrict()` 抛错。

想改成只掩 MCP，把 `defer` 换成 `[mcp__*]` 即可（`test/mask.test.mjs` 有对应用例）。

## 5. 测量

脚本：`node scripts/measure.mjs`（输出留档：[`docs/measure-2026-09-25.txt`](docs/measure-2026-09-25.txt)）。
它 import 的是 `src/defer.mjs` 与 `src/index.mjs` 里**真正被注册的那份逻辑与定义**，
不是复刻；工具目录来自真实会话日志（`~/.dsh/sessions/**/session.v4.jsonl.zstd` 的
`request/header` 与 `system/message`，逐帧 zstd 解码，解码器同 research/scratch-zstd.mjs）。

### 模式 A · 原生内联（会话 `session-415a2a35…`）

```
BEFORE 工具数=172  定义 JSON 字节=201,118
  MCP cua                n=  57 chars=  106,731 share=53.1%
  other native/plugin    n=  49 chars=   49,030 share=24.4%
  MCP chromedevtools     n=  29 chars=   23,668 share=11.8%
  browser (dsh-browser)  n=  24 chars=   13,043 share=6.5%
  web_*                  n=  13 chars=    8,646 share=4.3%
可延迟组（默认清单命中）=123 个 / 152,088 字节 = 75.6%
AFTER  工具数=49  定义 JSON 字节=49,030
实测反推字符/token=3.34 ⇒ 省下 ≈ 45,515 token/请求
```

### 模式 B · PTC / run_code（会话 `session-19a9b67b…`）

```
header.tools=1  系统提示字符=166,827  SDK 块字符=147,612（占系统提示 88.5%）
BEFORE SDK 成员 n=171 合计字符=147,135
可延迟组（默认清单命中）=122 个 / 98,682 字符 = 67.1% of SDK 成员
AFTER  SDK 成员 n=49 合计字符=48,453 ⇒ SDK 块 48,930 字符（29.3% of 系统提示）
实测反推字符/token=3.28 ⇒ 省下 ≈ 30,079 token/请求（占该次提示 59.2%）
单成员开销（实测）: min=176 中位=653 max=3922
```

### 新增代价

```
tool_search  bytes=   928
tool_load    bytes=   620
合计        bytes= 1,548          （原生口径 = 精确值，直接投影真实定义）
PTC 口径：未逐字渲染 SDK 声明（渲染器是 harness checkout 里的 TS），
          按同块实测单成员开销给区间 352 ~ 7844 字符，点估计 2×中位 = 1306 字符
净收益：原生 ≈ 45,052 token/请求；PTC ≈ 27,688 ~ 29,972 token/请求
```

### 与 G 调研的交叉核对

`research-2026-09-25/scratch-sdksplit.mjs` 本轮**重跑**，输出与 G 的原文逐字一致：
`SDK members 165 | args+output chars = 144,065`、`deferrable chars = 98,682 (68.5%)`。
上面模式 B 用的是另一个会话（171 成员 / 147,135 字符），可延迟绝对值同为 **98,682**，
差在 "other native/plugin" 组（G 的会话工具少 6 个）。

## 6. 验证状态（重要）

### 已验证（可复跑）

| 项 | 证据 |
|---|---|
| 纯逻辑：通配匹配、清单选择、只增不减、渲染、预算截断 | `node --test` 17 例全绿（`test/defer.test.mjs`） |
| 装配语义：掩码生效 / 完整 schema 回传 / 只增不减 / 关开关零干预 / run_code 硬保护 / fail-open / tools/change 重算 / 多 agent 隔离 / 销毁解锁 / 配置定制 | `node --test` 13 例全绿（`test/mask.test.mjs`） |
| 模块可加载、导出齐全、零 import | `node -e "import('./src/index.mjs')"` 通过 |
| 掩码前后量级 | `scripts/measure.mjs`，原始输出留档 |

**`test/mask.test.mjs` 用的是「忠实假注册表」，不是真 DSH 工具注册表。**
它按真实实现逐条复刻本插件依赖的那部分语义（可见集算法 `index.ts:1188-1229`、
`restrict()` 校验 `:1107-1134`、`register()` 输出校验 `:1073-1098`、
restrict 同步 emit `core/scope/src/store.ts:226-266`、`ctx.tools` 按访问者重绑定 ctx
`cordis/src/service.ts:46-55` + `src/utils.ts:176`），并附行号。它**不能**替代真机验证。

### 未验证（如实声明）

1. **本插件没有在本会话内做过真机端到端验证。** 本会话跑在改动之前的 DSH 进程里，
   插件尚未装配；装配后需要**重启 dsh** 才会生效（`agent/created` 在 agent 创建时触发）。
   也就是说：**"掩码真的让 provider 收到的请求变短"这件事，本会话没有观测到**。
   本轮的"前后对比"是把插件真实的判定逻辑**套用在真实落盘的旧目录上**算出来的，
   不是在新进程里量到的。
2. **PTC 侧新增工具的 SDK 声明字符数未逐字渲染**（渲染器 `core/tools/src/ts-types.ts:297`
   是 harness checkout 里的 TS，本插件仓库不引它），只给了按实测单成员开销的区间与点估计。
3. **工具的可用性没有在真机跑过**：`tool_search` / `tool_load` 的 `execute` 只在假注册表里执行过。
4. **native 模式下模型是否真的会去搜**，是提示词工程问题，本插件没有做端到端观察。
   两个工具的描述已明确交代"先搜、再 load、下一轮才能调"，但**没有实测命中率**。
5. **对既有的第三方 restrict 的兼容**：本插件只 lift/重设**自己**返回的那个 disposer，
   不触碰别人的。这一点在代码上是自证的（`lift()` 只用自己的句柄），但没有与
   `browser-use-runtime` 同进程叠加跑过。
6. **缓存前缀行为的量化**：掩码内容不变时不会产生新的前缀失效（`agent.ts:288 toolsChanged()`
   比对的是组装后的工具列表，内容相同即无变化），这是读源码得到的结论，**未做实测**。

## 7. 回滚

三种粒度，从轻到重：

1. **软关**：配置里 `enabled: false` → 不注册工具、不挂监听、不上掩码。已有会话的下一次
   `agent/created` 起完全不干预。
2. **摘 bundle**：从 `package.json` 的 `dsh.profile.bundles` 去掉 `dsh-tool-defer`（或删掉
   `cordis.patch.yml` 里那一行 insert），重启。插件卸载时 `agent.ctx` 上的 effect 随之释放，
   `restrict()` 返回的 disposer 被调用，掩码解除。
3. **删目录**：插件自包含，`D:\DSH_workspace\my-plugins\dsh-tool-defer` 整个删掉即可，
   不留残余（没有写任何 state 文件、没有改任何既有配置、没有碰 `D:\deepseek-harness`）。

## 8. 已知代价与风险

- **+1 次模型往返**：PTC 模式下"发现 → 调用"必须跨两段程序；native 模式同理多一轮 tool call。
   这是模式内固有代价，不是实现缺陷（见 §2.1 第 3 条）。
- **模型可能根本不去搜**：延迟只是把成本从提示挪到发现上，不是免费。
- **首次掩码会打断一次前缀复用**：会话建立时目录本来就变了，这一处不可避免；
  之后只有 `tool_load` 会再打断，且**只增不减**把打断次数压到模型主动请求的次数。
- **子代理各自独立**：agent scope 之间没有父子链接（`core/agent-loop/src/agent.ts:129` 的
  `createScope(loopCtx, this)` 不带 `parent`；只有 preset 会 `bindScopeParent` 挂到 agent 上），
  所以每个 agent 各有一套掩码与揭示状态，父代理 load 过的工具子代理看不见。
  这是刻意的（掩码对所有 agent 一致），但**需要知道**。
- **fail-open 的代价**：`restrict()` 一旦抛错（例如与另一个插件抢同一批名字）就整体退让，
  一个都不掩。宁可多花 token，也不留半个掩码。

## 9. 复现

```bash
npm test                       # 30 例
node scripts/measure.mjs       # 掩码前后实测（默认扫 ~/.dsh/sessions）
node scripts/measure.mjs --limit 80 --sessions <dir>
```

## 10. 文件

| 文件 | 作用 |
|---|---|
| `src/defer.mjs` | 纯逻辑：配置归一化 / 通配匹配 / 选掩码 / 揭示计划 / 文本渲染。零 import |
| `src/index.mjs` | 接线：`agent/created` 建掩码、`tools/change` 重算、注册两个发现工具 |
| `test/defer.test.mjs` | 纯逻辑单测（17 例） |
| `test/mask.test.mjs` | 装配语义单测（13 例，忠实假注册表） |
| `test/fake-registry.mjs` | 假注册表 + 它复刻的真实行号清单 |
| `scripts/measure.mjs` | 掩码前后实测 |
| `cordis.patch.yml` | bundle 装配补丁（含默认配置） |
| `docs/design.md` | 方案与决策记录（含反方证据） |
| `docs/measure-2026-09-25.txt` | 本轮实测原始输出留档 |
| `AGENTS.md` | 仓库导航与铁律 |

## 许可

MIT。
