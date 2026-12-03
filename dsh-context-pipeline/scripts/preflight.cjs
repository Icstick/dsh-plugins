// scripts/preflight.cjs —— 合体包自检（重启 DSH 之前跑；换机部署也跑）。
//
// 为什么要有：DSH 对插件加载失败是**静默**的（顶栏只显示「包不可用」/条目 pending），
// 一次 typo 就要重启一轮才能发现。这里把能在启动前查的都查掉。
//
// 查七件：
//   1. package.json 能否 parse，name/version/exports 是否齐全
//   2. exports 每个目标文件是否存在；. / ./work-continuity / ./client / ./cordis.patch.yml / ./package.json
//   3. cordis.patch.yml 里每条 entry 的 name 能否在 exports 里解析到（子路径 entry 的关键）
//   4. lib/client.js：存在、注册 id = 包名、语法可编译；两个页面源码的 BUNDLE_KEY 是否已改成包名
//   5. 包内 node_modules 窄链接（@deepseek-ai/schemastery）在不在
//   6. 两个 entry 的裸依赖能否按**真实路径**解析；解析不到的，用两个源仓做对照——
//      源仓今天也解析不到 = 运行时另有提供者（实测：11 个零 node_modules 的插件同样 import @deepseek-ai/*），
//      不算本包缺陷；只有「源仓能解析、本包不能」才算 FAIL
//   7. src 与两个源仓是否同步（落后就提示跑 sync:sources）
//
// 用法：node scripts/preflight.cjs [--json]
// 退出码：0 = READY，1 = NOT-READY
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const PKG_ROOT = path.resolve(__dirname, '..');
const SOURCES = {
  'adaptive-context': 'D:/DSH_workspace/plugins/self/dsh-adaptive-context',
  'work-continuity': 'D:/DSH_workspace/plugins/self/dsh-work-continuity',
};
const jsonMode = process.argv.includes('--json');
const results = [];
const line = (ok, label, detail, warn = false) => results.push({ ok, warn, label, detail: detail ?? '' });
const say = (...args) => { if (!jsonMode) console.log(...args); };

const read = (rel) => fs.readFileSync(path.join(PKG_ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(PKG_ROOT, rel));

// ---- 1/2. manifest + exports ----------------------------------------------
let pkg = null;
try {
  pkg = JSON.parse(read('package.json'));
  line(true, 'manifest', pkg.name + '@' + pkg.version);
} catch (error) {
  line(false, 'manifest', 'package.json 解析失败：' + String(error && error.message ? error.message : error));
}

const REQUIRED_EXPORTS = ['.', './work-continuity', './client', './cordis.patch.yml', './package.json'];
const exportTarget = (key) => {
  const entry = pkg && pkg.exports ? pkg.exports[key] : undefined;
  if (entry === undefined) return undefined;
  return typeof entry === 'string' ? entry : (entry.default || entry.types);
};

if (pkg) {
  for (const key of REQUIRED_EXPORTS) {
    const target = exportTarget(key);
    if (!target) { line(false, 'exports[' + key + ']', '缺失'); continue; }
    const ok = exists(target);
    line(ok, 'exports[' + key + ']', target + (ok ? '' : '  <- 文件不存在'));
  }
}

// ---- 3. patch entries ------------------------------------------------------
let entries = [];
try {
  const patch = read('cordis.patch.yml');
  const ids = [...patch.matchAll(/^\s*-\s*id:\s*(\S+)\s*$/gm)].map((m) => m[1].replace(/^['"]|['"]$/g, ''));
  const names = [...patch.matchAll(/^\s*name:\s*(\S+)\s*$/gm)].map((m) => m[1].replace(/^['"]|['"]$/g, ''));
  entries = ids.map((id, i) => ({ id, name: names[i] }));
  // entry 条数与 id 不再写死：从 package.json 的 exports 推导（除 client / patch / manifest 之外的子路径）
  // 2026-10-25 第二段：maid 并入后从 2 条变 3 条，写死会出现「预检红、实际正常」的假警报。
  const reserved = new Set(['.', './client', './cordis.patch.yml', './package.json']);
  const wantSubs = pkg ? Object.keys(pkg.exports || {}).filter((k) => !reserved.has(k)) : [];
  // 期望条数 = 子路径 export 数 + 1（包根 entry，id 固定为 adaptive-context）
  const wantCount = wantSubs.length + 1;
  if (entries.length !== wantCount) {
    line(false, 'patch.entries', '期望 ' + wantCount + ' 条 entry（子路径 ' + wantSubs.length + ' + 包根 1），实际 ' + entries.length);
  }
  if (!entries.some((e) => e.name === (pkg && pkg.name))) {
    line(false, 'patch.rootEntry', '缺包根 entry（name 应等于 ' + (pkg && pkg.name) + '）');
  }
  const slugOf = (sub) => sub.replace(/^\.\//, '');
  for (const want of wantSubs) {
    const wantId = slugOf(want);
    if (!entries.some((e) => e.id === wantId)) line(false, 'patch.entry#' + wantId, '缺这条 entry');
  }
  for (const entry of entries) {
    if (!pkg) break;
    let sub = null;
    if (entry.name === pkg.name) sub = '.';
    else if (entry.name.startsWith(pkg.name + '/')) sub = './' + entry.name.slice(pkg.name.length + 1);
    if (sub === null) { line(false, 'patch#' + entry.id, 'name 不在本包名下：' + entry.name); continue; }
    const target = exportTarget(sub);
    const ok = Boolean(target) && exists(target);
    line(ok, 'patch#' + entry.id, entry.name + ' -> exports[' + sub + '] ' + (target || '(无此 export)') + (ok ? '' : '  <- 解析不到'));
  }
} catch (error) {
  line(false, 'patch', 'cordis.patch.yml 读取失败：' + String(error.message || error));
}

// ---- 4. client bundle ------------------------------------------------------
try {
  const bundle = read('lib/client.js');
  const idLine = /id:\s*"([^"]+)"/.exec(bundle);
  const idOk = Boolean(idLine) && idLine[1] === pkg.name;
  line(idOk, 'client.id', (idLine ? idLine[1] : '(没找到 id)') + (idOk ? '' : '  <- 必须等于包名 ' + pkg.name));
  try { new Function(bundle); line(true, 'client.parse', bundle.length + ' bytes'); }
  catch (error) { line(false, 'client.parse', '语法错误：' + String(error.message || error)); }
  for (const rel of ['client/acp.js', 'client/work-continuity.js']) {
    const src = read(rel);
    const hit = src.includes("'" + pkg.name + "'");
    line(hit, 'client.key#' + path.basename(rel), hit ? 'BUNDLE_KEY = ' + pkg.name : 'BUNDLE_KEY 没改成包名（插件页卡片会挂错 bundle）');
  }
} catch (error) {
  line(false, 'client', 'lib/client.js 读不到：' + String(error.message || error) + '（先跑 node scripts/build-client.mjs）');
}

// ---- 5. 包内窄链接 ---------------------------------------------------------
const linkRel = 'node_modules/@deepseek-ai/schemastery';
try {
  const p = path.join(PKG_ROOT, linkRel);
  const st = fs.existsSync(p);
  const target = st ? (fs.realpathSync(p) || '(?)') : '';
  line(st, 'link', linkRel + (st ? ' -> ' + target : '  <- 缺失；换机/重装后要重建（见 README）'));
} catch (error) {
  line(false, 'link', linkRel + ' 检查失败：' + String(error.message || error));
}

// ---- 6. 裸依赖解析（带源仓对照）-------------------------------------------
const BARE = /from\s+['"](@[^'"]+)['"]/g;
function bareImportsOf(dir) {
  const found = new Set();
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(full); continue; }
      if (!/\.(mjs|js)$/.test(e.name)) continue;
      for (const m of fs.readFileSync(full, 'utf8').matchAll(BARE)) found.add(m[1]);
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return [...found].filter((s) => s.startsWith('@deepseek-ai/'));
}
function probe(dir, specifiers) {
  if (!specifiers.length) return {};
  const script = 'const out={};for(const s of ' + JSON.stringify(specifiers) + '){try{out[s]=import.meta.resolve(s)}catch(e){out[s]="MISSING"}};console.log(JSON.stringify(out))';
  const raw = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: dir, encoding: 'utf8' });
  return JSON.parse(raw);
}
const mergedImports = {
  'adaptive-context': bareImportsOf(path.join(PKG_ROOT, 'src/adaptive-context')),
  'work-continuity': bareImportsOf(path.join(PKG_ROOT, 'src/work-continuity')),
};
const control = {};
for (const [slot, src] of Object.entries(SOURCES)) {
  control[slot] = probe(src, mergedImports[slot] || []);
}
// 运行时提供者集合：只要有一半「源仓今天也解析不到」，就说明这个 specifier 是 DSH 运行时塞进来的
// （实测：11 个零 node_modules 的插件同样 import @deepseek-ai/*，照样能加载）。
// 同一个 specifier 在另一半解析不到，就不是本包的缺陷——不能拿「另一半有本地副本」当判据。
const runtimeProvided = new Set();
for (const [slot, specs] of Object.entries(mergedImports)) {
  for (const spec of specs) {
    const there = control[slot][spec];
    if (!there || there === 'MISSING') runtimeProvided.add(spec);
  }
}
for (const [slot, specs] of Object.entries(mergedImports)) {
  const got = probe(path.join(PKG_ROOT, 'src', slot), specs);
  for (const spec of specs) {
    const here = got[spec];
    const there = control[slot][spec];
    if (here && here !== 'MISSING') { line(true, 'dep#' + slot + '/' + spec, here); continue; }
    if (runtimeProvided.has(spec)) {
      const note = there && there !== 'MISSING'
        ? '本包解析不到 -> DSH 运行时提供；注意：源仓原本用本地副本（' + there.replace(/^.*node_modules\.pnpm\//, '.pnpm/') + '），合体后改用运行时版本'
        : '本包解析不到 -> DSH 运行时提供（源仓同样解析不到，同一个提供者）';
      line(true, 'dep#' + slot + '/' + spec, note, Boolean(there && there !== 'MISSING'));
      continue;
    }
    if (there && there !== 'MISSING') {
      line(false, 'dep#' + slot + '/' + spec, '本包解析不到，但源仓能（' + there + '）—— 这条是真缺陷');
    } else {
      line(true, 'dep#' + slot + '/' + spec, '本包解析不到 -> DSH 运行时提供（源仓同样解析不到）');
    }
  }
}

// ---- 7. 与源仓的同步状态 ---------------------------------------------------
function hashTree(dir) {
  const out = new Map();
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) { walk(full); continue; }
      out.set(path.relative(dir, full).replaceAll('\\', '/'), crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex'));
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}
for (const [slot, srcRoot] of Object.entries(SOURCES)) {
  const upstream = hashTree(path.join(srcRoot, 'src'));
  const local = hashTree(path.join(PKG_ROOT, 'src', slot));
  const drift = [];
  for (const [rel, h] of upstream) if (local.get(rel) !== h) drift.push(rel);
  for (const [rel] of local) if (!upstream.has(rel)) drift.push('(多出) ' + rel);
  line(drift.length === 0, 'sync#' + slot, drift.length === 0 ? '与源仓一致' : '落后 ' + drift.length + ' 个文件：' + drift.slice(0, 4).join(', ') + ' -> node scripts/sync-from-sources.cjs --apply');
}

// ---- 输出 ------------------------------------------------------------------
const failed = results.filter((r) => !r.ok);
if (jsonMode) {
  console.log(JSON.stringify({ pkg: pkg && { name: pkg.name, version: pkg.version }, entries, checks: results, ready: failed.length === 0 }, null, 2));
} else {
  console.log('== ' + (pkg ? pkg.name + '@' + pkg.version : '(manifest 坏了)') + ' preflight ==');
  console.log('host ' + (process.env.COMPUTERNAME || '?') + ' | node ' + process.version);
  for (const r of results) console.log('  ' + (r.ok ? (r.warn ? 'WARN' : 'OK  ') : 'FAIL') + '  ' + r.label + '  ' + r.detail);
  console.log('RESULT: ' + (failed.length === 0 ? 'READY' : 'NOT-READY (' + failed.length + ' 项 FAIL)'));
}
process.exit(failed.length === 0 ? 0 : 1);
