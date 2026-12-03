# AGENTS.md —— dsh-tool-defer 仓库导航

> 任何 agent 在本仓库动手前先读这里。

## 这是什么

dsh-tool-defer：DSH 插件。**客户端延迟工具加载**——把「可延迟组」（MCP 服务器、
浏览器扩展、网络扩展）从 agent 的可见工具集里掩掉，模型用 `tool_search` 按需发现、
用 `tool_load` 揭示。目的：把每次请求都要付的工具定义开销从提示里拿掉。

**不是** provider 级 `deferLoading`。那条路在本机不通：DSH 管道已铺好但两个 provider
序列化器都拒绝，且 DeepSeek 线上协议没有 defer 字段。详见 `docs/design.md`。

## 结构

- `src/defer.mjs` —— 纯逻辑（配置归一化 / 通配匹配 / 选掩码 / 揭示计划 / 文本渲染）。
  零 import，可直接单测。
- `src/index.mjs` —— 接线（`agent/created` 建掩码、`tools/change` 重算、注册两个工具）。
  同样零 import（参数 schema 手写，不引 `@deepseek-ai/dsh-tools`）。
- `test/defer.test.mjs` —— 纯函数单测。
- `test/mask.test.mjs` —— 用**忠实假注册表**测装配语义（掩码生效 / schema 回传 / 只增不减 / 开关）。
- `scripts/measure.mjs` —— 用真实会话日志量掩码前后的字符与 token。
- `docs/design.md` —— 方案、反方证据、决策记录。
- `cordis.patch.yml` —— bundle 装配补丁（含默认配置）。

## 铁律

1. **静态掩码优先**。掩码集合在一次会话内**只在模型显式 `tool_load` 时收缩**，
   绝不按需自动增删。理由：掩码/定义一变就打断 prompt cache 前缀复用
   （`core/tools/README.md:173,206`），省下的 token 会被还回去。
2. **只增不减**。`enabled` 单调增长，`deny` 单调收缩；重复 load 不改变任何集合。
3. **fail-open**。任何掩码/注册故障只 `logger.warn`，绝不阻断回合；
   `restrict()` 一旦抛错就整体退让（宁可全部可见，也不留半个掩码）。
4. **零运行时依赖**。src 下不 import 任何包（含 `dsh-*`）。
   参数 schema 手写 JSON Schema；host 依赖用 `ctx.inject(['tools'], …)` 软获取。
5. **呈现模式无关**。native / ptc / both 用同一份掩码清单，不按模式变。
6. **不回传半个 schema 的发现工具**。`tool_search`/`tool_load` 必须给完整 JSON schema——
   PTC 的绑定表在程序启动时快照，"先发现后调用"在同一段程序里不可行。
7. **改行为必须补测试**，`pnpm test`（= `node --test "test/*.test.mjs"`）必须全绿。

## 常用命令

- `npm test` —— 跑单测
- `node scripts/measure.mjs` —— 量掩码前后
