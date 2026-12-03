# maid 依赖对齐 0.2.2-rc.2（2026-11-13）

## 现象

`context-maid` 这条 entry 在 `--dump-config` 里完整（id / name / inject / config 全在），
运行时却**没有 fiber**、`/context-maid` 命令也不出现，而界面与日志上没有任何报错。
从 2026-11-08 记到 11-12，四天里查过配置合成、patch 合并语义、子路径解析、
inject 服务名，全部排除。

## 根因

`loader.Entry._init()` 的第一句是 `await this.parent.tree.import(...)`，抛错后只走
`this.ctx.logger.error(error)` 然后 `return`——**不崩、不提示、不建 fiber**。
所以「模块没加载」这件事在外观上和「插件坏了」完全一样。

把它逼出来的办法（可复用）：在一条**已加载**的 entry 的 `apply()` 里
`setTimeout` 八秒后遍历 `ctx.loader.entries()`，对 `disabled === false && !fiber` 的
entry 手动调 `e.init()` 并把 `tree.import()` 的异常原样落盘。实际拿到的原文：

```
The requested module '@deepseek-ai/dsh-llm' does not provide an export named 'assertNever'
file:///.../dsh-context-maid/node_modules/.pnpm/@deepseek-ai+dsh-compaction_4ee.../
  node_modules/@deepseek-ai/dsh-compaction-basic/lib/index.js:3
```

maid 的依赖树停在 **0.1.0-rc.8**，运行时是 **0.2.2-rc.2**。跨大版本后
`assertNever` 从 `@deepseek-ai/dsh-llm` 搬到了 `@deepseek-ai/dsh-util-values`，
旧版 `dsh-compaction-basic` 仍按老地址做**静态 import**，ESM 链接阶段直接 SyntaxError。

## 修法

不改 maid 源码，换依赖来源：

1. `my-plugins/_maid-deps` 下新建 package.json，装 0.2.2-rc.2 的
   `dsh-compaction-basic` / `dsh-compaction-tool-result-pruner` / `dsh-llm`；
   `schemastery` **锁 3.18.5**——不锁会装 3.19.0，与 profile 里那份不是同一实例，
   `z.object` 的 schema 判定会对不上。
2. `scripts/link-deps.cjs` 的 `MAID_SRC` 改指 `_maid-deps/node_modules/@deepseek-ai`，
   跑 `node scripts/link-deps.cjs --apply` 重建三条 junction。
3. 重启 DSH。

## 验证

- `node --check` + 系统 Node 与 Electron Node 两条路径下 `import()` 均返回
  `Config, apply, default, inject, name`
- 重启后 `~/.dsh/context-maid/maid.db-shm` 的 mtime 变成启动后 2 秒
  （SQLite 连接建立才会写它；此前半个月停在 11-08）
- `/context-maid` 命令出现在命令列表

## 换机 / 重装注意

这三条是**手工 junction**，不在 pnpm-lock 里，`pnpm install` 不会带上。
新机器上必须：建 `_maid-deps` 并 `npm install` → 跑 `link-deps.cjs --apply`。
忘了这一步，症状就是这次的原文：entry 在、没 fiber、无报错。

## 同类盲区

同一次 dump（266 个 entry）里还有一个 `disabled === false && !fiber`：
`dsh-cuigengji-plugin`，错误是 `Cannot find package '@modelcontextprotocol/sdk'`。
同一类静默失败，尚未处理。
