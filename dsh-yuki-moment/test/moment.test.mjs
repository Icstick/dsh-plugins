import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bandOf, listMoments, pick, probeFacts, renderMoment } from "../src/moment.mjs";
import { apply } from "../src/index.mjs";

const tmp = (files) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yuki-moment-"));
  for (const [n, c] of Object.entries(files)) fs.writeFileSync(path.join(dir, n), c);
  return dir;
};

test("bandOf 边界", () => {
  const at = (h) => new Date(2026, 9, 2, h, 0, 0);
  assert.equal(bandOf(at(23)), "night");
  assert.equal(bandOf(at(2)), "night");
  assert.equal(bandOf(at(5)), "dawn");
  assert.equal(bandOf(at(8)), "morning");
  assert.equal(bandOf(at(11)), "noon");
  assert.equal(bandOf(at(14)), "afternoon");
  assert.equal(bandOf(at(18)), "evening");
});

test("listMoments：只取该时段 + any，按名排序，README 之类不误收", () => {
  const dir = tmp({
    "night-01.md": "夜一。",
    "any-01.md": "任一。",
    "morning-01.md": "早一。",
    "README.md": "这不是语料。",
    "night-02.md": "   ",
  });
  const got = listMoments(dir, "night").map((x) => x.name);
  assert.deepEqual(got, ["any-01.md", "night-01.md"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("pick：注入 rng 时可确定", () => {
  const list = [{ name: "a", text: "A" }, { name: "b", text: "B" }];
  assert.equal(pick(list, () => 0), "A");
  assert.equal(pick(list, () => 0.99), "B");
  assert.equal(pick([], () => 0), "");
});

test("renderMoment：静态句 + 至多一条动态句；目录不存在返回空串", () => {
  const dir = tmp({
    "night-01.md": "后半夜。屋里只有屏幕的光。",
    "dynamic.json": JSON.stringify({ late_idle: "这个点了，剩下的明天再说。", sync_recent: "库刚同步过一轮。" }),
  });
  const now = new Date(2026, 9, 2, 1, 0, 0);
  const out = renderMoment(dir, now, { rng: () => 0, syncFile: "D:\\nope", turnFile: "D:\\nope" });
  assert.equal(out, "后半夜。屋里只有屏幕的光。\n这个点了，剩下的明天再说。");
  assert.equal(renderMoment(path.join(dir, "不存在"), now), "");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("probeFacts：late_idle / sync_recent / many_turns 三条走真文件", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "yuki-facts-"));
  const turnFile = path.join(d, "turn.json");
  fs.writeFileSync(turnFile, JSON.stringify({ today: 55 }));
  const syncFile = path.join(d, "lastpush.state");
  fs.writeFileSync(syncFile, "abc");
  const now = new Date();
  const f = probeFacts(new Date(2026, 9, 2, 2, 0, 0), { turnFile, syncFile, syncWindowMs: 3600e3, turnThreshold: 40 });
  assert.equal(f.late_idle, true);
  assert.equal(f.many_turns, true);
  assert.equal(f.sync_recent, true);
  const f2 = probeFacts(now, { turnFile: path.join(d, "缺"), syncFile: path.join(d, "缺") });
  assert.equal(f2.many_turns, false);
  assert.equal(f2.sync_recent, false);
  fs.rmSync(d, { recursive: true, force: true });
});

test("接线：同一个 scope 只抽一次（会话内固定），换 scope 才重抽", () => {
  const dir = tmp({ "any-01.md": "A", "any-02.md": "B", "night-01.md": "C" });
  let provider = null;
  let rngCalls = 0;
  const realRandom = Math.random;
  Math.random = () => { rngCalls++; return 0; };
  const ctx = {
    logger: { info() {}, warn() {} },
    effect(fn) { fn(); },
    systemPrompt: { context(row) { provider = row.text; } },
  };
  try {
    apply(ctx, { dir, order: 150 });
    assert.equal(typeof provider, "function");
    const a1 = provider({ scope: "s-A" });
    const a2 = provider({ scope: "s-A" });
    const b1 = provider({ scope: "s-B" });
    const w1 = provider({});
    const w2 = provider({});
    assert.equal(a1, a2, "同一 scope 内必须字节不变");
    assert.equal(w1, w2, "无 scope 时按窗口固定");
    assert.equal(rngCalls, 3, "A 抽一次、B 抽一次、无 scope 抽一次；重复调用不该再抽");
    assert.ok(a1.length > 0 && b1.length > 0);
  } finally {
    Math.random = realRandom;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("fail-open：enabled:false 时不挂；语料缺失时返回空串而不是抛", () => {
  let mounted = 0;
  const ctx = { logger: { warn() {} }, effect(fn) { fn(); }, systemPrompt: { context() { mounted++; } } };
  apply(ctx, { enabled: false });
  assert.equal(mounted, 0);
  ctx.systemPrompt.context = () => { mounted++; };
  apply(ctx, { dir: "D:\\不存在的目录" });
  assert.equal(mounted, 1);
});
