# dsh-session-pulse

DSH 左侧会话条的状态视觉 + 待决断系统通知。

| 会话状态 | 表现 |
|---|---|
| 运行中 | 整条背景一道光扫过（跑马灯） |
| 有待决断 | 橙黄呼吸灯 |
| 已完成未读 | 淡绿静底 |
| 会话最后一轮失败 | 淡红呼吸灯（信号源接线中） |

出现待决断内容时，额外发一条系统通知 —— **只在窗口不在前台时发**，你盯着屏幕的时候不打扰。

## 状态源

`ctx.uiSession.sessionStatus` —— 官方集中信号，`Map<SessionId, {running, pendingInteraction, completionUnread}>`。
approval / question / plan-review 三种 pending 都汇进这一个信号（`ui-session/src/client/index.ts:275-298`）。

## 实现要点

- 视觉走 CSS 注入 + 属性选择器。类名是哈希的不能用（`cssModules: pattern '[hash]_[local]'`）。
  可用锚点：行容器 `data-row-key="session:<id>"`（`Rows.tsx:589`）、状态点 `data-state`。
- 通知走渲染进程的 Web Notification。桌面应用主窗口对非 media 权限一律放行（`apps/desktop/src/microphone-permissions.ts`），
  所以不需要改 DSH 源码、不需要重新打包。实测 `Notification.permission === 'granted'`。
- 去重：按 `sessionId + kind + key` 幂等，pending 消失时清位。

## 开发

**改 `client.js` 后刷新页面（Ctrl+R）即可生效，不用重启桌面应用**（2026-10-03 实测）。

## 验收记录（2026-10-03）

- ✅ 服务订阅：`ctx.get('uiSession')` 拿到，快照读到全量 311 条状态
- ✅ 运行中扫光：肉眼确认
- ✅ 待决断橙黄呼吸：肉眼确认
- ✅ 通知：手动 + 自动触发均弹出，权限 granted
- ⏳ 完成淡绿：需要「会话在后台跑完」的数据条件，尚未目视
- ⏳ 失败淡红：等「最后一轮失败」的信号源接入

## 回退

profile 里删掉 `dsh-session-pulse` 那一行，或整体还原 `~/.dsh/profiles/desktop/package.json.bak-20261003-pre-session-pulse`。

依据：docs/research-20261003-dsh-gui-plugins.md
