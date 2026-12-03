// scripts/preflight.cjs —— 构建/重启前自检（2026-10-25 加）
// 为什么需要：本包是「产物比源码新」的重灾区 —— 发行产物里有两处被手工补过：
//   ① window.__ModuleLoader__.load({ id }) 的包名；
//   ② rpc.js 的 /api/goal-speed 端点。
// 只要「从源码重建」，这两处就会被打回旧值，而且**不会报错**（一个静默不加载，一个静默 404）。
// 所以重建后必须跑这个脚本，任何一项 FAIL 都不许上机。
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
let bad = 0;
const line = (ok, name, detail) => {
  console.log((ok ? 'OK   ' : 'FAIL ') + name + (detail ? '  ' + detail : ''));
  if (!ok) bad++;
};

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
line(true, 'manifest', pkg.name + '@' + pkg.version);

const bundlePath = path.join(root, 'lib', 'client.js');
if (!fs.existsSync(bundlePath)) {
  line(false, 'client.exists', 'lib/client.js 不存在');
} else {
  const text = fs.readFileSync(bundlePath, 'utf8');
  line(true, 'client.size', Math.round(fs.statSync(bundlePath).size / 1024) + ' KB');
  // 打包后引号可能是单也可能是双（esbuild 输出双引号），所以按正则判，别按字面量
  const idRe = new RegExp('id:\\s*["\']' + pkg.name.replace(/[.]/g, '\\.') + '["\']');
  line(idRe.test(text), 'client.moduleId', '注册 id 必须是包名');
  line(text.includes('/api/goal-speed'), 'client.endpoint', '必须打 /api/goal-speed');
  line(!text.includes('/api/dsh-soup'), 'client.noLegacyEndpoint', '不许残留 /api/dsh-soup');
}

const hostPath = path.join(root, 'lib', 'index.js');
if (fs.existsSync(hostPath)) {
  const host = fs.readFileSync(hostPath, 'utf8');
  line(host.includes('/api/goal-speed'), 'host.route', '宿主注册了 /api/goal-speed');
  line(host.includes("'x-goal-speed'"), 'host.header', '宿主认 x-goal-speed 头');
}

console.log(bad === 0 ? 'RESULT: READY' : 'RESULT: NOT-READY (' + bad + ' 项失败)');
process.exit(bad === 0 ? 0 : 1);
