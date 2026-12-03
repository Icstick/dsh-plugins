// dsh-diag-port —— 只读诊断口（2026-10-04 自研，objective ⑧ 的后半）
//
// ── 装了三轮才装上的教训，全留在这儿 ────────────────────────────────
// ① 顶层 `inject: ['webServer','connection']` → **插件一直 pending**（服务就绪得晚），
//    路由 404 且**静默**。正解：`inject = []` + apply 里 `ctx.inject(['webServer'], cb)`。
// ② package.json 缺 `exports` 与 `dsh.bundle.patch` → DSH **不当它是 bundle**，还是 404。
//    正解：照装成功的插件补字段（见 evidence/lead-verify/pkg-field-diff.cjs）。
// ③ 栅栏只在**拒绝时**写头 → 放行时从响应头**看不出栅栏走没走到**。
//    正解：**每次判定都写** `x-route-guard`（照 dsh-backup/lib/route-guard.mjs 的设计）。
//
// 栅栏四道闸（与 dsh-backup/lib/route-guard.mjs **同源**；那边是 security 线的产物，
// 已在本机实测出 401。这里自包含实现，不跨插件 import —— 但**语义必须与它对齐**）：
//   1) Host 头解析得出 → 否则 403
//   2) Host 必须是回环名（localhost / 127.0.0.1 / ::1）→ 挡 DNS rebinding
//   3) Origin 给了就必须与 Host 完全相同（host:port 级）→ 挡跨站 CSRF
//   4) 再问宿主 connection.requestRejection → 401（浏览器未认证）/ 403 / 放行

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

const CACHE_MS = 30000;
const GUARD_HEADER = 'x-route-guard';
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
let cache = { at: 0, body: null };

function isLoopbackHostname(h) {
  if (!h) return false;
  const x = String(h).toLowerCase();
  if (x === 'localhost' || x === '[::1]') return true;
  return LOOPBACK.has(x);
}
function headerOf(req, name) {
  try { const v = req.headers[name]; return Array.isArray(v) ? v[0] : v } catch { return undefined }
}

function findDoctor() {
  const cands = [
    path.join(process.env.DSH_WORKSPACE || 'D:\\DSH_workspace', '.tooling', 'scripts', 'dsh-doctor.mjs'),
    path.join(process.cwd(), '.tooling', 'scripts', 'dsh-doctor.mjs'),
  ];
  for (const p of cands) { try { if (fs.existsSync(p)) return p } catch {} }
  return null;
}

function runDoctor(full) {
  const now = Date.now();
  if (cache.body && now - cache.at < CACHE_MS) return { ...cache.body, cached: true };
  const script = findDoctor();
  if (!script) return { ok: false, error: '找不到 dsh-doctor.mjs' };
  const args = [script, '--json'];
  if (full) args.push('--full');
  // ⚠️ 宿主进程里未必有 LOCALAPPDATA（实测：doctor 报 '读 app.asar 失败: ENOENT'，
  //    因为 path.join('', 'Programs', ...) 变成了相对路径）。所以显式把它补回去。
  const env = { ...process.env };
  if (!env.LOCALAPPDATA && process.env.USERPROFILE) env.LOCALAPPDATA = path.join(process.env.USERPROFILE, 'AppData', 'Local');
  if (!env.DSH_WORKSPACE) env.DSH_WORKSPACE = 'D:\\DSH_workspace';
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 180000, env });
  let parsed = null;
  try { parsed = JSON.parse(r.stdout || '') } catch {}
  const body = { ok: true, exit: r.status, ranFull: !!full, at: new Date().toISOString(), report: parsed,
    raw: parsed ? undefined : String(r.stdout || r.stderr || '').slice(0, 2000) };
  cache = { at: now, body };
  return body;
}

export const name = 'dsh-diag-port';
export const inject = [];   // 顶层不要求服务（要求了就 pending，见头部 ①）

export function apply(ctx, config = {}) {
  const basePath = config.path || '/dsh-diag';
  let warned = false;

  /** 四道闸。**每次调用都写 x-route-guard**（放行也写）—— 否则无法从外部判断栅栏走没走到。 */
  function guard(req, res, scope) {
    const mark = (v) => { try { res.setHeader(GUARD_HEADER, v) } catch {} };
    // 1) Host
    const rawHost = headerOf(req, 'host');
    if (!rawHost) { mark('deny-host'); res.statusCode = 403; res.end(); return true; }
    let hostname = null, hostFull = null;
    try { const u = new URL('http://' + rawHost); hostname = u.hostname; hostFull = u.host } catch { }
    // 2) 回环名
    if (!isLoopbackHostname(hostname)) { mark('deny-rebind'); res.statusCode = 403; res.end(); return true; }
    // 3) Origin（给了就必须与 Host 同源）
    const origin = headerOf(req, 'origin');
    if (origin !== undefined && origin !== null && origin !== 'null') {
      try {
        if (new URL(origin).host.toLowerCase() !== String(hostFull).toLowerCase()) {
          mark('deny-origin'); res.statusCode = 403; res.end(); return true;
        }
      } catch { mark('deny-origin'); res.statusCode = 403; res.end(); return true; }
    }
    // 4) 宿主认证
    try {
      const cands = [
        scope && (scope.connection || (typeof scope.get === 'function' ? scope.get('connection') : null)),
        ctx.connection,
        (typeof ctx.get === 'function' ? ctx.get('connection') : null),
      ];
      const conn = cands.find((c) => c && typeof c.requestRejection === 'function');
      if (!conn) {
        if (!warned) { warned = true; try { console.warn('[dsh-diag] connection.requestRejection 取不到 —— 只剩前三道闸（回环+Origin）') } catch {} }
        mark('local');
        return false;
      }
      const code = conn.requestRejection(req);
      if (code === undefined || code === null || code === false) { mark('connection'); return false; }
      mark('connection-deny');
      res.statusCode = typeof code === 'number' ? code : 403;
      res.end();
      return true;
    } catch { mark('local'); return false; }
  }

  const send = (res, obj) => {
    res.statusCode = 200;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end(JSON.stringify(obj, null, 2));
  };

  if (typeof ctx.inject !== 'function') { try { console.warn('[dsh-diag] 无 ctx.inject，路由跳过') } catch {} return; }

  ctx.inject(['webServer'], (scope) => {
    try {
      const ws = (scope && scope.webServer) || scope;
      if (!ws || typeof ws.register !== 'function') {
        try { console.warn('[dsh-diag] webServer 作用域没有 register：' + (scope ? Object.keys(scope).slice(0, 12).join(',') : 'null')) } catch {}
        return;
      }
      const mk = (routePath, handler) => ws.register({
        kind: 'exact',
        path: routePath,
        handler: async (req, res) => {
          if (guard(req, res, scope)) return;
          try { send(res, await handler(req)) } catch (err) {
            res.statusCode = 500;
            res.setHeader('content-type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err) }));
          }
        },
      });
      mk(basePath + '/status', async () => runDoctor(false));
      mk(basePath + '/full', async () => runDoctor(true));
      mk(basePath + '/ping', async () => ({ ok: true, at: new Date().toISOString() }));
      try { console.log('[dsh-diag] 已注册 3 条只读路由 @ ' + basePath) } catch {}
    } catch (e) {
      try { console.warn('[dsh-diag] 路由注册失败（不影响宿主）：' + ((e && e.message) || e)) } catch {}
    }
  });
}

export default { name, inject, apply };