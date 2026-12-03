// scripts/switch-profile.cjs —— 生成/执行「把 profile 从两个旧包换成合体包」的切换方案。
//
// 默认 **dry-run**：只打印方案与当前状态，不写任何东西。
// 加 --apply 才动手，动手前把 package.json 备份成 <name>.bak-<时间戳>-pre-context-pipeline。
//
// 要改三处（缺一处都起不来）：
//   1. %DSH_HOME%\vendor\dsh-context-pipeline        junction -> 合体包目录
//      （profile 的 link: 依赖都指到 vendor，别的插件也是这么挂的）
//   2. %DSH_HOME%\profiles\<profile>\node_modules\dsh-context-pipeline  junction -> ..\..\..\vendor\dsh-context-pipeline
//      （pnpm link: 依赖在 node_modules 里的落点；不跑 pnpm install 就手工建同形状的 junction）
//   3. profile package.json：
//        dependencies —— 去掉 dsh-adaptive-context / dsh-work-continuity，加 dsh-context-pipeline
//        dsh.profile.bundles —— 两条并成一条（放在原来 ACP 的位置，其余顺序不动）
//
// 不动：cordis.patch.yml 里 - id: adaptive-context / - id: work-continuity 两段 config 覆盖
//       （entry id 没变，覆盖照样命中）。
//
// 用法：
//   node scripts/switch-profile.cjs                     # dry-run，默认 desktop profile
//   node scripts/switch-profile.cjs --profile headless  # 看 headless 的方案
//   node scripts/switch-profile.cjs --apply             # 真写（写前备份）
//
// 回滚：把 <profile>/package.json.bak-*-pre-context-pipeline 拷回 package.json，
//      关掉 DSH 进程后重启（DSH 的插件表是进程启动时建的）。
const fs = require('node:fs');
const path = require('node:path');

const PKG_ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8'));
const BUNDLE = pkg.name;
const OLD = ['dsh-adaptive-context', 'dsh-work-continuity', 'dsh-context-maid'];
const DSH_HOME = process.env.DSH_HOME || path.join(process.env.USERPROFILE || '', '.dsh');
const argOf = (flag, fallback) => (process.argv.includes(flag) ? process.argv[process.argv.indexOf(flag) + 1] : fallback);
const PROFILE = argOf('--profile', 'desktop');
const apply = process.argv.includes('--apply');
const ALL_PROFILES = fs.existsSync(path.join(DSH_HOME, 'profiles'))
  ? fs.readdirSync(path.join(DSH_HOME, 'profiles'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)
  : [];

const profileDir = path.join(DSH_HOME, 'profiles', PROFILE);
const pkgPath = path.join(profileDir, 'package.json');
const vendorLink = path.join(DSH_HOME, 'vendor', BUNDLE);
const depLink = path.join(profileDir, 'node_modules', BUNDLE);

const log = (...a) => console.log(...a);
const plan = [];
function step(text, fn) { plan.push({ text, fn }); }

log('== switch-profile: ' + PROFILE + (apply ? '  [APPLY]' : '  [dry-run]') + ' ==');
log('包目录   ' + PKG_ROOT);
log('DSH_HOME ' + DSH_HOME);

if (!fs.existsSync(pkgPath)) {
  console.error('找不到 profile package.json: ' + pkgPath);
  process.exit(2);
}
const before = fs.readFileSync(pkgPath, 'utf8');
const pj = JSON.parse(before);
const deps = pj.dependencies || {};
const bundles = (pj.dsh && pj.dsh.profile && pj.dsh.profile.bundles) || [];

const alreadySwitched = Boolean(deps[BUNDLE]);
const oldPresent = OLD.filter((n) => n in deps || bundles.includes(n));

log('');
log('当前状态：');
log('  dependencies     : ' + OLD.map((n) => n + '=' + (deps[n] ? '有' : '无')).join('  ') + '  ' + BUNDLE + '=' + (deps[BUNDLE] ? '有' : '无'));
log('  bundles 里两条旧 entry 的位置 : ' + OLD.map((n) => n + '@' + bundles.indexOf(n)).join('  '));

// ---- 1/2. 两条链接 ---------------------------------------------------------
for (const [label, linkPath, target] of [
  ['vendor junction', vendorLink, PKG_ROOT],
  ['profile node_modules junction', depLink, '..\\..\\..\\vendor\\' + BUNDLE],
]) {
  const exists = fs.existsSync(linkPath);
  const current = exists ? fs.realpathSync(linkPath) : null;
  log('');
  log('  [' + (exists ? '在手' : '要建') + '] ' + label);
  log('      ' + linkPath);
  log('      -> ' + (current || target));
  if (!exists) step('建 ' + label + ': ' + linkPath + ' -> ' + target, () => {
    fs.mkdirSync(path.dirname(linkPath), { recursive: true });
    fs.symlinkSync(target === PKG_ROOT ? PKG_ROOT : path.join(DSH_HOME, 'vendor', BUNDLE), linkPath, 'junction');
  });
}

// ---- 3. package.json ------------------------------------------------------
const next = JSON.parse(before);
next.dependencies = next.dependencies || {};
for (const old of OLD) delete next.dependencies[old];
next.dependencies[BUNDLE] = 'link:../../vendor/' + BUNDLE;
// 依赖按字母序排，和 pnpm 写出来的样子一致
next.dependencies = Object.fromEntries(Object.entries(next.dependencies).sort(([a], [b]) => a.localeCompare(b)));

const oldIndex = Math.min(...OLD.map((n) => bundles.indexOf(n)).filter((i) => i >= 0));
const kept = bundles.filter((n) => !OLD.includes(n));
if (oldIndex >= 0 && oldIndex <= kept.length) kept.splice(oldIndex, 0, BUNDLE);
else kept.push(BUNDLE);
next.dsh = next.dsh || {};
next.dsh.profile = next.dsh.profile || {};
next.dsh.profile.bundles = kept;

const after = JSON.stringify(next, null, 2) + '\n';
const changed = after !== before;

log('');
log('package.json 变更（' + pkgPath + '）：');
if (!changed) log('  （无变化 —— 已经是切换后的形态）');
else {
  log('  - dependencies: 删 ' + oldPresent.filter((n) => OLD.includes(n)).join(', ') + '；加 ' + BUNDLE);
  const removed = bundles.filter((n) => OLD.includes(n));
  log('  - bundles: ' + removed.map((n, i) => '#' + bundles.indexOf(n) + ' ' + n).join(' , ') + '  ->  #' + oldIndex + ' ' + BUNDLE);
  log('  - bundles 其余 ' + (kept.length - 1) + ' 项顺序不变');
  log('  - patch 里 - id: adaptive-context / - id: work-continuity 的 config 覆盖**不动**（id 没改）');
}
if (changed) step('写 ' + pkgPath + '（先备份）', () => {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const bak = pkgPath + '.bak-' + stamp + '-pre-context-pipeline';
  fs.copyFileSync(pkgPath, bak);
  fs.writeFileSync(pkgPath, after, 'utf8');
  log('  备份: ' + bak);
});

// ---- 其它 profile 的提醒 ---------------------------------------------------
log('');
log('其它 profile 也引用了这两个包（本脚本**不会**动它们）：');
for (const name of ALL_PROFILES) {
  if (name === PROFILE) continue;
  const p = path.join(DSH_HOME, 'profiles', name, 'package.json');
  if (!fs.existsSync(p)) continue;
  try {
    const other = JSON.parse(fs.readFileSync(p, 'utf8'));
    const hit = OLD.filter((n) => (other.dependencies || {})[n] || (((other.dsh || {}).profile || {}).bundles || []).includes(n));
    if (hit.length) log('  ' + name + ' : ' + hit.join(', ') + '   -> 需要时跑 --profile ' + name + ' --apply');
  } catch { /* 坏文件不算本脚本的事 */ }
}

// ---- 执行 ----------------------------------------------------------------
log('');
if (!apply) {
  log('方案 ' + plan.length + ' 步（dry-run，未写盘）：');
  plan.forEach((s, i) => log('  ' + (i + 1) + '. ' + s.text));
  log('');
  log('确认无误后：node scripts/switch-profile.cjs --profile ' + PROFILE + ' --apply');
  log('改完**重启 DSH** 才生效（插件表在进程启动时建一次）。重启不属于本脚本。');
  process.exit(0);
}
for (const [i, s] of plan.entries()) {
  log((i + 1) + '. ' + s.text);
  s.fn();
}
log('');
log('已切换。回滚：把 ' + pkgPath + '.bak-*-pre-context-pipeline 拷回 package.json，重启 DSH。');
log('（vendor / node_modules 里的两条 junction 留着不碍事，回滚时正好还在。）');
