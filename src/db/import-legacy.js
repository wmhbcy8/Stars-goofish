'use strict';

/**
 * 旧数据迁移：pricing.json → event / session / tier / listing
 *
 * 旧模型的真实结构（不是文档里猜的那套）：
 *   { itemId, event, venue, city, session:"12月12日", date:"", zone:"看台299",
 *     face, cost, costRate, floor, targetMin, targetMax, stock, enabled, quoteGate }
 *
 * 三个关键认知：
 *   1. 同一个 itemId 下有多个 zone —— 一条低价引流链接覆盖整场，
 *      所以 listing 建在场次上，不建在票档上。
 *   2. 日期在 session 文本里（"12月12日"），date 字段是空的，需要解析 + 推断年份。
 *   3. targetMax 是旧系统给客户的"首报价"，在新系统里它就是 price_low（底价）。
 *      floor 只留作备注，不再作为硬底线拦截（引流链接本来就要报低价）。
 *
 * 用法：node src/db/import-legacy.js <configDir>
 *      node src/db/import-legacy.js build/mac-extra/seed-config
 */

const fs = require('fs');
const path = require('path');
const db = require('./index');
const catalog = require('../catalog');

function readJson(file, def) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return def;
  }
}

const pad = n => String(n).padStart(2, '0');

/** "12月12日" / "12/12" / "2027-01-03" → { y, m, d } */
function parseMonthDay(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  let m = s.match(/(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/);
  if (m) return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
  m = s.match(/(\d{1,2})\s*[月/.\-]\s*(\d{1,2})/);
  if (m) return { y: 0, m: Number(m[1]), d: Number(m[2]) };
  return null;
}

/**
 * 票务数据一般提前 1~3 个月录。如果解析出来的日期比"最后修改时间"早 60 天以上，
 * 说明它属于明年那场，年份 +1。
 */
function inferYear(md, refMs) {
  if (md.y) return md.y;
  const ref = new Date(Number(refMs) || Date.now());
  const y = ref.getFullYear();
  const at = new Date(y, md.m - 1, md.d).getTime();
  const target = at < ref.getTime() - 60 * 864e5 ? y + 1 : y;
  return target;
}

function sessionDateText(row) {
  const direct = String(row.date || '').trim();
  const md = parseMonthDay(direct) || parseMonthDay(row.session);
  if (!md) return { date: direct, time: '' };
  const y = inferYear(md, row.updatedAt);
  const date = `${y}-${pad(md.m)}-${pad(md.d)}`;
  const t = String(row.session || '').match(/(\d{1,2}):(\d{2})/);
  return { date, time: t ? `${pad(t[1])}:${t[2]}` : '' };
}

function splitAlias(note) {
  return String(note || '')
    .split(/[\/、,，\s]+/)
    .map(s => s.trim())
    .filter(s => s.length >= 2 && s.length <= 12);
}

/** 票档名：旧数据已经有 zone（"看台299"），直接用；没有就按面值造 */
function tierName(row) {
  const zone = String(row.zone || '').trim();
  if (zone) return zone;
  const face = Number(row.face) || 0;
  return face ? `${face}档` : '票档';
}

/**
 * @param {Array} rows pricing.json 原样数据
 * @param {{accountId?:string}} opts 旧数据里没有"哪条链接挂在哪个号"，需要指定兜底账号
 */
function importPricing(rows, opts = {}) {
  let evCount = 0, ssCount = 0, trCount = 0, lsCount = 0;
  const eventMap = new Map();   // name → eventId
  const sessionMap = new Map(); // eventId|city|date → sessionId
  const listedItems = new Set();

  for (const r of rows) {
    const name = String(r.event || '').trim();
    if (!name) continue;

    const city = String(r.city || '').trim() || String(r.venue || '').slice(0, 3);
    const { date, time } = sessionDateText(r);
    if (!date) continue;
    const venue = String(r.venue || '');
    const itemId = String(r.itemId || '').trim();

    // ── 演出 ──
    let evId = eventMap.get(name);
    if (!evId) {
      const ev = catalog.saveEvent({ name, aliases: [] });
      evId = ev.id;
      eventMap.set(name, evId);
      evCount++;
    }

    // ── 场次 ──
    const sk = `${evId}|${city}|${date}`;
    let ssId = sessionMap.get(sk);
    if (!ssId) {
      const ss = catalog.saveSession({ event_id: evId, city, venue, date, time, aliases: [] });
      ssId = ss.id;
      sessionMap.set(sk, ssId);
      ssCount++;
    }

    // ── 挂单：一个 itemId 一条，挂在这个场次上 ──
    if (itemId && !listedItems.has(itemId)) {
      listedItems.add(itemId);
      const accountId = opts.accountId || '';
      if (accountId) {
        catalog.saveListing({
          session_id: ssId,
          account_id: accountId,
          item_id: itemId,
          title: `${name} ${date}`,
          list_price: Number(r.face) || 0,
          note: '旧数据未记录挂单账号，已挂到兜底账号',
        });
        lsCount++;
      }
    }

    // ── 票档 ──
    const face = Number(r.face) || 0;
    const priceLow = Number(r.targetMax) || Number(r.targetMin) || Number(r.floor) || face;
    if (!priceLow) continue;
    catalog.saveTier({
      session_id: ssId,
      name: tierName(r),
      face,
      price_low: priceLow,
      price_note: r.floor ? `旧 floor ${r.floor}（仅备注，不拦截）` : '',
      note: String(r.note || ''),
      area: String(r.zone || '').match(/^(看台|内场|场地|包厢)/)?.[1] || '',
      stock_total: Number(r.stock) || 0,
      stock_sold: 0,
      quote_gate: r.quoteGate === 'manual' ? 'manual' : 'auto',
      enabled: r.enabled === false ? 0 : 1,
    });
    trCount++;
  }

  return { events: evCount, sessions: ssCount, tiers: trCount, listings: lsCount };
}

function importScripts(rows) {
  // 话术库在界面上是独立模块，这里只统计，不迁库
  return Array.isArray(rows) ? rows.length : 0;
}

function main() {
  const dir = path.resolve(process.argv[2] || 'build/mac-extra/seed-config');
  db.migrate();
  const pricing = readJson(path.join(dir, 'pricing.json'), []);
  const scripts = readJson(path.join(dir, 'scripts.json'), []);
  const ai = readJson(path.join(dir, 'ai.json'), {});
  const accounts = readJson(path.join(dir, 'accounts.json'), []);

  const accountId = Array.isArray(accounts) && accounts.length
    ? String((accounts.find(a => a.enabled !== false) || accounts[0]).id || '')
    : '';

  console.log(`[import] 来源 ${dir}`);
  console.log(`[import] 挂单兜底账号 ${accountId || '(无，跳过挂单)'}`);
  const r = importPricing(pricing, { accountId });
  console.log(`[import] 演出 ${r.events} · 场次 ${r.sessions} · 票档 ${r.tiers} · 挂单 ${r.listings}`);
  console.log(`[import] 话术 ${importScripts(scripts)} 条（保留原文件，不迁库）`);

  // AI 配置
  if (ai.baseURL) catalog.setSetting('ai.baseUrl', String(ai.baseURL).replace(/\/v1\/?$/, ''));
  if (ai.apiKey) catalog.setSetting('ai.apiKey', ai.apiKey);
  if (ai.model) catalog.setSetting('ai.model', ai.model);
  if (ai.enabled !== undefined) catalog.setSetting('ai.enabled', !!ai.enabled);
  console.log('[import] AI 配置已同步');

  catalog.invalidate();
  console.log('[import] 完成：', db.stats());
}

if (require.main === module) main();

module.exports = { importPricing, splitAlias, parseMonthDay, inferYear };
