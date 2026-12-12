-- 闲鱼客服台 · 票务主数据 v2
--
-- 业务真相（用户确认）：
--   1) 链接是低价引流，客户问什么价就报什么价 —— 不做议价阶梯，不做底线保护
--   2) 出票在大麦票夹、发货在手机人工完成 —— 系统不碰凭证、不碰交付
--   3) 同场演出一个号只挂 1 条链接 —— 矩阵收敛，减少重复铺货
--   4) AI 的活：查票档 → 查底价 → 报给客户 → 拉两句家常
--
-- 所以模型只保留：演出 → 场次 → 票档（含底价+库存）→ 挂单 → 大盘 → 待办

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);

-- ── 演出 ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS event (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  artist     TEXT DEFAULT '',
  tour       TEXT DEFAULT '',
  aliases    TEXT DEFAULT '[]',        -- JSON：["周董","杰伦","Jay"]
  note       TEXT DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- ── 场次（业务单位） ──────────────────────────────────
CREATE TABLE IF NOT EXISTS session (
  id         TEXT PRIMARY KEY,
  event_id   TEXT NOT NULL REFERENCES event(id) ON DELETE CASCADE,
  city       TEXT DEFAULT '',
  venue      TEXT DEFAULT '',
  date       TEXT DEFAULT '',          -- 2026-12-20
  time       TEXT DEFAULT '19:30',
  status     TEXT DEFAULT 'on_sale',   -- draft | on_sale | sold_out | finished | cancelled
  aliases    TEXT DEFAULT '[]',
  note       TEXT DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_session_event ON session(event_id);
CREATE INDEX IF NOT EXISTS idx_session_date  ON session(date);

-- ── 票档（报价的最小单位） ────────────────────────────
CREATE TABLE IF NOT EXISTS tier (
  id          TEXT PRIMARY KEY,
  session_id  TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  name        TEXT DEFAULT '',         -- 内场1280 / 看台A区780
  face        REAL NOT NULL DEFAULT 0, -- 面值
  price_low   REAL NOT NULL DEFAULT 0, -- 底价：直接报给客户的价格（引流链接的真实价）
  price_note  TEXT DEFAULT '',         -- 补充：连座+50 / 单张不单出
  area        TEXT DEFAULT '',         -- 内场 / 看台 / 前区
  seat_type   TEXT DEFAULT '',         -- 连座 / 单座 / 站票
  aliases     TEXT DEFAULT '[]',
  stock_total INTEGER DEFAULT 0,       -- 可售总数（手填或批次汇总）
  stock_sold  INTEGER DEFAULT 0,       -- 已售
  quote_gate  TEXT DEFAULT 'auto',     -- auto | manual（锁人工，AI 只提示不报价）
  enabled     INTEGER DEFAULT 1,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tier_session ON tier(session_id);

-- ── 批次（成本核算用，可选） ──────────────────────────
-- 出票在大麦，但成本仍值得记：算毛利、算某场赚没赚
CREATE TABLE IF NOT EXISTS batch (
  id         TEXT PRIMARY KEY,
  tier_id    TEXT NOT NULL REFERENCES tier(id) ON DELETE CASCADE,
  source     TEXT DEFAULT '',          -- 主办方 / 上游 / 零收
  cost       REAL NOT NULL DEFAULT 0,  -- 单张成本
  qty        INTEGER NOT NULL DEFAULT 0,
  holder     TEXT DEFAULT '',
  note       TEXT DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_batch_tier ON batch(tier_id);

-- ── 挂单（一条闲鱼链接 = 一个号的一个商品） ───────────
-- 关键：链接挂在场次上，不是挂在票档上。
-- 一条引流链接进来，客户问哪个档就报哪个档的底价（真实数据：1 个 itemId 覆盖 6 个票档）。
CREATE TABLE IF NOT EXISTS listing (
  id          TEXT PRIMARY KEY,
  session_id  TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  account_id  TEXT NOT NULL,
  platform    TEXT DEFAULT 'xianyu',
  item_id     TEXT DEFAULT '',
  title       TEXT DEFAULT '',
  list_price  REAL DEFAULT 0,          -- 链接上的引流标价（低）
  status      TEXT DEFAULT 'active',   -- active | paused | closed | flagged
  note        TEXT DEFAULT '',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_listing_session ON listing(session_id, status);
CREATE INDEX IF NOT EXISTS idx_listing_acc     ON listing(account_id);
CREATE UNIQUE INDEX IF NOT EXISTS uniq_listing_item
  ON listing(item_id) WHERE item_id <> '';

-- ── 待办（手机端唯一需要人动手的事） ──────────────────
-- 改价只能在闲鱼 App 里人工完成 → 这里只记录"该改什么、改到多少"
CREATE TABLE IF NOT EXISTS todo (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL DEFAULT 'reprice',
             -- reprice 改价 | confirm 低置信草稿 | relogin 重新登录 | stock 补库存 | market 采集失败
  title      TEXT NOT NULL,
  body       TEXT DEFAULT '',
  listing_id TEXT DEFAULT '',
  conv_key   TEXT DEFAULT '',
  payload    TEXT DEFAULT '{}',        -- JSON：from/to、原文、账号等
  priority   INTEGER DEFAULT 50,       -- 越大越急
  status     TEXT DEFAULT 'pending',   -- pending | done | dismissed
  created_at INTEGER NOT NULL,
  done_at    INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_todo ON todo(status, priority DESC, created_at DESC);

-- ── 议价/问价记忆（按买家全局，跨号共享） ─────────────
-- 不做议价，但仍要记住"这个客户问过哪场、报过多少"，避免重复问、重复报
CREATE TABLE IF NOT EXISTS inquiry_memory (
  buyer_id    TEXT NOT NULL,
  session_id  TEXT NOT NULL,
  last_tier   TEXT DEFAULT '',
  last_price  REAL DEFAULT 0,
  times       INTEGER DEFAULT 1,
  stage       TEXT DEFAULT 'quoted',   -- quoted | chatted | closed | lost
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (buyer_id, session_id)
);

-- ── 大盘采样（append-only，算曲线不算快照） ───────────
CREATE TABLE IF NOT EXISTS market_sample (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  keyword    TEXT NOT NULL,
  session_id TEXT DEFAULT '',
  ts         INTEGER NOT NULL,
  raw_count  INTEGER DEFAULT 0,        -- 抓到的条数
  self_cnt   INTEGER DEFAULT 0,        -- 其中自己的链接（已剔除）
  p10        REAL DEFAULT 0,
  p50        REAL DEFAULT 0,
  p90        REAL DEFAULT 0,
  want_sum   INTEGER DEFAULT 0,
  items      TEXT DEFAULT '[]'         -- JSON：[{id,title,price,want}]
);
CREATE INDEX IF NOT EXISTS idx_market_kw ON market_sample(keyword, ts);
CREATE INDEX IF NOT EXISTS idx_market_ts ON market_sample(ts);

-- ── 大盘关键词（要采哪些词，人工维护） ────────────────
-- 采样表里只有"已经采过的词"，没有采样就没法反推出想采什么，
-- 所以关键词单独存一张表；删关键词时连同它的采样一起清掉。
CREATE TABLE IF NOT EXISTS market_keyword (
  keyword    TEXT PRIMARY KEY,
  session_id TEXT DEFAULT '',
  created_at INTEGER NOT NULL
);

-- ── 素材变体（同一场多号发布，避免同款被判重复） ──────
CREATE TABLE IF NOT EXISTS material (
  id         TEXT PRIMARY KEY,
  session_id TEXT DEFAULT '',
  kind       TEXT DEFAULT 'title',     -- title | copy | image
  title      TEXT DEFAULT '',
  body       TEXT DEFAULT '',
  asset      TEXT DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_material_session ON material(session_id);

-- ── 成交记录（下单在闲鱼，这里只记"卖掉了什么"） ─────
-- 闲鱼订单不开放接口，所以成交靠人工记一笔/手机端点一下；
-- 记了之后今日盘面才有订单数、成交额和毛利。
CREATE TABLE IF NOT EXISTS sale (
  id         TEXT PRIMARY KEY,
  account_id TEXT DEFAULT '',
  event_id   TEXT DEFAULT '',
  session_id TEXT DEFAULT '',
  tier_id    TEXT DEFAULT '',
  title      TEXT DEFAULT '',          -- 冗余：演出名 + 票档，方便直接展示
  qty        INTEGER DEFAULT 1,
  amount     REAL DEFAULT 0,           -- 成交总额（买家付的）
  cost       REAL DEFAULT 0,           -- 拿票价（用于算毛利）
  buyer      TEXT DEFAULT '',
  platform   TEXT DEFAULT 'xianyu',
  note       TEXT DEFAULT '',
  sold_at    INTEGER NOT NULL,         -- 成交时间（手动可改，按天统计）
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sale_sold ON sale(sold_at);
CREATE INDEX IF NOT EXISTS idx_sale_session ON sale(session_id);
CREATE INDEX IF NOT EXISTS idx_sale_acc ON sale(account_id);

-- ── 设置（AI 人设、话术钩子、采集参数） ───────────────
CREATE TABLE IF NOT EXISTS setting (
  key        TEXT PRIMARY KEY,
  value      TEXT DEFAULT '',
  updated_at INTEGER NOT NULL
);

-- ── 审计 ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS audit (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  ts     INTEGER NOT NULL,
  actor  TEXT DEFAULT '',
  action TEXT NOT NULL,
  target TEXT DEFAULT '',
  detail TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit(ts);
