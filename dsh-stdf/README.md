# dsh-stdf

STDF V4 二进制 ATE 测试数据解析工具，为 DeepSeek Harness 提供两个只读工具：

- `stdf_summary(file_path)` — 文件级总览：STDF 版本、记录计数、Lot 信息、器件 pass/fail 与良率、hard/soft bin 分布、各测试项结果统计。
- `stdf_query(file_path, record_type, offset?, limit?)` — 按记录类型抽取（FAR/MIR/PRR/PTR/MPR/FTR/HBR/SBR/… 或 TYP.SUB 键，或 all），markdown 表格分页输出。

## 实现

- 解析核心 `lib/stdf-format.mjs`：零依赖、纯 big-endian 读取器；支持 STDF V4-2007 常用记录族（FAR…DTR）与可选字段语义（PTR/MPR/TSR 的 OPT_FLAG bit0、FTR 的 V4-2007 尾部扩展与 RTN/PGM 数组）。
- 未知记录类型跳过并报告，绝不猜测；解析错误按记录边界重同步并列出。
- 文件访问：只读 node:fs + 大小上限（默认 256MB，config `maxFileBytes` 可调）；查询分页上限 `queryMaxRecords`（默认 200）。
- 测试（`pnpm test` / `npm test`，2026-09-10 起接入 package.json scripts）：
  - `test/stdf.test.mjs` —— 合成 fixture 覆盖记录计数、字段值、OPT_FLAG 语义、bin 分布、良率与分页渲染；
  - `test/independent.test.mjs` —— **独立编写的字节编码器**（不复用 fixture 写入器）产出的负例与边界：截断记录头、非法 REC_LEN、截断记录体、无 PRR 时不得报良率；
  - `test/tools.test.mjs` —— 工具层（经 `test/stubs/` 的 peer 依赖替身加载 index.mjs）：offset/limit 边界与错误路径。
  - 说明：裸仓库没有 node_modules，`test/stubs/hooks.mjs` 用 `node:module` 的 resolve 钩子把 `@deepseek-ai/dsh-tools` / `@deepseek-ai/schemastery` 指到替身，因此三条测试都能在无依赖环境下跑。

## 安装（web profile）

1. `~/.dsh/profiles/web/package.json`：`dependencies` 加 `"dsh-stdf": "link:D:/DSH_workspace/plugins/dsh-stdf"`，`dsh.profile.bundles` 加 `"dsh-stdf"`。
2. 在 `~/.dsh/profiles/web` 跑 `pnpm install`。
3. 重启 dsh web 服务。

## 限制

- 只支持标准 4 字节记录头（REC_LEN U2 + REC_TYP U1 + REC_SUB U1）；压缩/1KB 头形式会报错说明，不静默误读。
- C*n 字符串按 ASCII 解码；非 ASCII 字符替换为空格。
- 字段表按 STDF V4-2007 公开规范实现；厂商扩展记录（unknown）只计数不解析。
