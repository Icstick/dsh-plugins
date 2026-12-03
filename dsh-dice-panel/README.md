# dsh-dice-panel

DSH Web 右侧栏的「骰盘」：KP 推一次检定，玩家点一下掷，结果回流到会话。

## 现在的状态

**已实测可用（2026-09-29）**：右侧栏「骰盘」tab · 掷骰与成功等级 · 掷骰动画 · 结果回填输入框 · KP 推检定（读最新一轮回复里的 `［骰 检定名 目标值］` 标记）· 掷完自动填。

**暗骰分档已做（2026-10-01，自测 75/75）**：面板顶部多了「明骰 / 暗骰」开关，KP 推的标记也能带档位。

| 模式 | 面板显示 | 输入框 |
|---|---|---|
| 明骰 open | 完整：出目、成功等级、目标值、困难线/极难线 | 完整结果 ＋ `［骰盘］` |
| 暗骰 blind | 只显示「KP 掷了一次」（动画期间显示 `？`，不跳数字） | 只填一行 `（KP 暗骰）` |

暗骰的纪律：**真值照算、照进 history（带 `blind` 标记），只是不往面板上写**。
`resolveRoll()` 在按下那一刻就把完整结果算好（含给 log 用的完整 `line`），显示层只负责不说 —— 结果卡、历史行、动画三条路都遮。

**落盘通道已接（2026-10-01 · hostwire）**：面板掷完 → `POST /dsh-dice-panel/roll` → `lib/index.js` 追加进 `rpg/dice.log`。
明骰、暗骰都送**完整结果**；暗骰那一行由宿主打标（tag 换 `[骰盘·KP暗骰]`、行尾 `　｜ blind`）：

    2026-10-01T22:04:00.171+08:00  [骰盘·玩家掷] 侦查 1D100 = 14　目标 55 → 困难成功
    2026-10-01T22:04:00.173+08:00  [骰盘·KP暗骰] 聆听 1D100 = 4　目标 50 → 暴击　｜ blind

⚠ 宿主半侧（`lib/index.js`）**只在 DSH 启动时 import 一次 —— 改它必须重启 DSH web**，刷新页面不算数。
（`client.js` 才走热更新，两回事。）重启后一条命令验活：
`Invoke-WebRequest http://127.0.0.1:19387/dsh-dice-panel/roll -Method GET` → 405（405 = 路由在；404 = 还没重启）。

**还没做**：历史列表 / 自由骰 / 矿石病判定面板 / 多骰排队；暗骰的结果只有 log 这一条硬通道，没有第二条路。

细节见 `D:/DSH_workspace/rpg/plans/dice-panel.md`。

## KP 推的标记

    ［骰 侦查 55］        ［骰 聆听 40 奖1］        ［骰 潜行 30 罚1］
    ［暗骰 侦查 55］      ［骰 侦查 55 暗］          ← 两种暗骰写法等价

标记必须落在回复开头（`response` 是预览，有界约 120 字）。

## 自测

    node D:/DSH_workspace/_tmp/verify-dice-blind.mjs

mock `window.__ModuleLoader__` ＋ 一个有状态的假 React：真点面板上的按钮、等动画跑完、读回填结果。
覆盖明/暗两条支路（含「面板上没有出目 / 历史行也遮住 / 动画不跳数字」的泄漏扫描）、KP 推的四种标记、apply 注册序列。
`exports.__engine`（引擎与纯函数）与 `exports.__parts`（组件本体）是给它用的口子。

落盘通道自测：`node D:/DSH_workspace/_tmp/verify-dice-hostwire.mjs`（66 PASS / 0 FAIL）
—— A 段把 `lib/index.js` 装到假 ctx 上、起一条真 node:http、用真 fetch 打进去；
B 段 mock loader + 假 React，真点面板的「掷」，拦 fetch 看送出去的是什么；
C 段同一条通道打真的 `rpg/dice.log`。全量输出存 `_tmp/verify-dice-hostwire.out.txt`。

原版回归脚本：`_tmp/verify-dice-panel.mjs`。

## 技术依据（照抄的参考）

- 内置参考：`packages/client/ui-sidebar-terminal`（右侧栏里跑交互式终端，跟我们要做的最像）
- 装配参考：`D:/DSH_workspace/plugins/dsh-chibi-decor`（外部 bundle 插件的最小完整结构）
- 契约：`packages/client/ui-sidebar-right/src/client/tab-registry.ts` 的 SidebarRightTabDefinition

## 三个关键 API

- `sidebarRightTabs.register({ id, kind, title, guide })` —— 注册一种 tab 类型
- `slots.register({ name: 'sidebar.right.pane.tab', key: id }, Component)` —— 注册这种 tab 的主体
- 主体组件的 props 里自带 `inputActions` / `useInput` / `useConversation` —— **回填输入框走它**

## 设计稿

`D:/DSH_workspace/rpg/plans/dice-panel.md`（为什么做、三条链、暗骰分档、第一刀范围）
