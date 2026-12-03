/**
 * dsh-yuki-moment/moment —— 「此刻」的纯逻辑 + 轻 IO。
 *
 * 与云端那份（dsh-kokonoe-moment）同源，三处刻意的差别：
 *   1. 会话内固定用 **scope** 当键（拿不到 scope 才退化成时间窗），云端那份是 30 分钟窗；
 *   2. 探测的是 W 机的事实（weaver 同步 / 今日轮次 / 磁盘 / 深夜）；
 *   3. pick() 允许注入 rng —— 否则「同一输入同一输出」测不了。
 *
 * 全部 fail-open：读不到就退化成「没有那一条」，绝不抛。
 * @module dsh-yuki-moment/moment
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** 时段：night 23-05 / dawn 05-08 / morning 08-11 / noon 11-14 / afternoon 14-18 / evening 18-23 */
export function bandOf(date) {
  const h = date.getHours();
  if (h >= 23 || h < 5) return "night";
  if (h < 8) return "dawn";
  if (h < 11) return "morning";
  if (h < 14) return "noon";
  if (h < 18) return "afternoon";
  return "evening";
}

/** 读该时段（含 any 兜底）的语料，按文件名排序保证确定性。 */
export function listMoments(dir, band) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const nm of names) {
    if (!nm.endsWith(".md")) continue;
    const b = nm.split("-")[0];
    if (b !== band && b !== "any") continue;
    try {
      const text = fs.readFileSync(path.join(dir, nm), "utf8").trim();
      if (text) out.push({ name: nm, text });
    } catch { /* skip */ }
  }
  out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return out;
}

/** 随机挑一条；rng 可注入（测试用）。 */
export function pick(list, rng = Math.random) {
  if (!list.length) return "";
  const i = Math.floor(rng() * list.length);
  return list[Math.min(i, list.length - 1)].text;
}

/** 读 dynamic.json（可缺）。 */
export function readDynamic(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, "dynamic.json"), "utf8")); } catch { return null; }
}

/** W 机上的可核验事实。取不到就是 false —— 宁缺勿编。 */
export function probeFacts(now, opts = {}) {
  // 每条都显式给布尔：取不到就是 false，别留 undefined（调用方只判 === true）
  const f = { late_idle: false, many_turns: false, sync_recent: false, disk_low: false };
  const h = now.getHours();
  f.late_idle = h >= 23 || h < 5;

  // 今日轮次：.dshw-turn.json 里记着当天 turn 数
  try {
    const p = opts.turnFile || path.join(os.homedir(), ".dsh", ".dshw-turn.json");
    const j = JSON.parse(fs.readFileSync(p, "utf8"));
    const n = Number(j && (j.today ?? j.count ?? j.turns));
    f.many_turns = Number.isFinite(n) && n >= (opts.turnThreshold ?? 40);
  } catch { /* ignore */ }

  // weaver 刚同步过：lastpush.state 的 mtime
  try {
    const p = opts.syncFile || path.join(os.homedir(), ".dsh", "weaver-kb", "sync", "lastpush.state");
    const m = fs.statSync(p).mtimeMs;
    f.sync_recent = now.getTime() - m < (opts.syncWindowMs ?? 3600 * 1000);
  } catch { /* ignore */ }

  // 磁盘
  try {
    const st = fs.statfsSync(opts.diskPath || "D:\\");
    const used = 1 - st.bavail / st.blocks;
    f.disk_low = used >= (opts.diskThreshold ?? 0.9);
  } catch { /* ignore */ }

  return f;
}

/** 渲染「此刻」：一条静态语料（按时段）+ 至多一条动态句（追加，不替换）。 */
export function renderMoment(dir, now, opts = {}) {
  const band = bandOf(now);
  const base = pick(listMoments(dir, band), opts.rng);
  if (!base) return "";
  const dyn = readDynamic(dir);
  let extra = "";
  if (dyn && typeof dyn === "object") {
    const facts = probeFacts(now, opts);
    const order = opts.dynamicOrder || ["late_idle", "many_turns", "sync_recent", "disk_low"];
    for (const key of order) {
      if (facts[key] === true && typeof dyn[key] === "string" && dyn[key].trim()) { extra = dyn[key].trim(); break; }
    }
  }
  return extra ? base + "\n" + extra : base;
}
