#!/usr/bin/env node
/**
 * install-corpus.mjs —— 把仓里的 corpus/ 铺到 $DSH_HOME/persona/moments/
 *
 * 默认 dry-run，只列不写；--apply 才复制。已存在的同名文件会被覆盖前先报出来，
 * 不做删除（删语料是人的事）。
 *
 * 用法：node install-corpus.mjs [--apply] [--home <DSH_HOME>]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, "corpus");
const argv = process.argv.slice(2);
const APPLY = argv.includes("--apply");
const homeArg = argv.indexOf("--home");
const HOME = homeArg >= 0 && argv[homeArg + 1] ? argv[homeArg + 1] : (process.env.DSH_HOME || path.join(os.homedir(), ".dsh"));
const DEST = path.join(HOME, "persona", "moments");

if (!fs.existsSync(SRC)) { console.error("找不到 corpus/：" + SRC); process.exit(2); }
const files = fs.readdirSync(SRC).filter((f) => (f.endsWith(".md") || f === "dynamic.json") && f !== "README.md" && f !== "NOTES.md");
console.log("源：" + SRC);
console.log("目标：" + DEST + "（" + (APPLY ? "写入" : "dry-run") + "）");
let newCount = 0, overCount = 0;
for (const f of files) {
  const exists = fs.existsSync(path.join(DEST, f));
  if (exists) overCount++; else newCount++;
  if (APPLY) { fs.mkdirSync(DEST, { recursive: true }); fs.copyFileSync(path.join(SRC, f), path.join(DEST, f)); }
  console.log("  " + (exists ? "覆盖" : "新增") + "  " + f);
}
console.log("\n合计 " + files.length + " 个（新增 " + newCount + " / 覆盖 " + overCount + "）");
if (!APPLY) console.log("（dry-run，未写入。加 --apply 才真铺）");
