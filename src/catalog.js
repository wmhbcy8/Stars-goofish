'use strict';

/**
 * 仓储层：票源 / 挂单 / 待办 / 大盘 / 设置
 *
 * 界面只通过这里读写数据，不直接碰 SQL。
 * 所有"报价要用到的字段"在这里一次查全（tier 带 session 带 event），
 * 避免 AI 链路上出现 N+1 查询。
 */

const crypto = require('crypto');
const db = require('./db');
const matcher = require('./matcher');
const setting = require('./setting');

const now = () => Date.now();
const uid = p => `${p}_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
const num = (v, d = 0) => (v === '' || v === null || v === undefined || Number.isNaN(Number(v)) ? d : Number(v));
const jsonArr = v => {
  if (Array.isArray(v)) return JSON.stringify(v.filter(Boolean));
  if (!v) return '[]';
  try {
    const p = JSON.parse(v);
    return JSON.stringify(Array.isArray(p) ? p : []);
  } catch (_) {
    return JSON.stringify(
      String(v).split(/[,，/\s]+/).map(s => s.trim()).filter(Boolean)
    );
  }
};
const parseArr = v => {
  try {
    const p = JSON.parse(v || '[]');
    return Array.isArray(p) ? p : [];
  } catch (_) {
    return [];
  }
};

/* ══════════════════ 演出 / 场次 / 票档 ══════════════════ */

function saveEvent(input = {}) {
  const d = db.db;
  const id = input.id || uid('ev');
  const ts = now();
  const row = {
    id,
    name: String(input.name || '').trim(),
    artist: String(input.artist || '').trim(),
    tour: String(input.tour || '').trim(),
    aliases: jsonArr(input.aliases),
    note: String(input.note || ''),
  };
  if (!row.name) throw new Error('演出名称必填');
  const exists = d.prepare('SELECT id FROM event WHERE id=?').get(id);
  if (exists) {
    d.prepare('UPDATE event SET name=?,artist=?,tour=?,aliases=?,note=?,updated_at=? WHERE id=?')
      .run(row.name, row.artist, row.tour, row.aliases, row.note, ts, id);
  } else {
    d.prepare('INSERT INTO event(id,name,artist,tour,aliases,note,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(id, row.name, row.artist, row.tour, row.aliases, row.note, ts, ts);
  }
  return getEvent(id);
}

function getEvent(id) {
  const r = db.db.prepare('SELECT * FROM event WHERE id=?').get(id);
  if (!r) return null;
  return { ...r, aliases: parseArr(r.aliases) };
}

function listEvents({ withStats = false } = {}) {
  const rows = db.db.prepare('SELECT * FROM event ORDER BY updated_at DESC').all();
  if (!withStats) return rows.map(r => ({ ...r, aliases: parseArr(r.aliases) }));
  const st = db.db.prepare(`
    SELECT s.event_id,
           COUNT(DISTINCT s.id) AS sessions,
           COUNT(DISTINCT t.id) AS tiers,
           COALESCE(SUM(MAX(t.stock_total - t.stock_sold, 0)), 0) AS stock,
           MIN(s.date) AS first_date,
           MAX(s.date) AS last_date
    FROM session s LEFT JOIN tier t ON t.session_id = s.id
    GROUP BY s.event_id`).all();
  const m = new Map(st.map(x => [x.event_id, x]));
  return rows.map(r => ({ ...r, aliases: parseArr(r.aliases), stat: m.get(r.id) || {} }));
}

/**
 * 删演出。场次 → 票档 → 挂单是级联删的（schema 里 ON DELETE CASCADE），
 * 所以先把要连坐的数量数出来，界面上好说清楚"连几场几档几条挂单一起没了"。
 */
function deleteEvent(id) {
  const ev = db.db.prepare('SELECT id, name FROM event WHERE id=?').get(id);
  if (!ev) return { ok: false, reason: '演出不存在' };
  const stat = db.db.prepare(`
    SELECT (SELECT COUNT(*) FROM session WHERE event_id=?) sessions,
           (SELECT COUNT(*) FROM tier WHERE session_id IN (SELECT id FROM session WHERE event_id=?)) tiers,
           (SELECT COUNT(*) FROM listing WHERE session_id IN (SELECT id FROM session WHERE event_id=?)) listings`).get(id, id, id);
  db.db.prepare('DELETE FROM event WHERE id=?').run(id);
  db.audit('event.delete', id);
  return { ok: true, name: ev.name, ...stat };
}

function saveSession(input = {}) {
  const d = db.db;
  const id = input.id || uid('ss');
  const ts = now();
  const row = {
    id,
    event_id: String(input.event_id || ''),
    city: String(input.city || '').trim(),
    venue: String(input.venue || '').trim(),
    date: String(input.date || '').trim(),
    time: String(input.time || '').trim() || '19:30',
    status: String(input.status || 'on_sale'),
    aliases: jsonArr(input.aliases),
    note: String(input.note || ''),
  };
  if (!row.event_id) throw new Error('场次必须归属演出');
  if (!row.date) throw new Error('场次日期必填');
  const exists = d.prepare('SELECT id FROM session WHERE id=?').get(id);
  if (exists) {
    d.prepare(`UPDATE session SET event_id=?,city=?,venue=?,date=?,time=?,status=?,aliases=?,note=?,updated_at=? WHERE id=?`)
      .run(row.event_id, row.city, row.venue, row.date, row.time, row.status, row.aliases, row.note, ts, id);
  } else {
    d.prepare(`INSERT INTO session(id,event_id,city,venue,date,time,status,aliases,note,created_at,updated_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, row.event_id, row.city, row.venue, row.date, row.time, row.status, row.aliases, row.note, ts, ts);
  }
  return getSession(id);
}

function getSession(id) {
  const r = db.db.prepare(`
    SELECT s.*, e.name AS event_name, e.artist, e.tour, e.aliases AS event_aliases
    FROM session s JOIN event e ON e.id = s.event_id WHERE s.id=?`).get(id);
  if (!r) return null;
  return {
    ...r,
    aliases: parseArr(r.aliases),
    event: { id: r.event_id, name: r.event_name, artist: r.artist, tour: r.tour, aliases: parseArr(r.event_aliases) },
  };
}

function listSessions({ eventId, keyword, withTiers = false, limit = 500 } = {}) {
  let sql = `
    SELECT s.*, e.name AS event_name, e.artist, e.aliases AS event_aliases,
           (SELECT COUNT(*) FROM tier t WHERE t.session_id=s.id AND t.enabled=1) AS tier_count,
           (SELECT COALESCE(SUM(MAX(t.stock_total-t.stock_sold,0)),0) FROM tier t WHERE t.session_id=s.id) AS stock
    FROM session s JOIN event e ON e.id=s.event_id`;
  const where = [];
  const args = [];
  if (eventId) { where.push('s.event_id=?'); args.push(eventId); }
  if (keyword) {
    where.push('(s.city LIKE ? OR s.venue LIKE ? OR e.name LIKE ? OR e.artist LIKE ?)');
    const k = `%${keyword}%`;
    args.push(k, k, k, k);
  }
  if (where.length) sql += ' WHERE ' + where.join(' AND ');
  sql += ' ORDER BY s.date ASC LIMIT ?';
  args.push(limit);
  const rows = db.db.prepare(sql).all(...args).map(r => ({
    ...r,
    aliases: parseArr(r.aliases),
    event: { id: r.event_id, name: r.event_name, artist: r.artist, aliases: parseArr(r.event_aliases) },
  }));
  if (!withTiers) return rows;
  const tiers = db.db.prepare('SELECT * FROM tier ORDER BY face ASC').all().map(tierRow);
  const bySession = new Map();
  for (const t of tiers) {
    if (!bySession.has(t.session_id)) bySession.set(t.session_id, []);
    bySession.get(t.session_id).push(t);
  }
  return rows.map(r => ({ ...r, tiers: bySession.get(r.id) || [] }));
}

function deleteSession(id) {
  const ss = db.db.prepare('SELECT id, date, city FROM session WHERE id=?').get(id);
  if (!ss) return { ok: false, reason: '场次不存在' };
  const stat = db.db.prepare(`
    SELECT (SELECT COUNT(*) FROM tier WHERE session_id=?) tiers,
           (SELECT COUNT(*) FROM listing WHERE session_id=?) listings`).get(id, id);
  db.db.prepare('DELETE FROM session WHERE id=?').run(id);
  db.audit('session.delete', id);
  return { ok: true, date: ss.date, city: ss.city, ...stat };
}

function tierRow(r) {
  return {
    ...r,
    aliases: parseArr(r.aliases),
    stock_left: Math.max(0, num(r.stock_total) - num(r.stock_sold)),
    in_stock: num(r.stock_total) - num(r.stock_sold) > 0,
  };
}

function saveTier(input = {}) {
  const d = db.db;
  const id = input.id || uid('tr');
  const ts = now();
  const row = {
    id,
    session_id: String(input.session_id || ''),
    name: String(input.name || '').trim(),
    face: num(input.face),
    price_low: num(input.price_low),
    price_note: String(input.price_note || ''),
    area: String(input.area || ''),
    seat_type: String(input.seat_type || ''),
    aliases: jsonArr(input.aliases),
    stock_total: num(input.stock_total),
    stock_sold: num(input.stock_sold),
    quote_gate: input.quote_gate === 'manual' ? 'manual' : 'auto',
    enabled: input.enabled === 0 || input.enabled === false ? 0 : 1,
  };
  if (!row.session_id) throw new Error('票档必须归属场次');
  if (!row.name) throw new Error('票档名称必填');
  if (row.price_low <= 0) throw new Error('底价必须大于 0（客户问价直接报这个数）');
  const exists = d.prepare('SELECT id FROM tier WHERE id=?').get(id);
  if (exists) {
    d.prepare(`UPDATE tier SET session_id=?,name=?,face=?,price_low=?,price_note=?,area=?,seat_type=?,
               aliases=?,stock_total=?,stock_sold=?,quote_gate=?,enabled=?,updated_at=? WHERE id=?`)
      .run(row.session_id, row.name, row.face, row.price_low, row.price_note, row.area, row.seat_type,
        row.aliases, row.stock_total, row.stock_sold, row.quote_gate, row.enabled, ts, id);
  } else {
    d.prepare(`INSERT INTO tier(id,session_id,name,face,price_low,price_note,area,seat_type,aliases,
               stock_total,stock_sold,quote_gate,enabled,created_at,updated_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, row.session_id, row.name, row.face, row.price_low, row.price_note, row.area, row.seat_type,
        row.aliases, row.stock_total, row.stock_sold, row.quote_gate, row.enabled, ts, ts);
  }
  db.audit('tier.save', id, { name: row.name, price_low: row.price_low, stock_total: row.stock_total });
  return tierRow(db.db.prepare('SELECT * FROM tier WHERE id=?').get(id));
}

function listTiers(sessionId) {
  return db.db.prepare('SELECT * FROM tier WHERE session_id=? ORDER BY face ASC').all(sessionId).map(tierRow);
}

function getTier(id) {
  const r = db.db.prepare('SELECT * FROM tier WHERE id=?').get(id);
  return r ? tierRow(r) : null;
}

function deleteTier(id) {
  db.db.prepare('DELETE FROM tier WHERE id=?').run(id);
  db.audit('tier.delete', id);
  return { ok: true };
}

/* ══════════════════ 挂单 ══════════════════ */

function saveListing(input = {}) {
  const d = db.db;
  const id = input.id || uid('ls');
  const ts = now();
  const row = {
    id,
    session_id: String(input.session_id || ''),
    account_id: String(input.account_id || ''),
    platform: String(input.platform || 'xianyu'),
    item_id: String(input.item_id || '').trim(),
    title: String(input.title || ''),
    list_price: num(input.list_price),
    status: String(input.status || 'active'),
    note: String(input.note || ''),
  };
  // 链接挂在场次上：一条引流链接覆盖整场所有票档，问到哪档报哪档的底价
  if (!row.session_id) throw new Error('挂单必须指向演出场次');
  if (!row.account_id) throw new Error('挂单必须指定账号');
  const exists = d.prepare('SELECT id FROM listing WHERE id=?').get(id);
  if (exists) {
    d.prepare(`UPDATE listing SET session_id=?,account_id=?,platform=?,item_id=?,title=?,list_price=?,status=?,note=?,updated_at=? WHERE id=?`)
      .run(row.session_id, row.account_id, row.platform, row.item_id, row.title, row.list_price, row.status, row.note, ts, id);
  } else {
    d.prepare(`INSERT INTO listing(id,session_id,account_id,platform,item_id,title,list_price,status,note,created_at,updated_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, row.session_id, row.account_id, row.platform, row.item_id, row.title, row.list_price, row.status, row.note, ts, ts);
  }
  invalidate();
  return db.db.prepare('SELECT * FROM listing WHERE id=?').get(id);
}

function listListings({ sessionId, accountId, status } = {}) {
  const where = [];
  const args = [];
  if (sessionId) { where.push('l.session_id=?'); args.push(sessionId); }
  if (accountId) { where.push('l.account_id=?'); args.push(accountId); }
  if (status) { where.push('l.status=?'); args.push(status); }
  const sql = `
    SELECT l.*, s.date, s.time, s.city, s.venue, s.status AS session_status, s.event_id,
           e.name AS event_name,
           (SELECT COUNT(*) FROM tier t WHERE t.session_id=s.id AND t.enabled=1) AS tier_count,
           (SELECT MIN(t.price_low) FROM tier t WHERE t.session_id=s.id AND t.enabled=1 AND t.price_low>0) AS price_min,
           (SELECT MAX(t.price_low) FROM tier t WHERE t.session_id=s.id AND t.enabled=1 AND t.price_low>0) AS price_max,
           (SELECT COALESCE(SUM(MAX(t.stock_total-t.stock_sold,0)),0) FROM tier t WHERE t.session_id=s.id) AS stock
    FROM listing l
    JOIN session s ON s.id=l.session_id
    JOIN event e ON e.id=s.event_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY s.date ASC, e.name ASC, l.account_id ASC`;
  return db.db.prepare(sql).all(...args);
}

function deleteListing(id) {
  db.db.prepare('DELETE FROM listing WHERE id=?').run(id);
  db.audit('listing.delete', id);
  return { ok: true };
}

/** 同场同号是否已有挂单（用户口径：一个号一场只挂 1 条引流链接） */
function listingConflicts(sessionId, accountId, excludeId = '') {
  const r = db.db.prepare(`
    SELECT l.id, l.item_id FROM listing l
    WHERE l.session_id=? AND l.account_id=? AND l.status='active' AND l.id<>?`)
    .all(sessionId, accountId, excludeId);
  return r;
}

/* ══════════════════ 待办 ══════════════════ */

function addTodo({ kind = 'reprice', title, body = '', listingId = '', convKey = '', payload = {}, priority = 50 }) {
  const id = uid('td');
  db.db.prepare(`INSERT INTO todo(id,kind,title,body,listing_id,conv_key,payload,priority,status,created_at)
                 VALUES(?,?,?,?,?,?,?,?, 'pending', ?)`)
    .run(id, kind, String(title), String(body), listingId, convKey, JSON.stringify(payload), priority, now());
  return id;
}

function listTodo({ status = 'pending', limit = 100 } = {}) {
  return db.db.prepare(`SELECT * FROM todo WHERE status=? ORDER BY priority DESC, created_at DESC LIMIT ?`)
    .all(status, limit)
    .map(r => ({ ...r, payload: (() => { try { return JSON.parse(r.payload); } catch (_) { return {}; } })() }));
}

function closeTodo(id, status = 'done') {
  db.db.prepare('UPDATE todo SET status=?, done_at=? WHERE id=?').run(status, now(), id);
  return { ok: true };
}

/* ══════════════════ 大盘 ══════════════════ */

function saveMarketSample({ keyword, sessionId = '', items = [], selfItemIds = [] }) {
  const d = db.db;
  const mine = new Set(selfItemIds);
  const clean = items.filter(x => x && x.price > 0 && !mine.has(String(x.id)));
  const prices = clean.map(x => num(x.price)).sort((a, b) => a - b);
  const pick = q => (prices.length ? prices[Math.min(prices.length - 1, Math.floor(prices.length * q))] : 0);
  const row = {
    keyword: String(keyword),
    session_id: sessionId,
    ts: now(),
    raw_count: items.length,
    self_cnt: items.length - clean.length,
    p10: pick(0.1),
    p50: pick(0.5),
    p90: pick(0.9),
    want_sum: clean.reduce((s, x) => s + num(x.want), 0),
    items: JSON.stringify(clean.slice(0, 400)),
  };
  d.prepare(`INSERT INTO market_sample(keyword,session_id,ts,raw_count,self_cnt,p10,p50,p90,want_sum,items)
             VALUES(?,?,?,?,?,?,?,?,?,?)`)
    .run(row.keyword, row.session_id, row.ts, row.raw_count, row.self_cnt, row.p10, row.p50, row.p90, row.want_sum, row.items);
  return row;
}

/** 大盘曲线：返回按天聚合的趋势 + 最近一次明细 */
function marketTrend(keyword, { days = 14 } = {}) {
  const since = now() - days * 86400000;
  const rows = db.db.prepare(`SELECT * FROM market_sample WHERE keyword=? AND ts>=? ORDER BY ts ASC`).all(keyword, since);
  const byDay = new Map();
  for (const r of rows) {
    const d = new Date(r.ts).toISOString().slice(0, 10);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(r);
  }
  const trend = [...byDay.entries()].map(([date, list]) => ({
    date,
    count: Math.round(list.reduce((s, x) => s + x.raw_count, 0) / list.length),
    p50: Math.round(list.reduce((s, x) => s + x.p50, 0) / list.length),
    p10: Math.round(list.reduce((s, x) => s + x.p10, 0) / list.length),
    p90: Math.round(list.reduce((s, x) => s + x.p90, 0) / list.length),
    samples: list.length,
  }));
  const last = rows[rows.length - 1];
  return {
    keyword,
    trend,
    last: last ? { ...last, items: (() => { try { return JSON.parse(last.items); } catch (_) { return []; } })() } : null,
    sampleCount: rows.length,
  };
}

/**
 * 大盘关键词 = 人工维护的关键词表 + 已经采过的词
 * 只靠采样反推的话，"刚加还没采过的词"会立刻消失，所以两者取并集。
 * source: manual（人工加的）| sample（只在采样里出现过）
 */
function marketKeywords() {
  const sampled = db.db.prepare(`
    SELECT keyword, COUNT(*) samples, MAX(ts) last_ts, MAX(raw_count) max_count
    FROM market_sample GROUP BY keyword`).all();
  const manual = db.db.prepare('SELECT keyword, created_at FROM market_keyword').all();
  const map = new Map();
  for (const s of sampled) map.set(s.keyword, { ...s, source: 'sample', created_at: 0 });
  for (const m of manual) {
    const cur = map.get(m.keyword);
    map.set(m.keyword, cur
      ? { ...cur, source: 'manual', created_at: m.created_at }
      : { keyword: m.keyword, samples: 0, last_ts: 0, max_count: 0, source: 'manual', created_at: m.created_at });
  }
  return [...map.values()]
    // 采过的按最近采样时间排；刚加还没采的按添加时间排，别让它沉到列表最底下
    .sort((a, b) => (b.last_ts || b.created_at || 0) - (a.last_ts || a.created_at || 0) || String(a.keyword).localeCompare(String(b.keyword)))
    .slice(0, 200);
}

/** 加一个关键词（已存在就当成重复加，不报错） */
function addMarketKeyword(keyword, { sessionId = '' } = {}) {
  const kw = String(keyword || '').trim();
  if (!kw) return { ok: false, reason: '关键词不能为空' };
  if (kw.length > 40) return { ok: false, reason: '关键词太长了' };
  db.db.prepare('INSERT INTO market_keyword(keyword,session_id,created_at) VALUES(?,?,?) ON CONFLICT(keyword) DO NOTHING')
    .run(kw, sessionId, now());
  db.audit('market.keyword.add', kw);
  return { ok: true, keyword: kw, keywords: marketKeywords() };
}

/**
 * 删关键词。purge=true 时连它的采样一起删（默认），
 * 这样那个词不会再出现在列表里；否则删完列表里还剩一条"SAMPLE"来源的。
 */
function removeMarketKeyword(keyword, { purge = true } = {}) {
  const kw = String(keyword || '').trim();
  if (!kw) return { ok: false, reason: '关键词为空' };
  db.db.prepare('DELETE FROM market_keyword WHERE keyword=?').run(kw);
  let samples = 0;
  if (purge) {
    samples = db.db.prepare('DELETE FROM market_sample WHERE keyword=?').run(kw).changes;
  }
  db.audit('market.keyword.delete', kw);
  return { ok: true, keyword: kw, samples, keywords: marketKeywords() };
}

/* ══════════════════ 问价记忆 ══════════════════ */

function rememberInquiry(buyerId, sessionId, tierId, price, stage = 'quoted') {
  if (!buyerId || !sessionId) return;
  db.db.prepare(`
    INSERT INTO inquiry_memory(buyer_id,session_id,last_tier,last_price,times,stage,updated_at)
    VALUES(?,?,?,?,1,?,?)
    ON CONFLICT(buyer_id,session_id) DO UPDATE SET
      last_tier=excluded.last_tier, last_price=excluded.last_price,
      times=inquiry_memory.times+1, stage=excluded.stage, updated_at=excluded.updated_at`)
    .run(buyerId, sessionId, tierId || '', num(price), stage, now());
}

function getInquiry(buyerId, sessionId) {
  return db.db.prepare('SELECT * FROM inquiry_memory WHERE buyer_id=? AND session_id=?').get(buyerId, sessionId) || null;
}

/* ══════════════════ 设置 ══════════════════ */

function getSetting(key, def = null) {
  return setting.get(key, def);
}
function setSetting(key, value) {
  return setting.set(key, value);
}
function allSettings() {
  return setting.all();
}

/* ══════════════════ 识别 / 报价入口 ══════════════════ */

/** 全量场次（带 tiers），供识别与候选集使用，进程内 30s 缓存 */
let _cache = { at: 0, sessions: [], tiersBySession: new Map() };
function catalogCache(ttl = 30000) {
  if (now() - _cache.at < ttl && _cache.sessions.length) return _cache;
  const sessions = listSessions({ withTiers: true });
  const tiersBySession = new Map(sessions.map(s => [s.id, s.tiers]));
  _cache = { at: now(), sessions, tiersBySession };
  return _cache;
}
function invalidate() {
  _cache = { at: 0, sessions: [], tiersBySession: new Map() };
}

/**
 * 客户问价 → 找出场次 + 票档 + 底价
 * @param {string} text 客户原话
 * @param {object} ctx  { itemId, buyerId, sessionHint }
 */
function resolveQuote(text, ctx = {}) {
  const { sessions, tiersBySession } = catalogCache();
  if (!sessions.length) return { ok: false, reason: 'no_catalog' };

  // ① 链接锚点：从哪个链接进来，基本已定 session
  let anchor = null;
  if (ctx.itemId) {
    const l = db.db.prepare(`
      SELECT session_id FROM listing
      WHERE item_id=? AND status='active' LIMIT 1`).get(String(ctx.itemId));
    if (l) anchor = l.session_id;
  }
  const hint = ctx.sessionHint || anchor || '';

  // ② 别名/日期匹配（限定在同演出相邻场次内，防串场）
  let scope = sessions;
  if (hint) {
    const base = sessions.find(s => s.id === hint);
    if (base) {
      scope = sessions.filter(
        s => s.id === hint || s.event_id === base.event_id || (base.city && s.city === base.city)
      );
    }
  }
  const hit = matcher.matchSession(text, scope, { anchorSessionId: hint });
  const sessionId = hit.sessionId || hint;
  const session = sessions.find(s => s.id === sessionId) || null;
  if (!session) return { ok: false, reason: 'no_session', candidates: scope.slice(0, 8) };

  const tiers = (tiersBySession.get(session.id) || []).filter(t => t.enabled && t.price_low > 0);
  if (!tiers.length) return { ok: false, reason: 'no_tier', session };

  const tHit = matcher.matchTier(text, tiers);
  const tier = tiers.find(t => t.id === tHit.tierId) || (tiers.length === 1 ? tiers[0] : null);

  return {
    ok: true,
    session,
    tier,
    tiers,
    confidence: { session: hit.confidence, tier: tier ? Math.max(tHit.confidence, tier === tiers[0] && tiers.length === 1 ? 0.8 : 0) : 0 },
    reason: hit.reason,
  };
}

/** 候选集文本（给模型，8–15 条） */
function candidateBlock(limit = 12) {
  const { sessions, tiersBySession } = catalogCache();
  const onSale = sessions.filter(s => s.status === 'on_sale');
  return matcher.buildCandidateBlock(onSale, tiersBySession, limit);
}

/* ══════════════════ 成交记录 ══════════════════
   下单在闲鱼，系统不接订单接口，所以成交是人工记一笔。
   记了之后今日盘面才有单数、成交额和毛利；不记就显示 0，不编数。 */

function saveSale(input = {}) {
  const d = db.db;
  const id = input.id || uid('sl');
  const ts = now();
  const soldAt = input.sold_at ? Number(input.sold_at) : ts;
  const row = {
    id,
    account_id: String(input.account_id || ''),
    event_id: String(input.event_id || ''),
    session_id: String(input.session_id || ''),
    tier_id: String(input.tier_id || ''),
    title: String(input.title || '').trim(),
    qty: Math.max(1, num(input.qty, 1)),
    amount: num(input.amount, 0),
    cost: num(input.cost, 0),
    buyer: String(input.buyer || '').trim(),
    platform: String(input.platform || 'xianyu'),
    note: String(input.note || ''),
    sold_at: soldAt,
    created_at: ts,
  };
  if (!row.title) {
    // 没传标题就按 session + tier 自动拼一个
    const t = row.tier_id ? d.prepare('SELECT name FROM tier WHERE id=?').get(row.tier_id) : null;
    const s = row.session_id
      ? d.prepare('SELECT s.date, e.name AS event_name FROM session s JOIN event e ON e.id=s.event_id WHERE s.id=?').get(row.session_id)
      : null;
    row.title = [s?.event_name, s?.date, t?.name].filter(Boolean).join(' · ') || '未命名成交';
  }
  const exists = d.prepare('SELECT id FROM sale WHERE id=?').get(id);
  if (exists) {
    d.prepare(`UPDATE sale SET account_id=?,event_id=?,session_id=?,tier_id=?,title=?,qty=?,amount=?,cost=?,
               buyer=?,platform=?,note=?,sold_at=? WHERE id=?`)
      .run(row.account_id, row.event_id, row.session_id, row.tier_id, row.title, row.qty, row.amount, row.cost,
           row.buyer, row.platform, row.note, row.sold_at, id);
  } else {
    d.prepare(`INSERT INTO sale(id,account_id,event_id,session_id,tier_id,title,qty,amount,cost,buyer,platform,note,sold_at,created_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, row.account_id, row.event_id, row.session_id, row.tier_id, row.title, row.qty, row.amount, row.cost,
           row.buyer, row.platform, row.note, row.sold_at, row.created_at);
  }
  invalidate();
  return d.prepare('SELECT * FROM sale WHERE id=?').get(id);
}

function listSales(opts = {}) {
  const d = db.db;
  const where = [];
  const args = [];
  if (opts.from) { where.push('sold_at >= ?'); args.push(Number(opts.from)); }
  if (opts.to) { where.push('sold_at <= ?'); args.push(Number(opts.to)); }
  if (opts.accountId) { where.push('account_id = ?'); args.push(String(opts.accountId)); }
  if (opts.sessionId) { where.push('session_id = ?'); args.push(String(opts.sessionId)); }
  const sql = `SELECT * FROM sale ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
               ORDER BY sold_at DESC LIMIT ?`;
  return d.prepare(sql).all(...args, Math.min(Number(opts.limit) || 100, 500));
}

function deleteSale(id) {
  db.db.prepare('DELETE FROM sale WHERE id=?').run(String(id));
  return { ok: true };
}

/** 今日 / 累计成交汇总 */
function saleSummary() {
  const d = db.db;
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const todayFrom = start.getTime();
  const q = `SELECT COUNT(*) orders, COALESCE(SUM(qty),0) qty,
                    COALESCE(SUM(amount),0) amount, COALESCE(SUM(cost),0) cost
             FROM sale WHERE sold_at >= ?`;
  const today = d.prepare(q).get(todayFrom) || { orders: 0, qty: 0, amount: 0, cost: 0 };
  const total = d.prepare(
    'SELECT COUNT(*) orders, COALESCE(SUM(qty),0) qty, COALESCE(SUM(amount),0) amount, COALESCE(SUM(cost),0) cost FROM sale'
  ).get() || { orders: 0, qty: 0, amount: 0, cost: 0 };
  return {
    today: { ...today, profit: (today.amount || 0) - (today.cost || 0) },
    total: { ...total, profit: (total.amount || 0) - (total.cost || 0) },
  };
}

/* ══════════════════ 概览 ══════════════════ */

function pulse() {
  const d = db.db;
  const today = new Date().toISOString().slice(0, 10);
  const upcoming = d.prepare(`
    SELECT s.id, s.date, s.city, s.venue, s.status, e.name AS event_name,
           (SELECT COALESCE(SUM(MAX(t.stock_total-t.stock_sold,0)),0) FROM tier t WHERE t.session_id=s.id) AS stock,
           (SELECT COUNT(*) FROM listing l WHERE l.session_id=s.id AND l.status='active') AS listings
    FROM session s JOIN event e ON e.id=s.event_id
    WHERE s.date >= ? AND s.status IN ('on_sale','sold_out')
    ORDER BY s.date ASC LIMIT 8`).all(today);
  const todo = d.prepare("SELECT COUNT(*) n FROM todo WHERE status='pending'").get().n;
  const lastMarket = d.prepare('SELECT keyword, p50, raw_count, ts FROM market_sample ORDER BY ts DESC LIMIT 1').get() || null;
  // 同行链接数：最近 24 小时内采到的样本条数（一条样本 = 一条同行链接）
  const dayAgo = now() - 24 * 3600 * 1000;
  const rival = d.prepare(
    'SELECT COALESCE(SUM(raw_count),0) links, COUNT(*) samples, MAX(ts) ts FROM market_sample WHERE ts >= ?'
  ).get(dayAgo) || { links: 0, samples: 0, ts: 0 };
  const events = d.prepare('SELECT COUNT(*) n FROM event').get().n;
  const sessions = d.prepare('SELECT COUNT(*) n FROM session').get().n;
  const activeListings = d.prepare("SELECT COUNT(*) n FROM listing WHERE status='active'").get().n;
  return {
    stats: db.stats(),
    upcoming,
    todoPending: todo,
    lastMarket,
    rival,
    catalogs: { events, sessions, activeListings },
    sales: saleSummary(),
    dbPath: db.DB_FILE,
  };
}

module.exports = {
  uid,
  // event
  saveEvent, getEvent, listEvents, deleteEvent,
  // session
  saveSession, getSession, listSessions, deleteSession,
  // tier
  saveTier, getTier, listTiers, deleteTier,
  // listing
  saveListing, listListings, deleteListing, listingConflicts,
  // todo
  addTodo, listTodo, closeTodo,
  // sale
  saveSale, listSales, deleteSale, saleSummary,
  // market
  saveMarketSample, marketTrend, marketKeywords, addMarketKeyword, removeMarketKeyword,
  // memory
  rememberInquiry, getInquiry,
  // setting
  getSetting, setSetting, allSettings,
  // quote
  resolveQuote, candidateBlock, catalogCache, invalidate,
  pulse,
};
