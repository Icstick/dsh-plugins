// scripts/preflight.cjs —— 换机/重启前的自检（2026-10-25 加）
// 查三件事：package.json 能不能 parse、patch 里每条 entry 的 name 能不能在 exports 里解析、
// schemastery 窄链接在不在。任何一项 FAIL 都别重启——DSH 对加载失败是**静默**的，只会显示「包不可用」。
// 用法：node scripts/preflight.cjs
const fs = require('node:fs');
const path = require('node:path');
const pkgDir = 'D:/DSH_workspace/my-plugins/dsh-knowledge';
const pj = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
console.log('HOST', process.env.COMPUTERNAME || 'A', '| name', pj.name, '| v', pj.version);
const exportsKeys = Object.keys(pj.exports || {});
console.log('exports:', exportsKeys.join(', '));
const patch = fs.readFileSync(path.join(pkgDir, 'cordis.patch.yml'), 'utf8');
const names = [...patch.matchAll(/name:\s*'?([^'\n]+)'?/g)].map(m => m[1].trim());
console.log('patch entries:', names.join(' | '));
let ok = true;
for (const n of names) {
  const sub = n.startsWith(pj.name + '/') ? './' + n.slice(pj.name.length + 1) : null;
  if (!sub) { console.log('  ?', n, 'not under package root'); ok = false; continue; }
  const target = pj.exports[sub] && (pj.exports[sub].default || pj.exports[sub]);
  const exists = target ? fs.existsSync(path.join(pkgDir, target)) : false;
  console.log('  ', n, '->', target || '(no export)', exists ? 'OK' : 'MISSING');
  if (!exists) ok = false;
}
const schem = path.join(pkgDir, 'node_modules/@deepseek-ai/schemastery/package.json');
console.log('schemastery link:', fs.existsSync(schem) ? 'OK' : 'MISSING');
console.log('RESULT:', ok ? 'READY' : 'NOT-READY');
