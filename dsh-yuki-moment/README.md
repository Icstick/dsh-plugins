# dsh-yuki-moment —— 「此刻」

每步重装的运行时快照里，放一句**御影雪正在过的日子**（第一人称、2–4 句、无块头）。

## 为什么是这一层

身份（persona 正文）是静态的，状态（work_state）是事实。
中间缺一样：**她自己正在过的那段日子**。没有它，每次会话都从「你要我做什么」开始。

## 与 dsh-persona-state 的分工（别混）

| | persona-state | yuki-moment |
|---|---|---|
| 内容 | harness 记的**事实** | 她**自己的话** |
| 块头 | 「运行状态（harness 记的，不是她说的）」 | 无（加了就变味） |
| order | 200 | 150（落在状态块之前） |

## 配置（写在 preset 的 row 里）

| 键 | 默认 | 说明 |
|---|---|---|
| enabled | true | 关掉注入，不用卸插件 |
| dir | $DSH_HOME/persona/moments | 语料目录 |
| order | 150 | 快照排序位 |
| refreshMs | 0 | 0 = 同一个 scope 内永不重抽（**会话内固定**）；>0 则按该窗口轮换 |
| fallbackWindowMs | 1800000 | 拿不到 scope 时的退化窗口 |
| debugScope | false | 打开后第一次渲染会 log 出 scope，用来确认 scope 是不是会话级 |

## 与云端那份（dsh-kokonoe-moment）的差别

1. **会话内固定按 scope**，不是按 (scope, 30 分钟窗)。云端那份实测跨窗会换一句（23:38 any-02 → 23:41 重启后 any-03）。
2. 动态句探测的是**本机**事实：深夜 / 今日轮次 / weaver 刚同步 / 磁盘。
3. `pick()` 可注入 rng，否则「同一输入同一输出」测不了。

## 语料

`<band>-<nn>.md`：`night/dawn/morning/noon/afternoon/evening` 或 `any`；文件内容就是那句话。
`dynamic.json`：动态句表（键 = 条件名），条件在代码里判断，取不到就不触发。

铺语料：`node install-corpus.mjs`（dry-run）→ `node install-corpus.mjs --apply`。

**铁律**：只写「正在发生」，不写「上次/昨天我做过 X」（那是记忆，不该由语料编）；
舞台侧写不是事实断言（「刚从外面回来」是位置，不是行程）。

## 自测

```
node --test test/moment.test.mjs      # 7 条：时段边界 / 语料筛选 / 随机可注入 / 动态追加 / 探事实 / 接线（同 scope 只抽一次）/ fail-open
```
