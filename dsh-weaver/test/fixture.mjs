/**
 * dsh-weaver 测试夹具（2026-09-10 新增）。
 *
 * 为什么需要它：测试此前**直连真实生产知识库**
 * （C:\Users\Administrator\.dsh\weaver-kb\db）做检索，而检索路径带一条
 * best-effort 写回（UPDATE entries SET access_count …），于是「跑一次测试就改一次
 * 生产数据」——lore 库实测有 13 条 access_count 被刷到 46（09-09 审计时全库为 0）。
 *
 * 本夹具按生产 schema（PRAGMA table_info(entries) 实测 + entries_fts 虚拟表 +
 * ai/ad/au 三个同步触发器）在**临时目录**建同构库并塞入固定种子，
 * 由 lib/weaver-query.mjs 的 setDbRoot() 把模块指向临时目录。
 * 生产库从此不参与任何测试。
 */

import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setDbRoot } from '../lib/weaver-query.mjs'

/** 生产 schema 同构 DDL（列与顺序照抄 PRAGMA table_info(entries) 实测结果）。 */
const DDL = `
CREATE TABLE entries (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  summary     TEXT NOT NULL,
  body        TEXT NOT NULL,
  source      TEXT,
  tags        TEXT NOT NULL DEFAULT '[]',
  confidence  REAL DEFAULT 1.0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  access_count INTEGER DEFAULT 0,
  last_access TEXT,
  skill_type  TEXT,
  period      TEXT,
  category    TEXT DEFAULT 'general',
  game        TEXT DEFAULT 'hsr',
  node_type   TEXT DEFAULT NULL
);
CREATE VIRTUAL TABLE entries_fts USING fts5(
  title, summary, body, tags,
  content='entries', content_rowid='rowid', tokenize='unicode61'
);
CREATE TRIGGER entries_ai AFTER INSERT ON entries BEGIN
  INSERT INTO entries_fts(rowid, title, summary, body, tags)
  VALUES (new.rowid, new.title, new.summary, new.body, new.tags);
END;
CREATE TRIGGER entries_ad AFTER DELETE ON entries BEGIN
  INSERT INTO entries_fts(entries_fts, rowid, title, summary, body, tags)
  VALUES ('delete', old.rowid, old.title, old.summary, old.body, old.tags);
END;
CREATE TRIGGER entries_au AFTER UPDATE ON entries BEGIN
  INSERT INTO entries_fts(entries_fts, rowid, title, summary, body, tags)
  VALUES ('delete', old.rowid, old.title, old.summary, old.body, old.tags);
  INSERT INTO entries_fts(rowid, title, summary, body, tags)
  VALUES (new.rowid, new.title, new.summary, new.body, new.tags);
END;
`

/**
 * 固定种子。刻意覆盖四类检索语义：
 *  - CJK 子串（星神 / 阮梅 → 分隔符归一后命中「阮·梅造物」）
 *  - 拉丁词多词召回（weaver / SQLite / 备份）
 *  - **字面通配符**（标题含 % 与 _）—— LIKE 转义是否真的生效，全靠这两条
 *  - 条目数远多于 limit，用来验「只对实际返回的条目计数」
 */
export const SEEDS = {
  lore: [
    { id: 'wv-20260101-001', title: '星神与命途体系', summary: '星穹铁道的星神设定与命途划分', tags: '["lore","hsr"]', body: '星神与命途体系正文：共 18 位星神，命途决定角色定位。', game: 'hsr', category: '世界观' },
    { id: 'wv-20260101-002', title: '阮·梅造物', summary: '天才俱乐部成员阮梅的造物设定', tags: '["lore","hsr"]', body: '阮·梅造物正文：猫猫糕与拟造生命的设定。', game: 'hsr', category: '世界观' },
    { id: 'wv-20260101-003', title: '匹诺康尼梦境设定', summary: '同谐与秩序的冲突背景', tags: '["lore"]', body: '匹诺康尼正文。', game: 'ak' },
    { id: 'wv-20260101-004', title: '星神与命途体系（补遗）', summary: '星神补充条目，用于验证只对返回条目计数', tags: '["lore"]', body: '补遗正文。', game: 'ak' },
    { id: 'wv-20260101-005', title: '星神与命途体系（附录）', summary: '星神附录条目，同样用于计数验证', tags: '["lore"]', body: '附录正文。', game: 'hsr' },
    { id: 'wv-20260101-006', title: '星神与命途体系（索引）', summary: '星神索引条目', tags: '["lore"]', body: '索引正文。', game: 'hsr' },
    { id: 'wv-20260101-007', title: '星神与命途体系（详解）', summary: '星神详解条目', tags: '["lore"]', body: '详解正文。', game: 'endfield' },
    { id: 'wv-20260101-008', title: '星神与命途体系（年表）', summary: '星神年表条目', tags: '["lore"]', body: '年表正文。', game: 'endfield' },
  ],
  'work-skill': [
    { id: 'wv-20260102-001', title: 'weaver 清理与备份流程', summary: '知识库维护标准流程：先快照校验再清理', tags: '["weaver","sqlite"]', body: 'weaver 清理备份流程正文：快照 → 校验 → 清理 → 复查。' },
    { id: 'wv-20260102-002', title: 'SQLite 备份策略', summary: 'SQLite 在线备份与 VACUUM INTO', tags: '["sqlite"]', body: 'SQLite 备份正文。' },
    { id: 'wv-20260102-003', title: '记忆系统的蒸馏流程', summary: '记忆蒸馏与账本归档', tags: '["memory"]', body: '蒸馏流程正文。' },
    { id: 'wv-20260102-004', title: '命中率 100% 的假象', summary: '标题含字面百分号，用于验证 LIKE 转义', tags: '["metrics"]', body: '百分号正文。' },
    { id: 'wv-20260102-005', title: 'snake_case 命名约定', summary: '标题含字面下划线，用于验证 LIKE 转义', tags: '["style"]', body: '下划线正文。' },
    { id: 'wv-20260102-006', title: 'weaver 里清理备份的记录', summary: '多词 + 单字停用词（里/的）混排的召回用例', tags: '["weaver"]', body: '多词召回正文。' },
  ],
  workflow: [
    { id: 'wv-20260103-001', title: '知识库维护标准流程', summary: '全库快照校验 → 清理 → 复查 → 记录', tags: '["workflow"]', body: '维护流程正文。' },
  ],
}

/** 在临时目录建同构库并写入种子；返回库根目录。 */
export function buildFixtureRoot() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-weaver-fixture-'))
  const now = new Date('2026-01-01T00:00:00.000Z').toISOString()
  for (const [lib, rows] of Object.entries(SEEDS)) {
    const db = new DatabaseSync(join(root, lib + '.db'))
    try {
      db.exec(DDL)
      const stmt = db.prepare(
        'INSERT INTO entries (id, title, summary, body, source, tags, confidence, created_at, updated_at, access_count, category, game) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)'
      )
      for (const r of rows) stmt.run(r.id, r.title, r.summary, r.body, 'fixture:' + lib, r.tags, 1.0, now, now, r.category ?? 'general', r.game ?? 'hsr')
    } finally { db.close() }
  }
  return root
}

let root = null
let restore = null

/** 建夹具并把模块指向它（幂等；restoreFixture() 还原）。 */
export function useFixtureRoot() {
  if (!root) {
    root = buildFixtureRoot()
    restore = setDbRoot(root)
  }
  return root
}

/** 还原库根目录并删除临时目录。 */
export function restoreFixture() {
  if (restore) { restore(); restore = null }
  if (root) { rmSync(root, { recursive: true, force: true }); root = null }
}

/** 读一条种子的 access_count（打开的是临时库，与生产无关）。 */
export function accessCount(lib, id) {
  const db = new DatabaseSync(join(useFixtureRoot(), lib + '.db'), { readOnly: true })
  try {
    return db.prepare('SELECT access_count, last_access FROM entries WHERE id = ?').get(id) ?? null
  } finally { db.close() }
}
