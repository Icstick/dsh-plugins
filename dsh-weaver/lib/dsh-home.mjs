// lib/dsh-home.mjs — DSH home 解析的唯一入口。零运行时依赖（仅 node:os / node:path）。
//
// 背景（2026-09-21）
// -----------------
// dsh-weaver 此前把库根写成绝对路径：
//
//     export const DB_ROOT = 'C:\Users\Administrator\.dsh\weaver-kb\db'
//
// 这条路径绑死了**用户名与盘符**，于是在 B 机（DSH_HOME = C:\Users\ZOOT\.dsh）、
// W 机（C:\Users\NeoVox\.dsh）与云服务器（/home/ubuntu/.dsh）上必然指向不存在的
// 目录——插件装得上，但检索会静默查空库。同时它把本机用户名写进了公开仓库。
//
// 现场症状（W 机 2026-09-17 实测，当时的记录）：
//     weaver_search / weaver_read 一律返回
//       「No entries matched」或「library file not found: ...Administrator...」
//     **不是库空，是路径根本不存在**（W 机账户是 NeoVox）。
// W 机当时已就地修过一次（加 resolveDbRoot，回落 DSH_HOME > USERPROFILE/.dsh > HOME/.dsh）；
// 本文件是那次的收敛版：换用与 @deepseek-ai/dsh-home-paths 一致的回落链，
// 并补上 config.dbRoot 覆盖与 test/home.test.mjs 回归闸。
//
// 与之配套的另一个坑：若回落写成 process.env.DSH_HOME || ''，DSH_HOME 未设时
// path.join('', 'weaver-kb') 会得到**相对路径**，于是按进程 cwd 解析、静默写错地方
// （adaptive-context 2026-09-15 踩过同一个坑并同样改用本文件的做法）。
//
// 回落顺序与 @deepseek-ai/dsh-home-paths 的 resolveDshHome 一致：
//     显式入参 > $DSH_HOME（非空白，strip 后）> ~/.dsh
// **绝不回落到 cwd。**

import { homedir } from 'node:os'
import path from 'node:path'

/**
 * 解析 DSH home 绝对路径。
 * @param {Record<string, string|undefined>} [env] - 环境对象；默认 process.env（便于测试注入）
 * @returns {string} 绝对路径，永不返回相对路径
 */
export function resolveDshHome(env = process.env) {
  const raw = env?.DSH_HOME
  return raw && raw.trim() ? path.resolve(raw.trim()) : path.join(homedir(), '.dsh')
}

/** 知识库根目录：$DSH_HOME/weaver-kb。 */
export function resolveWeaverKbRoot(env = process.env) {
  return path.join(resolveDshHome(env), 'weaver-kb')
}

/** 默认库根目录（各库 .db 所在）：$DSH_HOME/weaver-kb/db。 */
export function defaultDbRoot(env = process.env) {
  return path.join(resolveWeaverKbRoot(env), 'db')
}
