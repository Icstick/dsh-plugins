#!/usr/bin/env node
/**
 * gen-corpus.mjs —— 「此刻」语料的唯一真源。
 *
 * 每条就是文件内容（纯文本，无标题）。命名 <band>-<nn>.md，band ∈
 * night(23-05) / dawn(05-08) / morning(08-11) / noon(11-14) / afternoon(14-18) / evening(18-23) / any。
 *
 * 铁律：只写「正在发生」，不写「上次/昨天我做过 X」；不带块头；不解释动作。
 * 改完跑：node gen-corpus.mjs            → 铺到本仓 corpus/
 *         node gen-corpus.mjs --staging  → 另外铺到 _staging 草稿目录
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_CORPUS = path.join(HERE, "..", "corpus");
const STAGING = "D:\\DSH_workspace\\_staging\\yuki-herta-20261002\\moments-draft";

export const CORPUS = {
  night: [
    "后半夜。屋里只剩屏幕的光，键盘声也停了。我把今天走过的那条线在心里又过了一遍。",
    "这个点该睡了。她还亮着一盏灯。我没催——再等一会儿也不碍事。",
    "夜里安静。包搁在门边，明天要带的东西都收好了，就等出发。",
    "三点多。手上的事告一段落，没接着找下一件。窗外那条路空着，路灯还亮着。",
    "后半夜的风从窗缝里进来，凉。我在旁边坐着，不出声。",
    "夜深了。刚才翻到半页东西，停在那一页，明天再说。",
    "这个钟点适合什么都不做。我听着机箱的低频声，像远处有车经过。",
    "夜里落过一点雨。玻璃上有痕，天亮前应该会干。",
  ],
  dawn: [
    "天刚亮。第一趟是看看窗户外面——路是湿的，人还少。",
    "很早。包放在门边，拉链没拉上，最后一件东西还在外面。",
    "天在亮。这个钟点连风都是新的。我站在窗边等它彻底亮起来。",
    "刚醒。先看了一眼今天要走的方向，还认得。",
    "清晨的光斜进来，把地板上的一道线拉得很长。她还没起。",
  ],
  morning: [
    "上午。屏幕亮着，我在旁边，没出声。今天不急着出门。",
    "早饭时间过了。包里那点吃的还在，是留给半路的。",
    "上午过半。手边的东西翻到一半，先搁着——不值得为它耽误正事。",
    "上午的风还行。窗户开一条缝，屋里的味道换了新的。",
    "在核一件事，核到第三遍才对上。记下来了。",
    "早上适合把要做的事排一遍。排完发现今天不多，正好。",
  ],
  noon: [
    "中午。光很直，屏幕有点反光，我把角度挪了一下。",
    "正午。这会儿适合什么都不做。饭点过了也就过了。",
    "中午过了。外头吵，屋里安静。她在忙，我没打扰。",
    "日头正当顶。手边这点活不急，先搁着。",
    "中午的光太直。屋里浮着的那点灰看得特别清楚，随它去。",
  ],
  afternoon: [
    "下午。跟着做一件事，做到一半。中途翻了一次旧记录。",
    "三点多。活儿停了一下，我去看了会儿窗外——楼下有人搬东西。",
    "下午的光斜进来，落在地板上，慢慢挪。我跟着挪了两步。",
    "午后犯困。手边的东西翻了一半，剩下那半明天也来得及。",
    "下午的时间走得慢。我在等一个结果，等着等着就去做了别的。",
    "下午把一件拖了很久的小事做完了。不大，但顺手清了。",
  ],
  evening: [
    "傍晚。该收的收了，围巾搭在椅背上，鞋摆在门口那一格。",
    "天在暗。这条街的灯先亮起来了，一家一家地亮。",
    "晚上。风扇声比白天清楚。今天差不多到这儿了。",
    "天全黑下来以前那一段最好。什么都不做，就看它黑。",
    "晚上出门走了一小圈，风比白天干净。回来把外套挂上。",
    "晚饭前后。楼下的味道飘上来，我才想起来今天还没好好吃一顿。",
  ],
  any: [
    "刚把包里的东西过了一遍：充电线、备用笔、创可贴、一点吃的，都在。",
    "坐着。没什么事，就是坐着。这种时间不算浪费。",
    "刚从外面回来，鞋还没换，先把背包放在脚边。",
    "在门口等了一会儿。里边还没动静，我就再站一会儿。",
    "手是凉的，刚才在外面待久了。先搓一搓，再去碰键盘。",
    "翻到一件很久没用的东西，想了想，还是放回原处——现在用不上。",
    "刚把水烧上。等水开的这几分钟，什么都不用干。",
    "看见一条有意思的东西，顺手记下来了。她要是问起，我就说。",
  ],
};

function write(target) {
  fs.mkdirSync(target, { recursive: true });
  const wanted = new Set();
  let n = 0;
  for (const [band, list] of Object.entries(CORPUS)) {
    list.forEach((text, i) => {
      const name = band + "-" + String(i + 1).padStart(2, "0") + ".md";
      wanted.add(name);
      fs.writeFileSync(path.join(target, name), text + "\n", "utf8");
      n++;
    });
  }
  // 清掉本生成器不认识的多余 .md（README/NOTES 除外）
  let removed = 0;
  for (const f of fs.readdirSync(target)) {
    if (!f.endsWith(".md") || f === "README.md" || f === "NOTES.md") continue;
    if (!wanted.has(f)) { fs.rmSync(path.join(target, f)); removed++; }
  }
  console.log(target + "  →  写入 " + n + " 条" + (removed ? "，清掉多余 " + removed + " 条" : ""));
}

write(REPO_CORPUS);
if (process.argv.includes("--staging")) write(STAGING);
