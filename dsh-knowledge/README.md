# dsh-knowledge（知识域合体包：weaver + knowledge-recall）

> **本文前半段是历史记录**（2026-10-25 上午「部署组阶段 1.2」）：合体已经在同日下午完成，
> 代码搬进了本仓的 `src/`，entry 走子路径。现状见文末两节
> 「部署必读（合体后）」与「自包含化（2026-10-25 第二次）」。

知识域的两条 entry 收进一个 bundle：**手动查**（`weaver_search` / `weaver_read`）与**自动召回**（knowledge-recall 的注入）。
它们本来就共用同一份 weaver-kb 数据库 —— 这是本项目里「合并后能用一句话说清」最实的一组。

## 这一步做了什么，没做什么

| 做 | 没做 |
|---|---|
| 一个 bundle 里声明两条 entry（id 原样） | 不搬代码、不改模块路径 |
| 成员包从 `dsh.profile.bundles` 摘掉 | 成员包仍留在 `dependencies`（link:）里 |
| — | 不动 storage 域、不动工具名、不动 UI 开关语义 |

「合体」（代码真搬进本仓、entry 换成 `dsh-knowledge/weaver` 子路径）是第二步，**要在本组跑稳 3–7 天之后**再做。

## 落地（在 A 上）

1. `mklink /J C:\Users\Administrator\.dsh\vendor\dsh-knowledge D:\DSH_workspace\my-plugins\dsh-knowledge`
2. profile `package.json`：dependencies 加 `"dsh-knowledge": "link:../../vendor/dsh-knowledge"`；
   `dsh.profile.bundles`：把 `dsh-weaver` 与 `dsh-knowledge-recall` 两条**替换**成 `dsh-knowledge`。
3. 重启 DSH（bundle 自己的 patch 不热更，mech.md §1.5）。
4. 先跑一致性核对：`node scripts/check-against-members.mjs --member weaver=<dsh-weaver 目录> --member knowledge-recall=<dsh-knowledge-recall 目录>`

## 验收

- `weaver_search` / `weaver_read` 仍可用；knowledge-recall 仍在本轮首步注入（对比同一会话前后两轮注入文本）
- plugin-manager 里两条开关都在，且能各自单独关（id 未变的判据）
- 客户端面板（knowledge-recall 的 `dsh.client` 注入）仍在 —— **见下方风险 1**

## 已知风险（没验过，别当已解决）

1. **客户端注入可能丢**：knowledge-recall 的 package.json 带 `dsh.client.inject`。它从 bundles 摘掉后，客户端那份是否还按包发现，我没核到（app.asar 不可读，0.1.7 源码那层没读到 client 发现逻辑）。
   → 若面板消失：本组先只收 weaver，knowledge-recall 留在 bundles 里跑，等这一步单独验过再并。
2. `PLAN.md` 0.5（部署组重复插同 entry id）仍未实测 —— 本组正是它的第一个真实用例。
3. 运行时未验证：本仓只在 B 上做过静态自检，没有在真 DSH 里装载过。

## 回滚

bundles 里把 `dsh-knowledge` 换回 `dsh-weaver` + `dsh-knowledge-recall`，重启即可；成员包代码一行没动，回滚不涉及源码。


---

## 部署必读（2026-10-25 合体后）

### 本包必须有一条 node_modules 链接（2026-10-25 起改成**只链 schemastery**）

    <本包>/node_modules/@deepseek-ai/schemastery
        -> %DSH_HOME%/profiles/desktop/node_modules/@deepseek-ai/schemastery

**为什么还要一条链接**：DSH 的 loader 加载**子路径 entry**（`name: 'dsh-knowledge/weaver'`）时，
entry 模块内部的 `import '@deepseek-ai/*'` 会失败且**静默不挂载**（entry 级隔离，不报错、不提示，
只是那个功能没了）。插件真实路径在 `D:\DSH_workspace\...`，Node 按文件位置往上找，永远碰不到
任何 DSH 的 node_modules。所以凡是要靠 Node 解析的裸包名，都得从包内接上。

**为什么只剩它**：`defineTool`（原来是 `@deepseek-ai/dsh-tools`）与 `createUserMessage`
（原来是 `@deepseek-ai/dsh-llm`）已经改成包内实现，见 `src/lib/define-tool.mjs` 与
`src/lib/message.mjs`。剩下的唯一外部符号是 `Config` 用的 `schemastery` —— **它不能换成普通对象**：

- cordis 4.0.5（0.2.1-rc.2 实装）的 `resolveConfig` 是
  `if (!runtime.Config) return config; runtime.Config['~standard'].validate(config)`，
  普通对象没有 `~standard`，挂载直接抛 `TypeError: Cannot read properties of undefined (reading 'validate')`（已实测）。
- DSH 的设置界面按 `~standard.vendor === 'schemastery'` 识别可渲染的配置 schema，自己搓一个别的 vendor 等于放弃设置页。

**换机部署时**（B/C/W，装好 desktop profile 之后）：

    node scripts/link-schemastery.mjs          # 幂等：已存在且能解析就跳过
    node scripts/link-schemastery.mjs --check  # 只体检，不写盘（exit 1 = 解析不通）

脚本按顺序找 `$DSH_HOME/profiles/desktop/...`、`$DSH_HOME/profiles/*/...`、`~/.dsh/profiles/...`，
第一个 `package.json.name === '@deepseek-ai/schemastery'` 的胜出；找不到就报错退出、**不写任何东西**。

> 2026-10-25 之前这条链接是 `node_modules -> profiles/node_modules` 的**全量** junction。
> 实测那个目标目录里根本没有 `@deepseek-ai`（只有 @types/immer/zustand），
> 所以它当年也没真的解决问题；现在换成窄链接，谁被借进来一眼可见。
> 回退：`cmd /c rmdir <本包>\node_modules` 后重建全量 junction 即可（无损，链接不进 git）。

### 两个 entry 的形状差异

- `src/weaver/index.mjs`：有 `export const inject = ['tools','systemPrompt']`
- `src/recall/index.mjs`：**没有** inject；default 里不能列 inject（列了就是 ReferenceError）
两个都对 DSH loader 暴露 `export default { ... }` —— 子路径 entry 要求 default 对象。

### 证据

知识库 software-config/wv-20261025-002（双探针实测 + 本包验证）。

---

## 自包含化（2026-10-25 第二次：去掉对 @deepseek-ai/* 的运行时依赖）

### 改了什么

| 原依赖 | 现在 | 文件 |
|---|---|---|
| `@deepseek-ai/dsh-tools` 的 `defineTool` | 包内实现（参数 spec → JSON Schema、参数校验、execute/render 包装） | `src/lib/define-tool.mjs` + `src/lib/json-schema.mjs` |
| `@deepseek-ai/dsh-llm` 的 `createUserMessage` | 包内实现（`structuredClone({...input, role:'user', id:uuid})` + 深冻结） | `src/lib/message.mjs` |
| `@deepseek-ai/schemastery` 的 `z`（Config） | **保留**，靠包内窄链接解析 | `src/weaver/index.mjs`、`src/recall/index.mjs` |

entry id、工具名（`weaver_search` / `weaver_read`）、输出文本、Config 字段名与默认值全部未动。

### 自己怎么验（三条都要跑）

1. `npm test` —— 假 ctx 自测：两条 entry 能 import，`ctx.tools.register()` 收到
   `weaver_search`/`weaver_read`，`parameters` 是 **JSON Schema 形状**（根上 `required` 数组，
   属性里不带作者 DSL 的 `required: true`），并守住「源码只剩 schemastery 一个外部符号」。
2. `node scripts/link-schemastery.mjs --check` —— 链接解析体检（`~standard.vendor = schemastery`）。
3. 两条真机核对（**必须用 DSH 自带的 Electron 运行时**，普通 node 读不了 app.asar）：

       $env:ELECTRON_RUN_AS_NODE='1'
       $env:DSH_HOME='<空的临时目录>'          # mount 脚本会用到，别指真 home
       & "$env:LOCALAPPDATA\Programs\DeepSeek Harness\DeepSeek Harness.exe" test\mount-cordis.mjs
       & "$env:LOCALAPPDATA\Programs\DeepSeek Harness\DeepSeek Harness.exe" test\equiv-dsh-tools.mjs

   - `mount-cordis.mjs`：用真 cordis 4.0.5 挂载两条 entry，打印注册到的工具名与参数顶层键
     —— 顺带证明 Config 被 cordis 校验并补了默认值（dbRoot 落在临时 DSH_HOME 下）。
   - `equiv-dsh-tools.mjs`：拿真装 `@deepseek-ai/dsh-tools` 的 `defineTool` 与包内实现逐字段比对
     （parameters / output.schema / 报错措辞 / isConcurrencySafe / render / execute）。

### 实测结论（0.2.1-rc.2 + cordis 4.0.5）

- 普通对象 Config：**不可行**。挂载即 `TypeError: Cannot read properties of undefined (reading 'validate')`，
  `config={}` 与 `config=undefined` 两种都抛（cordis 只要看到 `runtime.Config` 就去取 `~standard`）。
- 完全不导出 Config：能挂，但配置原样透传、没有默认值 —— 不采用（会改掉 `maxLimit`/`dbRoot` 的默认语义）。
- schemastery Config：挂载正常，`Config({})` 补出 `dbRoot:''` / `maxLimit:50` / `defaultLimit:8`。
