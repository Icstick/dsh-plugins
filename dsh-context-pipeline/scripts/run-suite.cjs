// scripts/run-suite.cjs —— 跑两半的测试（合体包里 test/ 分成两个子树）。
//
// 用法：
//   node scripts/run-suite.cjs acp   # test/adaptive-context/**
//   node scripts/run-suite.cjs wc    # test/work-continuity/**（带 @deepseek-ai/dsh-tools 测试钩子）
//
// 两条与源仓不同的地方，都是有意的：
//   1. WC 那半要借 WC 源仓的 dsh-tools 副本才能 import（见 test/tools/wc-peers.mjs）；
//      ACP 那半**不带**这个钩子——ACP 按运行时的新工具范式写，拿 rc.8 跑只会得到假的绿。
//   2. **跳过两半各自的 client.test.mjs**：它们测的是「包级唯一 client = 本插件那张卡」这个前提，
//      合体后这个前提不成立了（一个 client 挂两张卡）。合体后的客户端覆盖在
//      test/client-merge.test.mjs：覆盖注册 id、两张卡、两个 entry id、两个标题、fail-open。
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const which = process.argv[2];

const SUITES = {
  acp: { dir: 'test/adaptive-context', extraArgs: [], recursive: true },
  wc: {
    dir: 'test/work-continuity',
    extraArgs: ['--import', pathToFileURL(path.join(ROOT, 'test/tools/wc-peers.mjs')).href],
    recursive: false,
  },
};

const suite = SUITES[which];
if (!suite) {
  console.error('用法: node scripts/run-suite.cjs <acp|wc>');
  process.exit(2);
}

/** 收集 *.test.mjs（跳过被合体取代的 client.test.mjs）。 */
function collect(dir, recursive) {
  const out = [];
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return out;
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const full = path.join(abs, entry.name);
    if (entry.isDirectory()) { if (recursive) out.push(...collect(path.join(dir, entry.name), recursive)); continue; }
    if (!entry.name.endsWith('.test.mjs')) continue;
    if (entry.name === 'client.test.mjs') continue; // 由 test/client-merge.test.mjs 接管
    out.push(full);
  }
  return out;
}

const files = collect(suite.dir, suite.recursive);
if (files.length === 0) {
  console.error('[' + which + '] 没找到测试文件');
  process.exit(2);
}
const skipped = fs.existsSync(path.join(ROOT, suite.dir, 'client.test.mjs')) ? 1 : 0;
console.log('[' + which + '] ' + files.length + ' 个测试文件' + (skipped ? '（跳过 client.test.mjs，见文件头注释）' : ''));

const args = [...suite.extraArgs, '--test', ...files.map((f) => path.relative(ROOT, f).split(path.sep).join('/'))];
const res = spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit' });
process.exit(res.status === null ? 1 : res.status);
