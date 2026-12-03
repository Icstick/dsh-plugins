// scripts/sync-from-sources.cjs —— 从两个源仓同步代码进合体包（可重复执行，幂等）。
//
// 为什么有这个脚本：合体包不是一次性产物——ACP/WC 两个源仓还在各自演进，
// 阶段 2 合体之后要能「源仓改完 → 一条命令同步进合体包」。所以搬运规则写成代码，
// 而不是几十条手工 copy：手搬第二次一定漏。
//
// 规则（同步端 → 合体包端）：
//   ACP src/*            -> src/adaptive-context/*
//   ACP test/*           -> test/adaptive-context/*   （相对 import 重算）
//   ACP scripts/*.mjs    -> scripts/adaptive-context/*（build-client.mjs 除外；相对 import 重算）
//   ACP client/index.js  -> client/acp.js             （BUNDLE_KEY 改为合体包名）
//   WC  src/*            -> src/work-continuity/*
//   WC  test/*           -> test/work-continuity/*    （相对 import 重算）
//   WC  scripts/*.mjs    -> scripts/work-continuity/* （build-client.mjs 除外；相对 import 重算）
//   WC  client/index.js  -> client/work-continuity.js （BUNDLE_KEY 改为合体包名）
//
// 相对 import 的写法不再用「字符串替换」猜层级（第一版就是那么错的：
// test/conformance/ 下的 '../../src/x.mjs' 被多算了一级）。改成**按路径解算**：
// 先按源文件位置解析成绝对路径 → 映射到合体包里的新位置 → 再相对新文件算回去。
// 同步完还会把每个相对 import 都解析一遍，指向不存在文件的当场报错。
//
// 不动的：cordis.patch.yml、client/index.js（合体入口，手写）、README、
//         scripts/{build-client,preflight,switch-profile,link-deps,sync-from-sources}.*。
//
// 用法：
//   node scripts/sync-from-sources.cjs            # dry-run：只打印将要写哪些文件
//   node scripts/sync-from-sources.cjs --apply    # 真写
const fs = require('node:fs');
const path = require('node:path');

const PKG_ROOT = path.resolve(__dirname, '..');
const SOURCES = {
  'adaptive-context': 'D:/DSH_workspace/plugins/self/dsh-adaptive-context',
  'work-continuity': 'D:/DSH_workspace/plugins/self/dsh-work-continuity',
  // 2026-10-25 第二段：maid 最后进（它同时依赖 acp 与 work 两个服务）
  'context-maid': 'D:/DSH_workspace/plugins/self/dsh-context-maid',
};
const BUNDLE_NAME = 'dsh-context-pipeline';
const apply = process.argv.includes('--apply');

const planned = [];
const problems = [];

/** 递归列出目录下的普通文件（不跟符号链接目录）。 */
function listFiles(dir, filter) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, filter));
    else if (entry.isFile() && (!filter || filter(entry.name))) out.push(full);
  }
  return out;
}

/** 源仓子树 -> 合体包子树（顺序敏感：先具体后兜底）。 */
function rootMap(slot, root) {
  return [
    [path.join(root, 'src'), path.join(PKG_ROOT, 'src', slot)],
    [path.join(root, 'test'), path.join(PKG_ROOT, 'test', slot)],
    [path.join(root, 'scripts'), path.join(PKG_ROOT, 'scripts', slot)],
    [path.join(root, 'client'), path.join(PKG_ROOT, 'client')],
    [path.resolve(root), PKG_ROOT], // 兜底：仓根（path.join 会归一化分隔符，这里也要归一到同一形状）
  ];
}

function mapPath(abs, maps) {
  for (const [from, to] of maps) {
    if (abs === from) return to;
    if (abs.startsWith(from + path.sep)) return path.join(to, path.relative(from, abs));
  }
  return null;
}

const RELATIVE_IMPORT = /(\bfrom\s*|\bimport\s*\(\s*)(['"])(\.{1,2}\/[^'"]*)\2/g;
// 测试里还有两种「不在 import 语句里的相对路径」：
//   new URL('../src/index.mjs', import.meta.url)
//   path.join(dirname(fileURLToPath(import.meta.url)), '../src/index.mjs')
// 它们同样要跟着搬，否则那些守卫测试会去 test/src/ 找不存在的文件。
// 只改「解析后确实存在、而且落在源仓里」的字面量，别的（CLI 提示、正则片段）不碰。
// 2026-12-02 修：原来这里还匹配裸 '..'，把审计/工件里的范围串 ' seq a..b ' 改写成了
// ' seq a../..b '（engine.mjs/checkpoint.mjs/commands.mjs 各一处，C 机折叠记录里就是这个样子）。
// 裸 '..' 只有在 path.join/path.resolve 里才是路径；单列一条 PARENT_SEGMENT 处理。
const RELATIVE_LITERAL = /(['"])(\.{1,2}\/[^'"\n]*)\1/g;
const PARENT_SEGMENT = /(path\.(?:join|resolve)\([^)]*?)'\.\.'/g;
// 还有一种：以仓根为基准的裸相对路径（'scripts/ledger-import.mjs'，配 cwd=仓根 用）。
const ROOT_RELATIVE_LITERAL = /(['"])((?:src|test|scripts|client)\/[^'"\n]*)\1/g;

function relFrom(destFile, mapped) {
  const rel = path.relative(path.dirname(destFile), mapped).split(path.sep).join('/');
  if (rel === '') return null;
  return rel.startsWith('.') ? rel : './' + rel;
}

function remap(fromDir, destFile, spec, maps) {
  const abs = path.resolve(fromDir, spec);
  if (!fs.existsSync(abs)) return null;
  const mapped = mapPath(abs, maps);
  if (!mapped) return null;
  return relFrom(destFile, mapped);
}

// 运维脚本的「是不是直接运行」判据：13 个脚本都写成
//   path.resolve(process.argv[1]).endsWith(path.join('scripts', '<file>.mjs'))
// 搬到 scripts/<slot>/ 之后这条永远为 false —— 脚本会**静默不执行**（exit 0、零输出）。
// 这类静默失败最难查，所以同步时就把 slot 补进去。
const MAIN_GUARD = /\.endsWith\(path\.join\('scripts',\s*'([^']+)'\)\)/g;

/** 把相对 import（及测试里的相对路径字面量）从「源仓位置」重算到「合体包位置」。 */
function rewriteImports(text, originFile, destFile, maps, slot) {
  const fromDir = path.dirname(originFile);
  const withImports = text.replace(RELATIVE_IMPORT, (whole, prefix, quote, spec) => {
    const rel = remap(fromDir, destFile, spec, maps);
    return rel === null ? whole : prefix + quote + rel + quote;
  });
  const withLiterals = withImports.replace(RELATIVE_LITERAL, (whole, quote, spec) => {
    const rel = remap(fromDir, destFile, spec, maps);
    return rel === null ? whole : quote + rel + quote;
  })
    // 裸 '..' 只在 path.join/resolve 里当路径改写（2026-12-02）
    .replace(PARENT_SEGMENT, (whole, prefix) => {
      const rel = remap(fromDir, destFile, '..', maps);
      return rel === null ? whole : prefix + "'" + rel + "'";
    });
  // 仓根相对路径：按合体包根重算（'scripts/x.mjs' -> 'scripts/adaptive-context/x.mjs'）
  const withGuard = slot
    ? withLiterals.replace(MAIN_GUARD, (whole, file) => whole.replace("path.join('scripts',", "path.join('scripts', '" + slot + "',"))
    : withLiterals;
  const repoRoot = maps[maps.length - 1][0];
  // 2026-10-25：测试文件里的 'src/x.mjs' 往往是**数据**（断言的期望值、约束文本），不是定位自己的路径。
  // 无差别重写会把期望值改掉 → 测试假红。所以这一道只作用于 src/ 下的代码。
  const isTestFile = /[\\/]test[\\/]/.test(destFile);
  if (isTestFile) return withGuard;
  return withGuard.replace(ROOT_RELATIVE_LITERAL, (whole, quote, spec) => {
    const abs = path.join(repoRoot, spec);
    if (!fs.existsSync(abs)) return whole;
    const mapped = mapPath(abs, maps);
    if (!mapped) return whole;
    const rel = path.relative(PKG_ROOT, mapped).split(path.sep).join('/');
    return rel ? quote + rel + quote : whole;
  });
}

function addJob(fromAbs, toAbs, maps, slot) {
  if (!fs.existsSync(fromAbs)) {
    problems.push('源文件不存在: ' + fromAbs);
    return;
  }
  const before = fs.readFileSync(fromAbs, 'utf8');
  const isCode = /\.(mjs|js|cjs)$/.test(fromAbs);
  const after = isCode ? rewriteImports(before, fromAbs, toAbs, maps, slot) : before;
  planned.push({ fromAbs, toAbs, after });
}

function collect() {
  for (const [slot, root] of Object.entries(SOURCES)) {
    const maps = rootMap(slot, root);

    // 1) 源码树
    const srcDir = path.join(root, 'src');
    for (const file of listFiles(srcDir)) {
      addJob(file, path.join(PKG_ROOT, 'src', slot, path.relative(srcDir, file)), maps, slot);
    }
    // 2) 测试树
    const testDir = path.join(root, 'test');
    for (const file of listFiles(testDir)) {
      addJob(file, path.join(PKG_ROOT, 'test', slot, path.relative(testDir, file)), maps, slot);
    }
    // 3) 运维脚本（build-client.mjs 由合体包自己提供）
    const scriptDir = path.join(root, 'scripts');
    if (fs.existsSync(scriptDir)) {
      for (const file of listFiles(scriptDir, (name) => name.endsWith('.mjs') && name !== 'build-client.mjs')) {
        addJob(file, path.join(PKG_ROOT, 'scripts', slot, path.relative(scriptDir, file)), maps, slot);
      }
    }
    // 4) 客户端页面（只改 BUNDLE_KEY，其余逐字保留）
    //    maid 没有客户端（只在宿主侧做压缩/裁剪/钉住），跳过而不是报缺失。
    const clientName = slot === 'adaptive-context' ? 'acp.js' : slot === 'work-continuity' ? 'work-continuity.js' : null;
    if (clientName) {
      const clientFrom = path.join(root, 'client', 'index.js');
      const clientTo = path.join(PKG_ROOT, 'client', clientName);
      if (!fs.existsSync(clientFrom)) { problems.push('源文件不存在: ' + clientFrom); continue; }
      const own = slot === 'adaptive-context' ? 'dsh-adaptive-context' : 'dsh-work-continuity';
      const raw = fs.readFileSync(clientFrom, 'utf8');
      const patched = raw.split("'" + own + "'").join("'" + BUNDLE_NAME + "'");
      if (patched === raw) problems.push(slot + '/client: 没找到 BUNDLE_KEY ' + own);
      planned.push({ fromAbs: clientFrom, toAbs: clientTo, after: patched });
    }
  }
}

/** 落盘后自检：每个相对 import 都要能落到存在的文件上。 */
function verifyImports(rootAbs) {
  const bad = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(full); continue; }
      if (!/\.(mjs|js|cjs)$/.test(entry.name)) continue;
      for (const m of fs.readFileSync(full, 'utf8').matchAll(RELATIVE_IMPORT)) {
        const target = path.resolve(path.dirname(full), m[3]);
        if (!fs.existsSync(target)) bad.push(path.relative(rootAbs, full) + ' -> ' + m[3]);
      }
    }
  };
  for (const sub of ['src', 'test', 'scripts', 'client']) {
    const d = path.join(rootAbs, sub);
    if (fs.existsSync(d)) walk(d);
  }
  return bad;
}

collect();

console.log('同步计划: ' + planned.length + ' 个文件 -> ' + PKG_ROOT);
for (const job of planned) console.log('  ' + path.relative(PKG_ROOT, job.toAbs) + '  <-  ' + job.fromAbs);
if (problems.length) {
  console.log('\n问题 ' + problems.length + ' 条:');
  for (const p of problems) console.log('  ! ' + p);
}
if (!apply) {
  console.log('\n(dry-run) 加 --apply 才会写盘。');
  process.exit(problems.length ? 2 : 0);
}
for (const job of planned) {
  fs.mkdirSync(path.dirname(job.toAbs), { recursive: true });
  fs.writeFileSync(job.toAbs, job.after, 'utf8');
}
console.log('\n已写入 ' + planned.length + ' 个文件。');

const broken = verifyImports(PKG_ROOT);
if (broken.length) {
  console.log('相对 import 解析失败 ' + broken.length + ' 条:');
  for (const b of broken.slice(0, 20)) console.log('  ! ' + b);
  process.exit(3);
}
console.log('相对 import 全部可解析（src/test/scripts/client）。');
process.exit(problems.length ? 2 : 0);