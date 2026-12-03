# dsh-session-tab

在**右侧栏打开任意一个会话**，和中屏并排看两个会话。

## 用法

左栏任意会话上**右键 →「在右栏打开」** —— 右栏出现一个页签，里面就是那个会话。

## 为什么不做「中屏左右各半」

中屏的 `main` 面板由 AppFrame **单选渲染**（`activePanelId ?? 'conversation'`），插件只能靠**遮蔽**随附会话面板来占据它。
2026-10-03 实测走过那条路：遮蔽之后 `conversation.content` 工厂只返回空 ——
因为被遮蔽的那个面板在渲染时**还提供一批上下文**（视图状态、宽度控制、composer chain 那一套），
遮蔽者只拿得到工厂的一半，另一半没有替代品。表现是「框架不报错、插件不报错、渲染出来是空的」。

`conversation.content` 也只暴露 `views` 和 `widthControls` 两个局部位，**没有分栏扩展点**。

顺带查过社区那个 `dsh-multi-chat`（多窗口墙）—— 它扫端口发现多个 DSH 实例、用 iframe 排网格，
是「多个应用实例的墙」，不是「一个应用里两个会话」，绕开了这个问题。

## 走的接缝（照随附包 ui-plan / ui-subagent 的写法）

| 做什么 | 接缝 |
|---|---|
| 注册页签类型 | `ctx.sidebarRightTabs.register({ id, kind, patterns, priority, canOpen, title })` |
| 页签内容 | `slots.register({ name: 'sidebar.right.pane.tab', key })` |
| 页签标题 | `slots.register({ name: 'sidebar.right.pane.tab.title', key })` |
| 打开 | `ctx.sidebarRight.openResource('dsh-resource://session-tab/<sessionId>')` |
| 入口 | `sidebar.workspaces.session.menu.item` 里一个 menu item |

会话内容的渲染照 `ui-subagent/src/client/sidebar-chat/index.tsx:128-148`：

```js
renderFactorySlot('conversation.content', { variant: 'embedded', phase, hero }, {
  slots: { views: FixedChatView },   // FixedChatView 渲染 conversation.session 的 chat 视图
})
```

每个页签用**显式 `SessionProvider`** 绑到自己那个 session 上（引用走 `sessions.retain(target, { source: 'sessionTab' })`，
卸载时 release）。

## 已知边界

- 只有 page 级入口（会话右键菜单）；没做快捷键
- `phase` 固定 `active` / `hero: false`，没有按会话状态推导（`ui-subagent` 那段推导没抄）
- 右栏宽度由 DSH 自己决定，插件不控制
- 同一个会话可以在右栏开多个页签

## 开发

**改 `client.js` 后刷新页面（Ctrl+R）即可生效**；**新增插件**才需要重启应用。
