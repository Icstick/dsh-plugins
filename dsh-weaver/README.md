# dsh-weaver

DeepSeek Harness 的本地知识库检索工具。以读为主，附一条 best-effort 写回。

## 工具

| 工具 | 作用 |
|---|---|
| `weaver_search` | 跨库全文检索（FTS5 + LIKE），可按库 / 游戏 / 分类 / 节点类型过滤 |
| `weaver_read` | 按 library + id 读一条；默认返回元数据、摘要与前 1200 字符，`full=true` 取全文 |
| `weaver_write` | 写入或更新一条（同 id 即更新，created_at 保留） |

## 知识库位置

留空自动推导，顺序如下：

1. `$DSH_WEAVER_DB_ROOT`
2. `$DSH_HOME/weaver-kb/db`
3. `~/.dsh/weaver-kb/db`

也可以在插件配置里显式给 `dbRoot`。**不要**写死成某一台机器的绝对路径——B/W/C 上会查空库。

九个库：`lore` / `project` / `hardware` / `software-code` / `software-config` / `web` / `work-skill` / `workflow` / `verbatim`。

`verbatim` 存的是 18,263 条明日方舟剧情原文，默认检索排除，显式传 `libraries="verbatim"` 才进。

## 安装

```bash
dsh plugin --profile desktop add dsh-weaver
```

或在 profile 的 `package.json` 里：

```json
"dsh-weaver": "link:../../vendor/dsh-weaver"
```

## 行为说明

- 检索句柄一律 `readOnly: true`，库根目录不取自模型输入。
- 命中后对实际返回的条目累加 `access_count` / `last_access`。这是写操作，失败被静默忽略，不影响检索结果。
- 2026-09-10 契约更正：工具描述不再声称 "read-only"，与实现对齐。

## 测试

```bash
node --test test/*.test.mjs
```
