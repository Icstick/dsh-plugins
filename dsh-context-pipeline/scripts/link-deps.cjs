// scripts/link-deps.cjs —— 重建包内窄链接（换机 / 重装 node_modules 之后跑）。
//
// 为什么需要：DSH 加载 entry 时按**真实路径**跑（D:\DSH_workspace\...），
// Node 从 entry 所在目录往上找 node_modules；插件真实路径在 workspace 里，
// 碰不到 %DSH_HOME%\profiles\<profile>\node_modules。包内放一条指向它的链接就接上了。
//
// 目前只链 @deepseek-ai/schemastery（两个源包都靠它解析 z）：
//   · ACP 仓原本就有这条链接，这里保持一致；
//   · dsh-tools / dsh-llm **故意不链**——ACP 的 src/tools.mjs 记着一个坑：
//     链到本地 rc.8 的 dsh-tools 会用旧 handler 范式，工具注册**静默失效**；
//     这两个包由 DSH 运行时提供（实测 11 个零 node_modules 的插件同样 import）。
//
// 用法：node scripts/link-deps.cjs [--apply]
const fs = require('node:fs');
const path = require('node:path');

const PKG_ROOT = path.resolve(__dirname, '..');
const apply = process.argv.includes('--apply');
const DSH_HOME = process.env.DSH_HOME || path.join(process.env.USERPROFILE || '', '.dsh');
const PROFILE = process.argv.includes('--profile')
  ? process.argv[process.argv.indexOf('--profile') + 1]
  : 'desktop';

// 2026-11-13：依赖源从 dsh-context-maid 的 .pnpm 副本换成 _maid-deps。
// 原因：maid 自带的副本停在 0.1.0-rc.8，运行时已 0.2.2-rc.2；dsh-compaction-basic
// 里 `assertNever` 在新版从 dsh-llm 移到了 dsh-util-values，旧的静态 import 直接
// SyntaxError —— 模块一行不执行、异常被 loader 的 _init catch 吞掉，表现就是
// 「entry 在、disabled=false、没有 fiber、界面无感」。_maid-deps 用 0.2.2-rc.2 装齐，
// schemastery 锁 3.18.5 与 profile 对齐。详见 docs/maid-deps-0.2.2.md
const MAID_SRC = 'D:/DSH_workspace/plugins/self/_maid-deps/node_modules/@deepseek-ai';
const LINKS = [
  {
    link: 'node_modules/@deepseek-ai/schemastery',
    target: path.join(DSH_HOME, 'profiles', PROFILE, 'node_modules', '@deepseek-ai', 'schemastery'),
    why: 'Config schema（z）——两个 entry 都 import',
  },
  // 2026-10-25：maid 并入后实测 —— 下面这几个包 DSH 运行时**不**替它解析（子路径 entry 按真实路径跑），
  // 缺了只有 maid 那条 entry 显示「未运行」。
  // 2026-11-13：目标从 maid 源仓自带副本改为 _maid-deps 的 0.2.2-rc.2（版本断裂修复）。
  {
    link: 'node_modules/@deepseek-ai/dsh-compaction-basic',
    target: path.join(MAID_SRC, 'dsh-compaction-basic'),
    why: 'maid 的 engine 直接 import',
  },
  {
    link: 'node_modules/@deepseek-ai/dsh-compaction-tool-result-pruner',
    target: path.join(MAID_SRC, 'dsh-compaction-tool-result-pruner'),
    why: 'maid 的 pruner 接线',
  },
  {
    link: 'node_modules/@deepseek-ai/dsh-llm',
    target: path.join(MAID_SRC, 'dsh-llm'),
    why: 'maid 的 llm 接线',
  },
];

let bad = 0;
for (const spec of LINKS) {
  const linkAbs = path.join(PKG_ROOT, spec.link);
  const targetOk = fs.existsSync(spec.target);
  const linkOk = fs.existsSync(linkAbs);
  console.log((linkOk ? 'OK  ' : 'MISS') + '  ' + spec.link + ' -> ' + spec.target + '   (' + spec.why + ')');
  if (!targetOk) { console.log('      ! 目标不存在：' + spec.target); bad++; continue; }
  if (linkOk) continue;
  if (!apply) { console.log('      (dry-run) 加 --apply 建链'); continue; }
  fs.mkdirSync(path.dirname(linkAbs), { recursive: true });
  // Windows 上用 junction（不需要管理员权限）；其它平台退回 dir symlink
  fs.symlinkSync(spec.target, linkAbs, process.platform === 'win32' ? 'junction' : 'dir');
  console.log('      已建立链接');
}
process.exit(bad ? 1 : 0);
