# dsh-context-pipeline

**ACP（dsh-adaptive-context）+ WC（dsh-work-continuity）的合体包** —— 阶段 2 合体第一步。
两个插件现在是同一个包里的两条 entry，**entry id / 存储位置 / 服务名 / 工具名一个都没变**，
所以切过来以后账本、work.db、UI 开关、profile 里同 id 的 config 覆盖全部原地继续用。

> 版本：合体包 0.1.0；来源 ACP v0.6.0、WC v0.4.0。
> 两个源仓仍然独立存在（`D:\DSH_workspace\my-plugins\{dsh-adaptive-context,dsh-work-continuity}`），
> 本包只**读**它们，不回写、不提交。

---

## 1 · 结构

```
dsh-context-pipeline/
  package.json              exports: "." / "./work-continuity" / "./client" / "./cordis.patch.yml" / "./package.json"
  cordis.patch.yml          一次 insert 两条 entry（name 分别指向上面的两个子路径）
  src/adaptive-context/     ACP 全部源码（34 个文件，原样搬，内部相对 import 不变）
  src/work-continuity/      WC 全部源码（3 个文件）
  client/acp.js             ACP 设置页源码（原 client/index.js，只把 BUNDLE_KEY 换成包名）
  client/work-continuity.js WC 设置页源码（同上）
  client/index.js           合体客户端入口：两页各包进一个函数作用域，apply(ctx) 依次激活
  lib/client.js             构建产物（唯一一份，注册 id = 包名）
  scripts/build-client.mjs  合成 lib/client.js
  scripts/preflight.cjs     启动前自检（7 类检查）
  scripts/switch-profile.cjs 生成/执行 profile 切换方案（默认 dry-run）
  scripts/link-deps.cjs     重建包内 node_modules 窄链接
  scripts/sync-from-sources.cjs 从两个源仓同步（可重复执行）
  scripts/run-suite.cjs     跑两半的测试
  test/adaptive-context/    ACP 的 55 个测试文件（相对路径已按新层级重算）
  test/work-continuity/     WC 的 8 个测试文件
  test/client-merge.test.mjs 合体客户端的行为自检（6 例，替代两半各自的 client.test.mjs）
  test/tools/wc-peers.mjs   测试专用解析钩子（见 §4）
```

### 源文件 → 合体包 映射

| 源（ACP / WC） | 合体包 |
|---|---|
| `dsh-adaptive-context/src/**` | `src/adaptive-context/**` |
| `dsh-work-continuity/src/**` | `src/work-continuity/**` |
| `dsh-adaptive-context/test/**` | `test/adaptive-context/**` |
| `dsh-work-continuity/test/**` | `test/work-continuity/**` |
| `dsh-adaptive-context/scripts/*.mjs`（除 build-client） | `scripts/adaptive-context/**` |
| `dsh-work-continuity/scripts/*.mjs`（除 build-client） | `scripts/work-continuity/**` |
| `dsh-adaptive-context/client/index.js` | `client/acp.js` |
| `dsh-work-continuity/client/index.js` | `client/work-continuity.js` |
| 两个 `cordis.patch.yml` | 合并成 `cordis.patch.yml`（两条 entry） |
| 两个 `scripts/build-client.mjs` | 合成 `scripts/build-client.mjs` |

## 2 · 两条 entry

| entry id | name（加载名） | 解析到 | 服务 | 工具 | 存储 |
|---|---|---|---|---|---|
| `adaptive-context` | `dsh-context-pipeline`（包根） | `src/adaptive-context/index.mjs` | `acp` | `acp_query` | `$DSH_HOME/acp/acp-ledger.db` |
| `work-continuity` | `dsh-context-pipeline/work-continuity`（子路径） | `src/work-continuity/index.mjs` | `work` | `work_state` / `checkpoint` | `$DSH_HOME/dsh-work-continuity/work.db` |

**id 为什么不能改**：UI 开关按 id 打；profile `cordis.patch.yml` 里 `- id: adaptive-context` /
`- id: work-continuity` 两段 config 覆盖按 id 命中（同 id 的 patch entry 是整体覆盖，不是合并）；
ACP/WC 账本里历史行的 `plugin: 'dsh-adaptive-context'` 归属标签也保持原值 —— 那是历史出处，不是当前包名。

## 3 · 客户端为什么只有一份

DSH 的 client 是**包级唯一**的：一个包只有一份 `exports["./client"]`，
`window.__ModuleLoader__.load({ id })` 里的 id 经 `stripClientSuffix()` 归一后必须等于包名。
两个设置页的源码都用顶层 `const h / FIELDS / makeSection / apply`，直接拼一起会撞名，
所以 `client/index.js` 把两页各包进一个函数作用域（`acpModule` / `workContinuityModule`），
`apply(ctx)` 依次激活，任一页抛错只 warn（fail-open）。

两页的 `BUNDLE_KEY` 都改成 `dsh-context-pipeline`：「设置 → 插件」页按 **bundle 包名**给 keyed slot 取 key
（ui-plugin-manager: `renderSlot('plugins.bundle.config', …, { entryKey: pkg.name })`），
写成旧包名卡片会挂到不存在的 bundle 上。`ENTRY_ID` 仍分别是 `adaptive-context` / `work-continuity` —— 那个不能改。

## 4 · 依赖解析（实测结论，不是推测）

两个 entry 都 import `@deepseek-ai/{schemastery,dsh-tools,dsh-llm}`（schemastery 做 Config schema；
dsh-tools 的 `defineTool`、dsh-llm 的 `createUserMessage` 是纯工具函数）。本机 2026-10-25 实测：

- `@deepseek-ai/*` **由 DSH 运行时提供**：本机 11 个**完全没有 node_modules** 的插件同样 `import '@deepseek-ai/*'`，
  照常加载（dsh-intercom / dsh-stdf / dsh-weaver / dsh-theme-plugin / dsh-usage-card …）。
- 所以**不把 dsh-tools 链进来**，尤其不能链 WC 仓那份 0.1.0-rc.8 ——
  ACP 的 `src/adaptive-context/tools.mjs` 头部记着这个坑：链到本地 rc.8 会用旧 handler 范式，
  **工具注册静默失效**（2026-09-04 真实踩过）。合体后两半都用运行时那一份。
- 唯一例外：`@deepseek-ai/schemastery` 在包内放一条窄链接（沿用 ACP 原做法）：
  `node_modules/@deepseek-ai/schemastery` → `%DSH_HOME%/profiles/<profile>/node_modules/@deepseek-ai/schemastery`。
  **换机部署必须重建**（`node scripts/link-deps.cjs --apply`，preflight 会查在不在）。

离线跑测试没有运行时，WC 那半的测试借 WC 源仓的 dsh-tools 副本（`test/tools/wc-peers.mjs`，只在该 suite 里 --import）；
ACP 那半**不带**这个钩子，免得拿 rc.8 跑新范式代码拿到假绿。

## 5 · 构建 / 自检 / 测试

```powershell
cd D:\DSH_workspace\my-plugins\dsh-context-pipeline

node scripts/sync-from-sources.cjs            # 从两个源仓同步（dry-run；--apply 才写）
node scripts/link-deps.cjs --apply            # 重建包内窄链接（换机后）
node scripts/build-client.mjs                 # 生成 lib/client.js
node scripts/preflight.cjs                    # 7 类自检，READY 才谈重启
node scripts/run-suite.cjs acp                # ACP 那半
node scripts/run-suite.cjs wc                 # WC 那半
node --test "test/*.test.mjs"                 # 合体客户端
```

preflight 查七件：manifest 可 parse、5 个 exports 目标存在、patch 两条 entry 的 name 能在 exports 里解析、
client 的注册 id / 语法 / 两个 BUNDLE_KEY、包内窄链接、两个 entry 的裸依赖（带源仓对照）、
src 与源仓是否同步（落后就提示 `sync:sources`）。

## 6 · 切换与回滚

切换 = 三处：vendor junction、profile 的 node_modules junction、profile `package.json`
（dependencies 与 `dsh.profile.bundles`）。**entry id 没变，所以 patch 那两段 config 覆盖不用动。**

```powershell
node scripts/switch-profile.cjs                      # dry-run，先看方案（默认 desktop）
node scripts/switch-profile.cjs --profile desktop --apply
```

`--apply` 会先把 profile 的 package.json 备份成 `package.json.bak-<时间戳>-pre-context-pipeline`。
**改完必须重启 DSH**（插件表在进程启动时建一次）—— 重启不在脚本里，本步也不做。

重启后四项验收：
1. 顶栏没有「包不可用」，侧栏「插件」页里能看到 ACP 与 WC 两张配置卡；
2. `acp_query` 能返回账本（ACP 服务起来了）；
3. `work_state` / `/checkpoint` 能读状态（WC 服务起来了，且工具注册没被 dsh-tools 版本坑掉）；
4. 账本目录仍是 `%DSH_HOME%/acp`、work.db 仍是 `%DSH_HOME%/dsh-work-continuity/work.db`（没有新建空库）。

**回滚**：把 `package.json.bak-*-pre-context-pipeline` 拷回 `profiles/desktop/package.json`，重启 DSH。
vendor 与 node_modules 里的合体包链接留着不碍事（旧包的两条链接也一直没删）。
headless 等其它 profile 本脚本默认不动，需要时单独跑 `--profile headless --apply`。

## 7 · 已知限制

- ACP 那半有 9 个测试文件在纯 Node 下 import 阶段就挂（缺 `@deepseek-ai/{dsh-tools,dsh-llm,cordis}`），
  与合体无关：源仓今天跑同样是这 9 个 + 1 个历史失败（`守卫 d`）。合体前后**总数一致**（见交付报告）。
- 两半各自的 `client.test.mjs` 被跳过（它们测的是「一个包 = 一张卡」的前提），
  合体后的客户端覆盖在 `test/client-merge.test.mjs`。
- 源仓里 `plugin: 'dsh-adaptive-context'` / `'dsh-work-continuity'` 这类归属标签保留原值（历史出处）。
- `dsh.compatibility` 块逐字沿用 ACP 的取值（`profiles: ["web"]`）—— 本机 desktop profile 今天就在这个块下跑。

---

## 2026-10-25 第二段：maid 并入（第三条 entry）

`dsh-context-maid` 也进了本包，作为子路径 entry：

    - id: context-maid
      name: 'dsh-context-pipeline/context-maid'

- **为什么最后进**：maid 同时消费 `acp` 与 `work` 两个服务；两半都在本包里之后，它的依赖视野才完整。
- **maid 没有客户端**（只在宿主侧做压缩/裁剪/钉住），所以 `client/index.js` 只有 ACP + WC 两份；`sync-from-sources.cjs` 对无 client 的源**跳过**而不是报缺失。
- **preflight 不再写死条数**：entry 条数从 `package.json` 的 exports 推导（子路径数 + 1 个包根）。
- **maid 的单测在本包内跑不动**（缺 `@deepseek-ai/dsh-compaction-basic` 等 peer，纯 Node 解析不到；源仓靠自带 node_modules）。运行期由 DSH 提供——WC 那份 `@deepseek-ai/dsh-tools` 就是同样的机制且已验证可用。要跑 maid 单测请回源仓。
