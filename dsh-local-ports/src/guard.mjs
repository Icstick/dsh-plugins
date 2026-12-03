// dsh-local-ports/src/guard.mjs —— 2026-10-25 起改为 re-export 共享真源。
// 真源：<workspace>/_shared/guard.mjs（同一份实现供 chibi-decor / backup / 后续插件共用）。
// 保留本文件是为了不打断 diag.mjs / resume.mjs 的 import 路径与既有测试。
export * from '../../../_shared/guard.mjs'
