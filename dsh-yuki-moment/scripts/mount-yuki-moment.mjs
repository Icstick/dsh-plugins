#!/usr/bin/env node
/**
 * mount-yuki-moment.mjs —— 把 dsh-yuki-moment 挂进 preset-yuki。
 *
 * 为什么单独跑一个进程：改的就是正在服务当前会话的那份配置，cordis 会热重载，
 * 写的那一刻正在跑的那一轮会被 dispose（千寻 2026-10-02 09:45 实测栽过一次）。
 * 所以这个脚本设计成"延迟 + 独立进程"跑，让写入落在没有回合在跑的窗口里。
 *
 * 做法：备份 → 幂等插入 → 复核（条目在 / 行数 +4 / 两处 persona 块仍逐字一致）→ 写日志。
 * 不改别的任何一行；失败就退出码非 0 并留下日志，绝不半改。
 */
import fs from "node:fs";

const argIdx = process.argv.indexOf("--cfg");
const CFG = argIdx >= 0 && process.argv[argIdx + 1]
  ? process.argv[argIdx + 1]
  : "C:\\Users\\NeoVox\\.dsh\\profiles\\web\\cordis.patch.yml";
const LOG = "D:\\DSH_workspace\\_staging\\yuki-herta-20261002\\mount-log.txt";
const ANCHOR = "          - id: persona-state";
const BLOCK = [
  "          - id: yuki-moment",
  "            name: dsh-yuki-moment",
  "            config:",
  "              order: 150",
];

const t = () => new Date().toISOString().slice(11, 19);
const log = (m) => { try { fs.appendFileSync(LOG, t() + " " + m + "\n", "utf8"); } catch {} };
const fail = (m) => { log("FAIL " + m); process.exit(1); };

log("=== mount-yuki-moment 开始 ===");
let raw;
try { raw = fs.readFileSync(CFG, "utf8"); } catch (e) { fail("读不到配置：" + e.message); }
const eol = raw.includes("\r\n") ? "\r\n" : "\n";
log("换行符：" + JSON.stringify(eol));

if (raw.includes("id: yuki-moment")) { log("已存在 yuki-moment 条目，什么都不做"); process.exit(0); }

// 备份
const bak = CFG + ".bak-" + new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14) + "-pre-yuki-moment";
try { fs.copyFileSync(CFG, bak); log("备份 → " + bak); } catch (e) { fail("备份失败，未改文件：" + e.message); }

// 幂等插入
const lines = raw.split(eol);
const idx = lines.findIndex((l) => l.trim() === ANCHOR.trim() && l.startsWith("          - id:"));
if (idx < 0) fail("找不到锚点（" + ANCHOR.trim() + "），未改文件");
const before = lines.length;
lines.splice(idx, 0, ...BLOCK);
const next = lines.join(eol);

// 复核（写之前先在内存里查一遍）
const personaBlocks = () => {
  const ls = next.split(eol);
  const grab = (re, from) => {
    for (let i = from; i < ls.length; i++) {
      if (!re.test(ls[i])) continue;
      const ind = (ls[i].match(/^ */) || [""])[0].length;
      const acc = []; let j = i + 1;
      while (j < ls.length) {
        const l = ls[j];
        if (l.trim() === "") { acc.push(""); j++; continue; }
        const k = (l.match(/^ */) || [""])[0].length;
        if (k <= ind) break;
        acc.push(l.slice(ind + 2)); j++;
      }
      while (acc.length && acc[acc.length - 1] === "") acc.pop();
      return acc.join(eol);
    }
    return null;
  };
  const a = grab(/^ {4}personaPrefix: \|-/, 0);
  const b = grab(/^ {14}prefix: \|-/, next.split(eol).findIndex((l) => l.includes("preset-yuki")));
  return { a, b };
};
const { a, b } = personaBlocks();
if (!a || !b || a !== b) fail("插入后两处 persona 块不再逐字一致，未写盘");
if (lines.length !== before + 4) fail("行数变化不是 +4，未写盘");
if (!next.includes("id: yuki-moment")) fail("插入没生效，未写盘");

// 原子写
const tmp = CFG + ".tmp";
try {
  fs.writeFileSync(tmp, next, "utf8");
  fs.renameSync(tmp, CFG);
} catch (e) { fail("写盘失败：" + e.message); }
log("已写入：persona-state 前插入 yuki-moment（order 150）；行数 " + before + " → " + lines.length);
log("persona 块长度 " + a.length + "，两处一致 ✓");
log("=== 结束（成功）===");
