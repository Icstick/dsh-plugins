# legacy 测试（从 dsh-knowledge-recall 原包搬来）

2026-10-25 合体后，把原包的 9 个 host 侧测试逐份搬到 `test/legacy/`，只改 import 路径
（`../src/x.mjs` → `../../src/recall/x.mjs`），**断言一行没动**。

跑法：`node --test "test/legacy/*.test.mjs"`（已在 package.json 的 test 里并入）。

- 覆盖：prestep 契约 / 召回主流程 / 搜索 / 强度 / 新鲜度 / 语义 / 调度器计量 / 别名
- **不搬** `client.test.mjs`：合体时按设计没有搬 recall 的浏览器 client（0.1.7+ 起是死 UI）
- 2026-10-25 实测：79 项中 78 通过，唯一失败项就是被排除前的 client.test.mjs
