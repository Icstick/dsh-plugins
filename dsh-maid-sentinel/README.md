# dsh-maid-sentinel

context-maid 的哨兵。**零依赖、不 import maid**——maid 因依赖断裂或被 preset realm 遮蔽而失效时，它照样启动并报警。

## 为什么单独成包

maid 的失效形态是「模块求值失败 → loader 吞掉异常 → 插件根本不存在」。那一刻 maid 写不了任何日志、审计、状态。哨兵必须站在这条路径之外，才能把「沉默」变成「可见」。

## 它做什么

启动后延迟 `delayMs`（默认 8s，等宿主装配完服务），探测一次：

| 事实 | state | level |
|---|---|---|
| `ctx.compaction` 构造器名以 `Maid` 开头 | `ok` | info |
| 构造器名不以 `Maid` 开头（官方 compaction-basic 占位） | `bypass` | **error** |
| `ctx.compaction` 不存在 | `absent` | **error** |

结论写到两处：

- `<DSH_HOME>/maid-sentinel/status.json`（原子写，机器读）
- `<DSH_HOME>/logs/notify.log` 追加一行 `ISO\tlevel\tmaid-sentinel\t消息`（人读，与 decl-drift / wv-sync 同一通道）

## 装配

1. 把本包放进 `<DSH_HOME>/vendor/dsh-maid-sentinel`
2. profile 的 `package.json` 加 `"dsh-maid-sentinel": "link:../../vendor/dsh-maid-sentinel"`
3. 在 `node_modules` 里建同名符号链接（或跑一次 install）
4. 把 `dsh-maid-sentinel` 加进 profile 的 bundles 列表，让它的 `cordis.patch.yml` 生效
5. 重启 DSH

## 判据

- 想验证 `bypass`：把 preset 里那行 compaction-basic 留着，看 status.json 是否 `level=error`
- 想验证 `absent`：临时 disable 掉 maid 与官方两行，看是否报 `absent`
- 想验证 `ok`：maid 正常接管时，status.json 应为 `state=ok`

## 不做

- 不修任何东西（只报告，不自动重装/重启）
- 不做 UI
- 不碰 maid 的状态与配置
