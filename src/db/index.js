'use strict';

/**
 * SQLite 连接层
 *
 * 为什么不用 JSON：库存/凭证/配额是"必须原子"的动作。
 * 同一张票被两个人同时取走，JSON 文件只能靠运气；SQLite 的
 * BEGIN IMMEDIATE 是唯一可靠的兜底。
 *
 * 库文件：<DESK_DATA_ROOT>/data/desk.db（默认 ~/XianyuDesk/data/desk.db）
 * 备份：  <DESK_DATA_ROOT>/backups/desk-<版本>-<时间>.db
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const Database = require('better-sqlite3');

const ROOT = process.env.DESK_DATA_ROOT
  ? path.resolve(process.env.DESK_DATA_ROOT)
  : path.join(os.homedir(), 'XianyuDesk');
const DATA_DIR = path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'desk.db');
const BACKUP_DIR = path.join(ROOT, 'backups');
const SCHEMA_FILE = path.join(__dirname, 'schema.sql');

const SCHEMA_VERSION = 3;

/** 逐版本迁移 v1 → v2：出票改走大麦人工，删除单票保险箱与旧改价任务 */
const MIGRATIONS = {
  2: d => {
    d.exec('DROP TABLE IF EXISTS unit');
    d.exec('DROP TABLE IF EXISTS price_task');
  },
  /**
   * v2 → v3：挂单从"挂票档"改为"挂场次"
   *
   * 真实数据里 6 个票档共用同一个 itemId：一条低价引流链接覆盖整场，
   * 客户从链接进来问哪个档就报哪个档的底价。旧表按 tier 建，会把
   * 一条链接拆成 6 条重复挂单。这里把老数据按 tier→session 归并后重建
   * （表结构已由 parkLegacyListing + schema.sql 换好）。
   */
  3: d => {
    const parked = d.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='listing_old_v2'").get();
    if (!parked) return;
    d.exec(`
      INSERT OR IGNORE INTO listing
        (id, session_id, account_id, platform, item_id, title, list_price, status, note, created_at, updated_at)
      SELECT l.id, t.session_id, l.account_id, COALESCE(l.platform,'xianyu'), COALESCE(l.item_id,''),
             COALESCE(l.title,''), COALESCE(l.list_price,0), COALESCE(l.status,'active'),
             COALESCE(l.note,''), COALESCE(l.created_at,0), COALESCE(l.updated_at,0)
      FROM listing_old_v2 l JOIN tier t ON t.id = l.tier_id
    `);
    d.exec('DROP TABLE IF EXISTS listing_old_v2');
  },
};

let db = null;
let migrated = false;
let migrating = false;
let lastMig = null;

function open() {
  if (db) return db;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  db = new Database(DB_FILE);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  // 谁先碰库谁负责把表建出来。以前只有 main.js 启动时那一处调 migrate()，
  // 但模块顶层（marketRotator.create() → setting.get()）会比它更早读 setting 表，
  // 新装的机器上表还不存在 → 第一次启动直接崩（老库有表，所以一直没暴露）。
  if (!migrated && !migrating) {
    migrating = true;
    try { lastMig = migrate(); } finally { migrating = false; }
  }
  return db;
}

function getSchemaVersion() {
  const d = open();
  const has = d
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='meta'")
    .get();
  if (!has) return 0;
  const row = d.prepare("SELECT value FROM meta WHERE key='schema_version'").get();
  return row ? Number(row.value) : 0;
}

/**
 * v2 的 listing 是挂票档（tier_id），schema.sql 里却有
 * CREATE INDEX ... listing(session_id)，旧库直接跑 schema 会在建索引时报
 * "no such column: session_id"。所以先把旧表改名腾位置，schema 建好新表后
 * 由 v3 迁移把数据搬过来。
 */
function parkLegacyListing(d) {
  const cols = d.prepare('PRAGMA table_info(listing)').all().map(c => c.name);
  if (!cols.length || cols.includes('session_id')) return false;
  d.exec('DROP INDEX IF EXISTS idx_listing_tier');
  d.exec('DROP INDEX IF EXISTS idx_listing_acc');
  d.exec('DROP INDEX IF EXISTS uniq_listing_item');
  d.exec('DROP TABLE IF EXISTS listing_old_v2');
  d.exec('ALTER TABLE listing RENAME TO listing_old_v2');
  return true;
}

/** 幂等迁移：schema.sql 全部 IF NOT EXISTS，可反复执行 */
function migrate() {
  if (migrated) return lastMig || { ok: true, from: SCHEMA_VERSION, to: SCHEMA_VERSION };
  const d = open();
  const from = getSchemaVersion();
  if (from > SCHEMA_VERSION) {
    throw new Error(`数据库版本 ${from} 高于程序支持的 ${SCHEMA_VERSION}，请升级软件`);
  }
  const sql = fs.readFileSync(SCHEMA_FILE, 'utf8');
  parkLegacyListing(d);
  d.exec(sql);
  // 按版本顺序跑结构迁移（只对已存在的旧库有意义）
  for (let v = (from || 1) + 1; v <= SCHEMA_VERSION; v++) {
    if (MIGRATIONS[v]) {
      try {
        MIGRATIONS[v](d);
      } catch (e) {
        console.error(`[db] migration v${v} 失败：`, e.message);
        throw e;
      }
    }
  }
  d.prepare("INSERT INTO meta(key,value) VALUES('schema_version',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(String(SCHEMA_VERSION));
  migrated = true;
  lastMig = { ok: true, from, to: SCHEMA_VERSION };
  return lastMig;
}

/** 事务：默认 IMMEDIATE —— 先拿写锁，宁可排队也不读到旧库存 */
function tx(fn, mode = 'IMMEDIATE') {
  const d = open();
  if (d.inTransaction) return fn(d);
  return d.transaction(fn)[mode === 'DEFERRED' ? 'deferred' : mode === 'EXCLUSIVE' ? 'exclusive' : 'immediate']();
}

function audit(action, target = '', detail = '', actor = 'local') {
  try {
    open()
      .prepare('INSERT INTO audit(ts,actor,action,target,detail) VALUES(?,?,?,?,?)')
      .run(Date.now(), actor, action, String(target), typeof detail === 'string' ? detail : JSON.stringify(detail));
  } catch (_) {
    /* 审计失败不能影响主流程 */
  }
}

function backup(tag = 'manual') {
  const d = open();
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const file = path.join(BACKUP_DIR, `desk-${tag}-${ts}.db`);
  d.backup(file);
  pruneBackups();
  return file;
}

function pruneBackups(keep = 20) {
  try {
    const files = fs
      .readdirSync(BACKUP_DIR)
      .filter(f => f.startsWith('desk-') && f.endsWith('.db'))
      .map(f => ({ f, t: fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    for (const { f } of files.slice(keep)) fs.unlinkSync(path.join(BACKUP_DIR, f));
  } catch (_) {}
}

function close() {
  if (db) {
    db.close();
    db = null;
    migrated = false;
  }
}

function stats() {
  const d = open();
  const one = sql => {
    try {
      return d.prepare(sql).get();
    } catch (_) {
      return null;
    }
  };
  return {
    file: DB_FILE,
    size: fs.existsSync(DB_FILE) ? fs.statSync(DB_FILE).size : 0,
    schemaVersion: getSchemaVersion(),
    events: one('SELECT COUNT(*) n FROM event')?.n ?? 0,
    sessions: one('SELECT COUNT(*) n FROM session')?.n ?? 0,
    tiers: one('SELECT COUNT(*) n FROM tier')?.n ?? 0,
    listings: one('SELECT COUNT(*) n FROM listing')?.n ?? 0,
    activeListings: one("SELECT COUNT(*) n FROM listing WHERE status='active'")?.n ?? 0,
    stock: one('SELECT COALESCE(SUM(MAX(stock_total-stock_sold,0)),0) n FROM tier')?.n ?? 0,
    todoPending: one("SELECT COUNT(*) n FROM todo WHERE status='pending'")?.n ?? 0,
  };
}

module.exports = {
  ROOT,
  DATA_DIR,
  DB_FILE,
  BACKUP_DIR,
  SCHEMA_VERSION,
  open,
  migrate,
  tx,
  audit,
  backup,
  close,
  stats,
  get db() {
    return open();
  },
};
