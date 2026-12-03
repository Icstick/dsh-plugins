#!/usr/bin/env node
/**
 * dsh-boot.mjs —— DSH 启动时的对齐 + 心跳（2026-10-21）
 *
 * 模型（妹妹定）：
 *   · 启动第一条 = 上报上线；运行期间每隔一段时间上报心跳；关闭时上报下线。
 *   · 权威源与观测点都是 C（cloud-server，千寻那台）：心跳落在 /mnt/datadisk/heartbeat/。
 *   · C 侧判异常：超过 5 个心跳周期没收到 → 判异常下线（不是『关了』，是『不对劲』）。
 *
 * 为什么用心跳文件而不是服务：C 上不装常驻进程，判定由一个 2 分钟跑一次的 check 完成；
 * 崩溃时发不出『下线』也没关系 —— TTL 会把它判成异常下线，这正是我们要区分的东西。
 *
 * 用法：
 *   node dsh-boot.mjs up     启动：上线 + 对齐 + 取信 + 读数（逐步打进度）
 *   node dsh-boot.mjs beat   一次心跳
 *   node dsh-boot.mjs down   下线
 *   node dsh-boot.mjs check  在 C 上跑：判谁异常下线
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// 仓库根同样要「找」：插件副本的 ../.. 是 D:\DSH_workspace（不是 git 仓库），
// 直接拿它跑 git fetch 会得到 fatal: not a git repository（实测过）。
function findRepo() {
  const cands = [process.env.DSH_REPO, 'D:/DSH_declarative', path.resolve(HERE, '..', '..'), path.resolve(HERE, '..')].filter(Boolean);
  for (const c of cands) {
    try { if (fs.existsSync(path.join(c, '.git'))) return c; } catch {}
  }
  return null;
}
const REPO = findRepo();

// 这份脚本有两个身份：仓库里的原件（declarative/tools/）和插件里的副本（plugins/dsh-fleet/）。
// 副本旁边没有 postbox/loomer，所以要按几个已知落点去找工具目录，找不到就老老实实报 skip。
function findTools() {
  const cands = [
    process.env.DSH_TOOLS,
    HERE,                                                  // 原件：脚本就在 tools/ 里
    'D:/DSH_declarative/declarative/tools',                // A 机 canonical
    REPO ? path.join(REPO, 'declarative', 'tools') : null, // 仓库根 + declarative（C 上没有仓库，REPO 为 null）
    path.join(path.dirname(HERE), 'declarative', 'tools'),
  ].filter(Boolean);
  for (const c of cands) {
    try { if (fs.existsSync(path.join(c, 'loomer', 'bin.mjs'))) return c; } catch {}
  }
  return null;
}
const TOOLS = findTools();

// .tooling（kb / acp 这两个本地零 token 查询）也是同样的找法
function findTooling() {
  const cands = [process.env.DSH_TOOLING, 'D:/DSH_workspace/.tooling', path.resolve(HERE, '..', '..', '.tooling')].filter(Boolean);
  for (const c of cands) {
    try { if (fs.existsSync(path.join(c, 'lib', 'kb.mjs'))) return c; } catch {}
  }
  return null;
}
const TOOLING = findTooling();
const HEARTBEAT_HOST = process.env.DSH_HEARTBEAT_HOST || 'cloud-server';
const HEARTBEAT_DIR = process.env.DSH_HEARTBEAT_DIR || '/mnt/datadisk/heartbeat';
const INTERVAL_SEC = Number(process.env.DSH_HEARTBEAT_SEC || 120);
const MISS_LIMIT = Number(process.env.DSH_HEARTBEAT_MISS || 5);
const SLOT = (process.env.DSH_SLOT || detectSlot()).toLowerCase();
// 信箱目录按**角色**命名（mio/akari/yuki/kokonoe），不是槽位字母
const ROLE = { a: 'mio', b: 'akari', w: 'yuki', c: 'kokonoe' }[SLOT] || SLOT;
// loomer 只在编排机上跑。B 的仓库同步之后也会带上 tools/loomer，若只看「有没有」就会让 B 也去编排，
// 结果是它自己跑一遍四机采集、耗 90 秒还得不到完整读数（实测）。用槽位钉死，不看文件在不在。
const ORCHESTRATOR = (process.env.DSH_ORCHESTRATOR || 'a').toLowerCase();

function detectSlot() {
  const h = os.hostname().toLowerCase();
  if (h.includes('g4eaacd')) return 'a';
  if (h.includes('arknights')) return 'b';
  if (h.includes('strix')) return 'w';
  if (h.includes('vm-') || h.includes('ubuntu')) return 'c';
  return 'unknown';
}

function run(cmd, args, { timeoutMs = 60000, input, cwd } = {}) {
  // 跨机调用打点（2026-11-08 加，平时不生效）：DSH_BOOT_TRACE=<文件> 时把每次 ssh/scp 追加进去。
  // 存在的理由：数「一轮到底登录几次」时，从发起侧 ssh 上去数会被测量命令本身污染
  // （测一次至少多一次登录，差值永远差 1，改前后都会差）。让被测量的进程自己记账才准。
  if (process.env.DSH_BOOT_TRACE && (cmd === 'ssh' || cmd === 'scp')) {
    try {
      const label = [cmd].concat(args.filter((a) => !a.startsWith('-'))).slice(0, 4).join(' ');
      fs.appendFileSync(process.env.DSH_BOOT_TRACE, Date.now() + ' ' + label + '\n');
    } catch {}
  }
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { windowsHide: true, ...(cwd ? { cwd } : {}) });
    let out = ''; let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => resolve({ code: -1, out, err: String(e.message) }));
    const t = setTimeout(() => { try { child.kill(); } catch {} }, timeoutMs);
    child.on('close', (code) => { clearTimeout(t); resolve({ code, out, err }); });
    if (input && child.stdin) { child.stdin.end(input); }
  });
}

/**
 * 本机 DSH 的 web 端口。判据：DSH 进程监听的 127.0.0.1 端口里，
 * 排除 9230（attach/IPC）和我们自己卖状态的 8799，剩下那个就是 web。
 * 这么判是因为这台机器上"端口会漂"，而 web-port.json 有时是陈旧的（实测踩过）。
 */
async function detectWebPort() {
  try {
    const tl = await run('tasklist', ['/fi', 'imagename eq DeepSeek Harness.exe', '/fo', 'csv', '/nh'], { timeoutMs: 15000 });
    const pids = (tl.out || '').split(/\r?\n/).filter(Boolean).map((l) => l.split('","')[1]).filter(Boolean);
    if (!pids.length) return null;
    const ns = await run('netstat', ['-ano'], { timeoutMs: 15000 });
    const cands = [];
    for (const line of (ns.out || '').split(/\r?\n/)) {
      if (!/LISTENING/.test(line)) continue;
      const parts = line.trim().split(/\s+/);
      const m = /^127\.0\.0\.1:(\d+)$/.exec(parts[1] || '');
      if (!m) continue;
      if (!pids.includes(parts[4])) continue;
      const port = Number(m[1]);
      if (port === 9230 || port === 8799) continue;
      cands.push(port);
    }
    // 2026-12-01: was  Math.max(...cands)  -- a guess. It picked 4579 on A because 4579 and 4572
    //   both belong to the DSH process, while only 4572 answers 401 on /api/health. Every peer's
    //   portsync then copied 4579 into its config (measured on W: backup 13:23:14 has a -> 4579).
    //   The criterion is the same one dsh-web-port.ps1 uses: the port that answers 401. 401 alone
    //   is not enough in general (other services answer 401 too), but the pid filter above already
    //   restricts candidates to this DSH process.
    for (const port of cands) {
      try {
        const res = await fetch('http://127.0.0.1:' + port + '/api/health', { signal: AbortSignal.timeout(1500) });
        if (res.status === 401) return port;
      } catch { }
    }
    return null;
  } catch { return null; }
}

/**
 * 把本机 web 口发布到 ~/.dsh/run/web-port.json（2026-12-01）。
 *
 * 判据只有一套：dsh-web-port.ps1 的「owner 是 DSH 进程 + /api/health 返回 401」。
 * 心跳**不**复用 detectWebPort() 的结果去写文件 —— 那是第二套判据（排除 9230/8799 取 max），
 * 两套在同一台机器上早晚漂移（A 上 Math.max 选 4579、401 选 4572，2026-12-01 实测）。
 * 一个判据只能有一个实现：这里只负责按下开关，不负责判断。
 *
 * 任何失败都不许影响心跳本身 —— 心跳是主业务，发布端口是搭车。
 */
async function publishWebPort() {
  if (!TOOLING) return { ok: false, why: 'tooling dir not found' };
  const script = path.join(TOOLING, 'scripts', 'dsh-web-port.ps1');
  if (!fs.existsSync(script)) return { ok: false, why: 'script missing: ' + script };
  const r = await run('pwsh', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Write'], { timeoutMs: 25000 });
  if (r.code === 0) return { ok: true, why: null };
  const msg = String(r.err || r.out || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  return { ok: false, why: 'exit ' + r.code + (msg ? ': ' + msg : '') };
}

async function pushHeartbeat(state, note) {
  const wp = await publishWebPort().catch((e) => ({ ok: false, why: String((e && e.message) || e).slice(0, 120) }));
  try {
    const st = path.join(os.homedir(), '.dsh', 'run', 'web-port-publish.json');
    fs.mkdirSync(path.dirname(st), { recursive: true });
    fs.writeFileSync(st, JSON.stringify({ at: new Date().toISOString(), ok: wp.ok, why: wp.why }, null, 2));
  } catch {}
  const doc = {
    slot: SLOT, host: os.hostname(), state,
    ts: new Date().toISOString(),
    epochMs: Date.now(),
    intervalSec: INTERVAL_SEC,
    missLimit: MISS_LIMIT,
    node: process.version,
    webPort: await detectWebPort(),
    // 2026-12-01: 心跳搭车刷新 web-port.json，把「App 重启到下一次 10 分钟 sync」的窗口压到 ≤2 分钟。
    // 失败必须可见：这里带出原因，心跳 doc 会被推到云端；本地另落一份状态文件。
    webPortFile: wp.ok ? 'ok' : ('fail: ' + wp.why),
    note: note || null,
  };
  // 用 scp 送单个文件，而不是「ssh + stdin 喂脚本」：
  // 实测 Windows 机器（B/W）向任何远端 ssh 管道 stdin 都不可靠（B→A 直接挂超时、B→C 心跳静默失败），
  // 而 scp 只搬字节，不经过远端 shell 解析。
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshhb-'));
  const tmpFile = path.join(tmpDir, SLOT + '.json');
  fs.writeFileSync(tmpFile, JSON.stringify(doc, null, 2), 'utf8');
  const scp = await run('scp', ['-q', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', SLOT + '.json',
    HEARTBEAT_HOST + ':' + HEARTBEAT_DIR + '/' + SLOT + '.json'], { timeoutMs: 20000, cwd: tmpDir });
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  if (scp.code === 0) return { ok: true, out: 'ok ' + SLOT + ' ' + state, doc };
  // 回退：远端目录可能还不存在，先建目录再试一次
  const mk = await run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', HEARTBEAT_HOST, 'mkdir -p ' + HEARTBEAT_DIR], { timeoutMs: 15000 });
  if (mk.code === 0) {
    const tmpDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'dshhb-'));
    const f2 = path.join(tmpDir2, SLOT + '.json');
    fs.writeFileSync(f2, JSON.stringify(doc, null, 2), 'utf8');
    const scp2 = await run('scp', ['-q', '-o', 'BatchMode=yes', SLOT + '.json', HEARTBEAT_HOST + ':' + HEARTBEAT_DIR + '/' + SLOT + '.json'], { timeoutMs: 20000, cwd: tmpDir2 });
    try { fs.rmSync(tmpDir2, { recursive: true, force: true }); } catch {}
    if (scp2.code === 0) return { ok: true, out: 'ok ' + SLOT + ' ' + state, doc };
    return { ok: false, out: (scp2.stderr || scp2.err || '').trim().slice(0, 160), doc };
  }
  return { ok: false, out: (scp.stderr || scp.err || 'scp 失败').trim().slice(0, 160), doc };
}


// 四件事互不依赖，**并行**跑；界面上四个格子从一开始就都在，谁先回来谁先亮灯。
const CHECK_NAMES = ['上线', '对齐', '来信', '一致性', '知识库', '证据账本'];
const STEPS = CHECK_NAMES.map((name) => ({ name, state: 'run', detail: null, at: null }));

function writeBootState(extra) {
  try {
    const doc = { slot: SLOT, host: os.hostname(), at: new Date().toISOString(), steps: STEPS, ...(extra || {}) };
    fs.mkdirSync(path.join(os.homedir(), '.dsh'), { recursive: true });
    fs.writeFileSync(path.join(os.homedir(), '.dsh', 'dsh-boot.json'), JSON.stringify(doc, null, 2));
  } catch {}
}

function setStep(i, state, detail) {
  STEPS[i] = { name: CHECK_NAMES[i], state, detail: detail || null, at: new Date().toISOString() };
  if (!process.argv.includes('--json')) {
    const mark = state === 'ok' ? '[ok]  ' : state === 'skip' ? '[--]  ' : state === 'fail' ? '[!!]  ' : '[warn]';
    console.log(mark + CHECK_NAMES[i] + (detail ? '  ' + detail : ''));
  }
  writeBootState();
}

async function main() {
  const cmd = process.argv[2] || 'up';
  if (cmd === 'beat') {
    const r = await pushHeartbeat('online');
    if (!r.ok) { console.error('心跳失败：' + r.out); process.exitCode = 1; }
    return;
  }
  if (cmd === 'down') {
    const r = await pushHeartbeat('offline', 'graceful');
    if (!r.ok) { console.error('下线上报失败：' + r.out); process.exitCode = 1; }
    return;
  }
  if (cmd === 'check') { return await checkOnC(); }
  if (cmd === 'portsync') {
    // 用各机心跳里上报的 webPort 对齐本机 intercom peers 的 ports —— 端口漂移由机器自己说，不由人配。
    const apply = process.argv.includes('--apply');
    const cfg = path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'cordis.patch.yml');
    if (!fs.existsSync(cfg)) { console.error('没有 profile 配置：' + cfg); process.exitCode = 2; return; }
    // 2026-11-08：watch 会把已下载的心跳目录传进来（--hb-dir），
    // 这样端口对齐不必为同一批字节再登录一次 C。
    const hbDirIdx = process.argv.indexOf('--hb-dir');
    let want;
    if (hbDirIdx >= 0 && process.argv[hbDirIdx + 1]) {
      const docs = {};
      try {
        for (const fn of fs.readdirSync(process.argv[hbDirIdx + 1]).filter((x) => x.endsWith('.json'))) {
          try { docs[fn.replace(/\.json$/, '')] = JSON.parse(fs.readFileSync(path.join(process.argv[hbDirIdx + 1], fn), 'utf8')); } catch {}
        }
      } catch {}
      want = portsFromDocs(docs);
    } else {
      want = await readAllHeartbeats();
    }
    const txt = fs.readFileSync(cfg, 'utf8');
    const lines = txt.split(/\r?\n/);
    let start = -1;
    for (let i = 0; i < lines.length; i++) { if (/^-\s*id:\s*intercom\s*$/.test(lines[i])) { start = i; break; } }
    if (start < 0) { console.error('配置里没有 intercom 块'); process.exitCode = 2; return; }
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) { if (/^-\s*id:/.test(lines[i])) { end = i; break; } }
    const changes = [];
    const handOff = [];
    let curPeer = null;
    for (let i = start; i < end; i++) {
      const mPeer = /^\s*-\s*id:\s*(\S+)\s*$/.exec(lines[i]);
      if (mPeer) { curPeer = mPeer[1]; }
      // 2026-12-01: ports: [] = 显式交给 discover，跳过并说出来。
      // 改之前它只是「正则恰好不匹配」才没被改，那和 sync 脚本里 retired 掉的是同一个坑。
      const mEmpty = /^\s*ports:\s*\[\s*\]\s*(#.*)?$/.exec(lines[i]);
      if (mEmpty && curPeer) { handOff.push(curPeer); }
      const mPort = /^(\s*)-\s*(\d+)\s*$/.exec(lines[i]);
      if (mPort && curPeer && want[curPeer] && lines[i - 1] && /^\s*ports:\s*$/.test(lines[i - 1])) {
        const old = Number(mPort[2]); const nw = want[curPeer].port;
        if (old !== nw) { changes.push({ peer: curPeer, line: i + 1, old, nw }); lines[i] = mPort[1] + '- ' + nw; }
      }
    }
    if (handOff.length) console.log('skip(hand to discover): ' + handOff.join(', '));
    if (!changes.length) { console.log('端口全部对齐，没有要改的'); return; }
    for (const c of changes) console.log('peer ' + c.peer + '  ' + c.old + ' → ' + c.nw + '  (line ' + c.line + ')');
    if (apply) {
      fs.writeFileSync(cfg + '.bak-' + Date.now() + '-portsync', txt);
      // 2026-12-01: 原子写。HMR 监视这个文件，直接覆盖有概率让解析器读到半截 YAML。
      const tmpCfg = cfg + '.tmp-' + process.pid + '-' + Date.now();
      fs.writeFileSync(tmpCfg, lines.join('\n'));
      try { fs.renameSync(tmpCfg, cfg); }
      catch (err) { try { fs.rmSync(tmpCfg, { force: true }); } catch {} throw err; }
      console.log('已写入（HMR 约 15 秒生效）：' + cfg);
    } else console.log('（dry-run；加 --apply 才写）');
    return;
  }
  if (cmd === 'serve') {
    // 给加载界面用：跑一遍 up，同时在本机 127.0.0.1:<port> 上把进度当 JSON 卖出去。
    // 走独立小 HTTP 服务而不是插件 RPC：界面（浏览器侧）读文件读不到，但读 localhost 端口没有任何门槛，
    // 也不需要去猜插件宿主的路由 API。跑完 60 秒后自己退出，不常驻。
    const port = Number(process.env.DSH_BOOT_PORT || 8799);
    const http = await import('node:http');
    let state = { phase: 'starting', steps: [], startedAt: Date.now(), done: false };
    const srv = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify(state));
    });
    await new Promise((r) => srv.listen(port, '127.0.0.1', r));
    const push = () => { state.steps = STEPS.slice(); state.elapsedMs = Date.now() - state.startedAt; };
    const tick = setInterval(push, 200);
    try { await main_up(); } catch (e) { state.error = String(e && e.message || e); }
    clearInterval(tick);
    state.phase = 'done'; state.done = true; push();
    console.log('boot 进度已在 http://127.0.0.1:' + port + '/ 上，60 秒后退出');
    setTimeout(() => { try { srv.close(); } catch {} process.exit(0); }, 60000);
    return;
  }
  if (cmd === 'watch') {
    // 每 2 分钟跑一轮（计划任务）：DSH 在跑就发心跳；停了就把上一次的 online 改写成 offline。
    // 不开常驻进程，也不依赖关闭钩子 —— 崩了发不出下线也没关系，C 侧 TTL 会判成异常下线。
    // 2026-11-08「合并调用」：一轮只读一次心跳目录。
    // 原来一轮里 lastHeartbeat() 单独 ssh 一次、portsync 子进程又自己 scp 一遍，
    // 两次读的是同一批 *.json；加上 pushHeartbeat 的 scp 和 syncRepo 的 git fetch，
    // B 实测每 2 分钟 5 次登录到 C（203 次/小时，四台最高）。
    // 现在：fetchHeartbeatBundle 一次 → lastHeartbeat / portsync 都吃它 → pushHeartbeat 一次。
    // bundle 失败时 lastHeartbeat 会回落到单独 ssh —— 多花一次登录，但不会把「读不到」当成「没有」。
    const alive = await dshRunning();
    const bundle = await fetchHeartbeatBundle();
    const last = await lastHeartbeat(bundle);
    try {
      // 进了 desktop 之后才做真同步：启动时只探测，重活放在这里，每 2 分钟一轮。
      if (alive) await syncRepo();
      if (alive) await syncMail();
      if (alive) await writeFleetState();
      // 每台都对**自己**的 peers 配置做端口对齐：B 的配置里有 w 和 a，W 漂了 B 也能自己跟上。
      // 端口事实来自 C 上的心跳文件，各机自己拉，不需要谁去推。
      if (alive) {
        const psArgs = [fileURLToPath(import.meta.url), 'portsync', '--apply'];
        if (bundle.ok && bundle.dir) psArgs.push('--hb-dir', bundle.dir);
        const r = await run(process.execPath, psArgs, { timeoutMs: 60000 });
        if (process.argv.includes('--verbose')) console.log((r.out || '').trim());
      }
      if (alive) {
        const r = await pushHeartbeat('online');
        if (!r.ok) { console.error('心跳失败：' + r.out); process.exitCode = 1; }
        else if (process.argv.includes('--verbose')) console.log('beat ok');
        return;
      }
      if (last && last.state === 'online') {
        const r = await pushHeartbeat('offline', 'dsh-stopped');
        console.log('DSH 已停止，上报下线：' + (r.ok ? 'ok' : r.out));
        return;
      }
      if (process.argv.includes('--verbose')) console.log('DSH 未运行，且上次已经是下线状态，什么都没做');
      return;
    } finally {
      // 临时目录必须在这里清：portsync 子进程要用它，提前删会让那一轮读不到心跳。
      if (bundle.dir) { try { fs.rmSync(bundle.dir, { recursive: true, force: true }); } catch {} }
    }
  }
  if (cmd !== 'up') { console.error('用法：dsh-boot.mjs up|beat|down|check|serve [--json]'); process.exitCode = 2; return; }
  await main_up();
}

async function main_up() {
  const t0 = Date.now();

  const doOnline = async () => {
    const hb = await pushHeartbeat('online', 'boot');
    return [hb.ok ? 'ok' : 'fail', hb.ok ? SLOT + ' → ' + HEARTBEAT_HOST : hb.out];
  };

  // 启动阶段只「看一眼」：ls-remote 拿到远端 HEAD 的 sha 就够，不下载任何对象（几十个提交的 fetch 要 30 秒）。
  // 真正的 fetch / 快进交给 watch（每 2 分钟，进了 desktop 之后在后台做）。
  const doGit = async () => {
    if (!REPO) return ['skip', '没找到仓库'];
    const remote = await run('git', ['-C', REPO, 'ls-remote', 'origin', 'refs/heads/main'], { timeoutMs: 20000 });
    if (remote.code !== 0) return ['fail', (remote.err || '').trim().slice(0, 90) || '连不上远端'];
    const remoteSha = (remote.out || '').trim().split(/\s+/)[0];
    const local = await run('git', ['-C', REPO, 'rev-parse', 'HEAD'], { timeoutMs: 10000 });
    const localSha = (local.out || '').trim();
    if (!remoteSha) return ['warn', '远端没有 main 分支'];
    if (remoteSha === localSha) return ['ok', '最新 ' + localSha.slice(0, 7)];
    const has = await run('git', ['-C', REPO, 'cat-file', '-e', remoteSha + '^{commit}'], { timeoutMs: 10000 });
    if (has.code !== 0) return ['warn', '远端有新提交（本地还没有）'];
    const c = await run('git', ['-C', REPO, 'rev-list', '--left-right', '--count', 'HEAD...' + remoteSha], { timeoutMs: 10000 });
    const m = /(\d+)\s+(\d+)/.exec(c.out || '');
    const ahead = m ? Number(m[1]) : 0;
    const behind = m ? Number(m[2]) : 0;
    if (behind > 0) return ['warn', '落后 ' + behind + (ahead ? ' / 领先 ' + ahead : '')];
    return [ahead ? 'warn' : 'ok', ahead ? ('本地领先 ' + ahead) : '最新'];
  };

  // 启动阶段只看本地信箱有多少未读 —— 不发网络请求。
  // 真去取信是「动数据」的动作，按妹妹的设计放到 heartbeat 之后做（见 watch → syncMail）。
  // 2026-11-07：原来是扫本地 postbox 目录数 .read 标记；postbox 退役后改问 IMAP。
  // 代价说清楚：这一格从「纯本地」变成一次网络请求（实测 1-3 秒）。六格是并行跑的，
  // 不再单独拖慢开机；连不上报 skip 不报 fail —— 邮箱抽风不等于这台机没起来。
  const doMailLocal = async () => {
    const st = await readMailbox(true);
    if (!st.ok) return ['skip', '邮箱未取到'];
    return ['ok', st.unread ? ('未读 ' + st.unread) : '无未读'];
  };

  // 2026-10-22：这里原来有个 doMail()，调 `postbox fetch --from kokonoe --json`，失败被 catch 吞成「无新信」。
  // 它从来没被调用过（第 389 行绑的是 doMailLocal），而 postbox fetch 恰恰是最慢的一步（B 上实测 29 秒）。
  // 留着只会让下一个读代码的人去修一条不存在的路径 —— BBS #65 就是这么来的。删掉，把为什么删写在这里。

  const doParity = async () => {
    const lo = TOOLS ? path.join(TOOLS, 'loomer', 'bin.mjs') : null;
    if (SLOT === ORCHESTRATOR && lo && fs.existsSync(lo)) {
      // 编排机（A）：真跑一遍，并把结果发布到 C，别的机器直接读这份
      const s = await run(process.execPath, [lo, 'status', '--json'], { timeoutMs: 180000 });
      let counts = null;
      try { counts = JSON.parse(s.out).counts; } catch {}
      if (!counts) return ['fail', '没吐出 JSON'];
      // 2026-10-24：留一份全量读数。启动那一刻如果冒出一条瞬时的越线，事后只看 counts 查不出是哪一行
      // （今天 14:58 的 boot 卡报「越线 1」，三分钟后再跑两次都是 0，原始 JSON 没留，只能记个悬案）。
      try { fs.writeFileSync(path.join(os.homedir(), '.dsh', 'dsh-boot-status.json'), s.out); } catch {}
      const summary = { at: new Date().toISOString(), by: SLOT, counts };
      await publishFleet(summary);
      const bad = counts.unregistered + counts.mustMatch + counts.residual;
      return [bad ? 'warn' : 'ok', '未登记 ' + counts.unregistered + ' / 越线 ' + counts.mustMatch + ' / 残留 ' + counts.residual];
    }
    // 非编排机：读 A 发布的那份。没有 / 太旧就如实说，不假装自己算过。
    const f = await readFleet();
    if (!f) return ['skip', '没有 loomer（也没取到 A 的读数）'];
    const ageMin = Math.round((Date.now() - Date.parse(f.at)) / 60000);
    const c = f.counts || {};
    const bad = (c.unregistered || 0) + (c.mustMatch || 0) + (c.residual || 0);
    const stale = ageMin > 1440;
    return [stale ? 'warn' : (bad ? 'warn' : 'ok'),
      '未登记 ' + (c.unregistered || 0) + ' / 越线 ' + (c.mustMatch || 0) + ' / 残留 ' + (c.residual || 0) + '（A 报，' + (ageMin < 60 ? ageMin + ' 分钟前' : Math.round(ageMin / 60) + ' 小时前') + '）'];
  };

  // 四个一起跑：谁先回来谁先亮，互不排队
  // ⑤ 知识库（weaver）：只报「读得到 + 有多少条」，读不到才是问题
  const doKb = async () => {
    if (!TOOLING) return ['skip', '没有 .tooling'];
    const r = await run(process.execPath, [path.join(TOOLING, 'lib', 'kb.mjs'), 'stats'], { timeoutMs: 45000 });
    if (r.code !== 0) return ['fail', (r.err || '').trim().slice(0, 80) || 'kb 读不到'];
    let total = 0;
    for (const line of (r.out || '').split('\n')) {
      const m = /^\S+\s+(\d+)\s+\d{4}-/.exec(line.trim());
      if (m) total += Number(m[1]);
    }
    return ['ok', total ? (total + ' 条') : '已读取'];
  };

  // ⑥ 证据账本（ACP）：待接纳的 candidate 数是唯一值得看的数
  const doAcp = async () => {
    if (!TOOLING) return ['skip', '没有 .tooling'];
    const r = await run(process.execPath, [path.join(TOOLING, 'lib', 'acp.mjs'), 'stats'], { timeoutMs: 45000 });
    if (r.code !== 0) return ['fail', (r.err || '').trim().slice(0, 80) || 'acp 读不到'];
    const ev = /evidence\s+(\d+)/.exec(r.out || '');
    const cand = /candidate\s+(\d+)/.exec(r.out || '');
    if (!ev) return ['fail', '看不懂 stats 输出'];
    // 每天都有几十条待接纳是常态（C 每小时收一次）；只有积压到 100 以上才值得亮黄灯
    const pending = Number(cand ? cand[1] : 0);
    return [pending > 100 ? 'warn' : 'ok', '证据 ' + ev[1] + (cand ? ' / 待接纳 ' + pending : '')];
  };

  await Promise.all([doOnline, doGit, doMailLocal, doParity, doKb, doAcp].map(async (fn, i) => {
    try {
      const [state, detail] = await fn();
      setStep(i, state, detail);
    } catch (e) {
      setStep(i, 'fail', String(e && e.message || e).slice(0, 100));
    }
  }));

  const elapsed = Date.now() - t0;
  const doc = { slot: SLOT, host: os.hostname(), at: new Date().toISOString(), elapsedMs: elapsed, steps: STEPS };
  try { fs.writeFileSync(path.join(os.homedir(), '.dsh', 'dsh-boot.json'), JSON.stringify(doc, null, 2)); } catch {}
  if (process.argv.includes('--json')) console.log(JSON.stringify(doc, null, 2));
  else console.log('启动对齐完成，用时 ' + elapsed + ' ms');
}

/**
 * 一次把 C 上心跳目录的全部 *.json 拉到本地临时目录，返回 { ok, docs, dir, err }。
 *
 * 2026-11-08「合并调用」：一轮 watch 里原来对同一批字节读了三次 ——
 *   lastHeartbeat() 单独 ssh 取自己那份、portsync 子进程自己 readAllHeartbeats() 又 scp 一趟、
 *   再加 pushHeartbeat 的 scp 上传。B 实测每 2 分钟 5 次登录，其中 3 次读的是同一批文件。
 * 现在读只此一次：下游（lastHeartbeat / portsync）都从这个 bundle 取。
 *
 * 约定：**失败返回 ok:false 而不是空 docs** —— 「读不到」和「没有心跳」是两件事，
 * 前者不能当成后者（否则会把一台离线机器误判成没登记过，或者把一次网络抖动误判成正常）。
 * dir 由调用方负责清理（portsync 子进程还要用它）。
 */
async function fetchHeartbeatBundle() {
  let dir = null;
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-'));
    const r = await run('scp', ['-q', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8',
      HEARTBEAT_HOST + ':' + HEARTBEAT_DIR + '/*.json', '.'], { timeoutMs: 25000, cwd: dir });
    if (r.code !== 0) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
      return { ok: false, docs: {}, dir: null, err: (r.stderr || r.err || '').trim().slice(0, 160) };
    }
    const docs = {};
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
      try {
        const d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        if (d && typeof d === 'object' && !Array.isArray(d)) docs[f.replace(/\.json$/, '')] = d;
      } catch {}
    }
    return { ok: true, docs, dir };
  } catch (e) {
    if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
    return { ok: false, docs: {}, dir: null, err: String(e && e.message || e).slice(0, 160) };
  }
}

/** 一次把四台的心跳都拉到本地临时目录（一次 scp，多文件） */
async function readAllHeartbeats(bundle) {
  // 2026-11-08：调用方已拉过 bundle 就直接用，别为同一批字节再登录一次。
  if (bundle && bundle.ok) return portsFromDocs(bundle.docs);
  let dir = null;
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-'));
    const r = await run('scp', ['-q', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8',
      HEARTBEAT_HOST + ':' + HEARTBEAT_DIR + '/*.json', '.'], { timeoutMs: 25000, cwd: dir });
    if (r.code !== 0) return {};
    const docs = {};
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
      try { docs[f.replace(/\.json$/, '')] = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch {}
    }
    return portsFromDocs(docs);
  } catch { return {}; }
  finally { if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} } }
}

/** 把心跳文档集合折算成 { slot: {port, age} } —— portsync 要的形状 */
function portsFromDocs(docs) {
  const out = {};
  for (const d of Object.values(docs || {})) {
    if (d && d.slot && d.webPort) {
      out[d.slot] = { port: Number(d.webPort), age: Math.round((Date.now() - Date.parse(d.ts)) / 1000) };
    }
  }
  return out;
}

/** 读某台机器最近一次心跳（从 C 拉，走 scp） */
async function readHeartbeatOf(slot) {
  let dir = null;
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-'));
    const r = await run('scp', ['-q', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8',
      HEARTBEAT_HOST + ':' + HEARTBEAT_DIR + '/' + slot + '.json', slot + '.json'], { timeoutMs: 15000, cwd: dir });
    if (r.code !== 0) return null;
    return JSON.parse(fs.readFileSync(path.join(dir, slot + '.json'), 'utf8'));
  } catch { return null; }
  finally { if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} } }
}

/** 把这份读数发布到 C，供其它机器读（同一份事实，不各算各的） */
async function publishFleet(summary) {
  try {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshfl-'));
    fs.writeFileSync(path.join(tmpDir, 'FLEET.json'), JSON.stringify(summary, null, 2), 'utf8');
    await run('scp', ['-q', '-o', 'BatchMode=yes', 'FLEET.json', HEARTBEAT_HOST + ':' + HEARTBEAT_DIR + '/FLEET.json'], { timeoutMs: 15000, cwd: tmpDir });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {}
}

/** 读 C 上的 FLEET.json —— 同样走 scp 下载，不用「ssh + 远端命令」那条路 */
async function readFleet() {
  let dir = null;
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshfl-'));
    const r = await run('scp', ['-q', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8',
      HEARTBEAT_HOST + ':' + HEARTBEAT_DIR + '/FLEET.json', 'FLEET.json'], { timeoutMs: 15000, cwd: dir });
    if (r.code !== 0) return null;
    return JSON.parse(fs.readFileSync(path.join(dir, 'FLEET.json'), 'utf8'));
  } catch { return null; }
  finally { if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} } }
}

/**
 * 真同步：fetch + 只在「干净且仅落后」时快进。
 * 有本地改动或领先一律不动 —— 那种情况要人来看，不是脚本能替她决定的。
 */
async function syncRepo() {
  if (!REPO) return;
  const dirty = await run('git', ['-C', REPO, 'status', '--porcelain'], { timeoutMs: 20000 });
  const hasDirty = (dirty.out || '').trim().split('\n').some((l) => l.trim() && !l.startsWith('??'));
  const f = await run('git', ['-C', REPO, 'fetch', 'origin', 'main'], { timeoutMs: 90000 });
  if (f.code !== 0) return;
  const c = await run('git', ['-C', REPO, 'rev-list', '--left-right', '--count', 'HEAD...origin/main'], { timeoutMs: 15000 });
  const m = /(\d+)\s+(\d+)/.exec(c.out || '');
  const ahead = m ? Number(m[1]) : 0;
  const behind = m ? Number(m[2]) : 0;
  if (behind === 0) return;
  if (ahead > 0 || hasDirty) {
    if (process.argv.includes('--verbose')) console.log('落后 ' + behind + '，但有本地改动/领先提交，不动');
    return;
  }
  const ff = await run('git', ['-C', REPO, 'merge', '--ff-only', 'origin/main'], { timeoutMs: 60000 });
  console.log('快进 ' + behind + ' 个提交：' + (ff.code === 0 ? 'ok' : (ff.err || '').trim().slice(0, 80)));
}

// ── 邮箱台账（2026-11-07：postbox 退役，异步通信统一走域名邮箱）──────────────
// 启动卡的「来信」格和心跳写的 fleet-state.json 要的是同一个数（INBOX 未读），
// 两处各写一遍必然漂，所以收在这里一层。IMAP 一次连接 1-3 秒、心跳 2 分钟一轮，
// 未读数不是秒级指标 —— 5 分钟缓存，别每轮都连。
let mailCache = { at: 0, unread: 0, total: 0, ok: false };

function mailPython () {
  const bundled = path.join(os.homedir(), '.dsh', 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python', 'python.exe');
  let hasBundled = null;
  try { hasBundled = fs.existsSync(bundled) ? bundled : null; } catch {}
  return [process.env.DSH_MAIL_PYTHON, hasBundled, 'python', 'python3'].filter(Boolean);
}

async function readMailbox (force) {
  if (!force && mailCache.ok && Date.now() - mailCache.at < 300000) return mailCache;
  const script = path.join(os.homedir(), '.dsh-mail', 'mail.py');
  try { if (!fs.existsSync(script)) return { ...mailCache, ok: false }; } catch { return { ...mailCache, ok: false }; }
  for (const py of mailPython()) {
    const r = await run(py, [script, 'unread'], { timeoutMs: 12000 });
    if (r.code !== 0) continue;
    try {
      const j = JSON.parse(String(r.out || '').trim());
      mailCache = { at: Date.now(), unread: Number(j.unread) || 0, total: Number(j.total) || 0, ok: true };
      return mailCache;
    } catch {}
  }
  return { ...mailCache, ok: false };
}

/** 把「本机未读」写成一个可被界面读到的小文件（纯本地，不跨机） */
async function writeFleetState() {
  // 2026-11-07：unread/total 的来源从 postbox 本地目录改成邮箱 INBOX（readMailbox）。
  // 多写一个 mailSource 字段：取不到时下面界面能显示「来源不可用」，而不是假装 0 未读。
  const st = await readMailbox(false);
  try {
    const file = path.join(os.homedir(), '.dsh', 'fleet-state.json');
    const prev = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    const doc = {
      ...prev, slot: SLOT, role: ROLE,
      unread: st.unread, total: st.total,
      mailAt: new Date().toISOString(),
      mailSource: st.ok ? 'imap' : 'unavailable',
    };
    fs.writeFileSync(file, JSON.stringify(doc, null, 2));
  } catch {}
}

/** 2026-11-07 退役：postbox 不再用了，取信改成读邮箱（见 readMailbox）。
 *  函数体留空是为了不动 watch 里的调用点，也留个「这里曾经是什么」的锚：
 *  原来这里每 2 分钟 ssh 去 kokonoe / akari 的 outbox 里取信 —— 那条路的代价写在
 *  weaver wv-20261021-004（Windows 侧 ssh+stdin 会挂到超时），而邮箱是对方离线也能投的，
 *  两相对比没什么好犹豫的。要素材看 dsh-boot.mjs.bak-20261107-pre-mailbox。
 */
async function syncMail() {
  return;
}

async function dshRunning() {
  if (process.platform === 'win32') {
    const r = await run('tasklist', ['/fi', 'imagename eq DeepSeek Harness.exe', '/nh'], { timeoutMs: 15000 });
    return /DeepSeek Harness\.exe/i.test(r.out || '');
  }
  const r = await run('sh', ['-c', "pgrep -f 'dsh|deepseek-harness' | head -1"], { timeoutMs: 15000 });
  return !!(r.out || '').trim();
}

async function lastHeartbeat(bundle) {
  // 2026-11-08：调用方已拉过 bundle 就直接取，不再单独登录一趟（原来这一趟只为读一个文件）。
  if (bundle && bundle.ok) {
    const d = bundle.docs[SLOT];
    return d && typeof d === 'object' ? d : null;
  }
  const script = [
    "import fs from 'node:fs';",
    "const f = " + JSON.stringify(HEARTBEAT_DIR) + " + '/' + " + JSON.stringify(SLOT) + " + '.json';",
    "try { console.log(fs.readFileSync(f, 'utf8')); } catch { console.log('{}'); }",
  ].join('\n');
  const r = await run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', HEARTBEAT_HOST, 'node', '--input-type=module', '-'],
    { timeoutMs: 20000, input: script + '\n' });
  try { return JSON.parse((r.out || '{}').trim()); } catch { return null; }
}

async function checkOnC() {
  const dir = HEARTBEAT_DIR;
  // 必须排除自己写的 STATUS.json —— 它是数组，当成心跳解析会得到 undefined.slot 直接把 check 打崩（实测）
  const files = fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'STATUS.json' && f !== 'FLEET.json')
    : [];
  const now = Date.now();
  const rows = [];
  for (const f of files) {
    let d = null;
    try { d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
    if (!d || typeof d !== 'object' || Array.isArray(d)) continue;
    const age = (now - Date.parse(d.ts)) / 1000;
    const limit = (d.intervalSec || INTERVAL_SEC) * (d.missLimit || MISS_LIMIT);
    const state = d.state === 'offline' ? 'offline' : (age > limit ? 'stale' : 'online');
    // 旧格式/手写的文件可能没有 slot 字段 —— 用文件名兜底，不能让一条坏数据把整张表打崩
    const slot = String(d.slot || f.replace(/\.json$/, '') || '?');
    rows.push({ slot, host: d.host || '?', state, ageSec: Math.round(age), limitSec: limit });
  }
  rows.sort((a, b) => a.slot.localeCompare(b.slot));
  if (process.argv.includes('--json')) { console.log(JSON.stringify(rows, null, 2)); return; }
  for (const r of rows) {
    const tag = r.state === 'online' ? '在线' : r.state === 'stale' ? '异常下线' : '已下线';
    console.log(r.slot.toUpperCase() + '  ' + tag + '  (最后心跳 ' + r.ageSec + 's 前, 阈值 ' + r.limitSec + 's)  ' + r.host);
  }
  if (!rows.length) console.log('还没有任何心跳');
}

main().catch((e) => { console.error(e && e.stack || String(e)); process.exitCode = 1; });