// scripts/fleet-probe.cjs —— 跨机巡检的远端探针（B19 R5）
//
// 设计约束：**不依赖 DSH 活着**，也不 import 任何插件代码——只读两个文件：
//   <dshHome>/maid-sentinel/status.json   哨兵写的宿主自述
//   <dshHome>/context-maid/maid.db        审计库（WAL，必须先拷贝再开）
// 用法：node fleet-probe.cjs <dshHome>
// 输出：一行 JSON（stdout），任何异常都降级成 { ok: false, error }，不抛栈。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function main(home) {
  const out = { ok: true, home, status: null, audit: null, error: null };
  const statusPath = path.join(home, 'maid-sentinel', 'status.json');
  try {
    out.status = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
  } catch (e) {
    out.ok = false;
    out.error = 'status.json: ' + e.code;
  }
  const dbPath = path.join(home, 'context-maid', 'maid.db');
  if (fs.existsSync(dbPath)) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-'));
    try {
      for (const suffix of ['', '-wal', '-shm']) {
        const src = dbPath + suffix;
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(tmp, 'maid.db' + suffix));
      }
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(path.join(tmp, 'maid.db'), { readOnly: true });
      const last = db.prepare('select op, ts, summary from maid_audit order by id desc limit 1').get();
      const ops = db.prepare('select op, count(*) c from maid_audit group by op').all();
      const folds = db.prepare("select count(*) c from maid_audit where op = 'fold'").get();
      out.audit = {
        lastOp: last ? last.op : null,
        lastTs: last ? last.ts : null,
        lastSummary: last ? String(last.summary || '').slice(0, 80) : null,
        ops: Object.fromEntries(ops.map((r) => [r.op, r.c])),
        folds: folds ? folds.c : 0,
      };
      db.close();
    } catch (e) {
      out.ok = false;
      out.error = (out.error ? out.error + '; ' : '') + 'audit: ' + (e.message || e);
    } finally {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 清不掉也不影响结论 */ }
    }
  } else {
    out.ok = false;
    out.error = (out.error ? out.error + '; ' : '') + 'maid.db 不存在（maid 从未装载过？）';
  }
  process.stdout.write(JSON.stringify(out));
}

main(process.argv[2] || process.env.DSH_HOME || '');
