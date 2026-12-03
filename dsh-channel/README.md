# dsh-channel

跨机通道域的**部署组**（阶段 1.4 第一步：只换部署单元，不搬代码）。

## 它包含什么

| entry id | 来自 | 作用 |
|---|---|---|
| intercom | dsh-intercom | 跨机直连消息：intercom_status / intercom_send / intercom_read，经 ssh 调对端 dsh-attach |
| fleet | dsh-fleet | 启动对齐 + 心跳 + 加载界面；本机开 8799 只读端口，启动时向权威源对齐并上报 |

## 为什么这样合

都靠宿主 ssh、都跨机、都怕对端不在——同一个心智单元：「这台机和别的机器说话的通道」。
生命周期不同（intercom 常驻 + 会话窗口定时器，fleet 每次启动 one-shot + unref http），
但 entry 级隔离允许共存。

## 配置在哪

intercom 的 peers/ports/session **全部在 profile 层**（profiles/desktop/cordis.patch.yml 的 - id: intercom 块）。
profile 层按 id 覆盖、整块替换；本组不改 entry id ⇒ 配置继续生效。
本文件的 patch 里**不要**再写 intercom 的 config —— 写了会形成两份真源，改错一份的表现是「文件改了、行为纹丝不动」。

## 风险

intercom 是四机通信命线。本组加载失败 = 跨机消息断（ssh 直连仍在，可手工恢复）。
回滚：profile bundles 里把 dsh-channel 换回 dsh-intercom + dsh-fleet 两行。
