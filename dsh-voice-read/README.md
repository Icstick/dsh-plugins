# dsh-voice-read

只做朗读的语音骨架（v0.1 · 2026-10-24）。

## 它是什么

`assistant/message` 事件 → 清洗 → 切句 → **epoch 队列** → Windows SAPI（离线）逐句朗读。

一条链路四个文件：

| 文件 | 职责 |
|---|---|
| `src/segment.mjs` | 朗读前清洗（去代码块/表格/链接/URL）+ 切句（合并过短、逗号处切过长） |
| `src/queue.mjs` | 带 epoch 的串行队列：bump 作废未播、连续失败上限 |
| `src/speaker.mjs` | SAPI 后端：`speak()` 可被 `cancel()` 杀掉、`synthesizeToFile()` 给自检用 |
| `src/index.mjs` | 插件入口：Config、事件挂载、打断语义 |

## 范围（明确不做）

- **不做 ASR / 麦克风 / 回声门控 / 双工打断** —— 那是 voice-mode 的整套重心，代价全花在「从扬声器回声里分辨人声」上（作者实测打断门控 0/937 帧空操作）。
- **不接云端 TTS** —— Edge 云端是未公开接口。
- **不下载模型** —— v0 只要「能把字读出来」；音色以后换 VITS/Kokoro 只改 `speaker.mjs`。

## 打断语义

- 新的 `user/message` → `queue.bump()`（作废未播）+ `speaker.cancel()`（掐掉正在播的那句）。
- 同一轮里助手分多条消息 → 按顺序读，不互相打断。
- 连续失败 `maxFailures` 次 → 放弃本轮剩余句子（防止后端坏了逐句重试烧 CPU）。
- 任何异常只 warn，不影响对话（fail-open）。

## 交互（2026-10-24 加）

默认**不自动朗读**。每条助手回复的操作栏（复制 / 点赞那一排）最右边多一个「朗读」按钮：

- 点一下 → 前端 `POST /voice-read/speak { messageId }` → 宿主从内存里取出这条消息的正文 → 合成并播放；
- 再点另一条 → 打断前一条（队列 epoch + 杀子进程）；
- 宿主只缓存**本次运行期间**出现过的消息（最近 200 条），重启前的消息点了会返回 404。

路由自带信任栅栏：只接受回环地址、Origin 必须是本机（插件自建路由默认无认证）。

## 配置

| 键 | 默认 | 说明 |
|---|---|---|
| `enabled` | `false` | 总开关（默认关，避免突然出声） |
| `engine` | `edge` | `edge` = edge-tts（自然，需联网）／`sapi` = 本机系统音色（离线，机械） |
| `edgeVoice` | `zh-CN-XiaoxiaoNeural` | edge 音色 |
| `edgeRate` | `+0%` | edge 语速（如 `+10%`） |
| `rate` | `0` | SAPI 语速 -10..10（仅 engine=sapi） |
| `voice` | `''` | SAPI 音色名（仅 engine=sapi） |
| `maxChars` | `600` | 单条消息最多读多少字 |
| `maxFailures` | `3` | 连续失败上限 |

**只念正文**：只取 `assistant/message` 里 `type === 'text'` 的块。思维链（`type === 'reasoning'`）
虽然也带 `.text`，但它不是给人听的内容——2026-10-24 实测踩过：按「有 text 就念」会把整段思考读出来。

本机 SAPI 中文音色：Huihui / Kangkang / Yaoyao（都偏机械）；edge 中文音色：Xiaoxiao / Xiaoyi / Yunjian / Yunxi / Yunxia / Yunyang。

## 装法（需要一次 DSH 重启）

1. 把本目录挂进 `<DSH_HOME>/vendor/dsh-voice-read`（与其它自研插件同法：junction / 软链）。
2. profile（`profiles/desktop/cordis.patch.yml`）的 `dependencies` 加 `dsh-voice-read`，`bundles` 加一行、`config` 里设 `enabled: true`。
3. 重启 DSH（插件只在启动时加载）。

回滚：摘掉 bundles 那行 + 重启。

## 验证

```bash
npm test              # 11/11：切句 7 条 + 队列 4 条
node scripts/demo.mjs # 合成一段 wav（不发声），打印可用音色与切句结果
```

2026-10-24 实测：demo 合成 534,288 B wav；单测 11/11 通过。

## 已知边界（v1 再改）

- 现在读的是 **assistant 的最终 message**，不是流式 token —— 所以整条回复写完才开始读。v1 可以换成 stream tap（边生成边读）。
- 只支持 Windows（SAPI）。别的平台要换 `speaker.mjs`。
- 不区分会话：所有会话的回复都会读。v1 可以加「只读当前会话」。
