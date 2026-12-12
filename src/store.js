'use strict';

/**
 * 本地配置与数据层（纯 JSON，无原生依赖，方便备份与迁移）
 *
 * 目录（都在 ~/XianyuDesk 下）：
 *   config/accounts.json   账号台账
 *   config/scripts.json    话术库（shared / group / account 三级）
 *   config/ai.json         AI 配置
 *   data/inbox.json        收件箱（最近消息 + 建议）
 *   app-data/Partitions/   每个账号的浏览器 profile（cookie / localStorage / 缓存）
 *   downloads/<acc>/       每个账号的独立下载目录
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = process.env.DESK_DATA_ROOT
  ? path.resolve(process.env.DESK_DATA_ROOT)
  : path.join(os.homedir(), 'XianyuDesk');
const CONFIG_DIR = path.join(ROOT, 'config');
const DATA_DIR = path.join(ROOT, 'data');

const ACCOUNTS_FILE = path.join(CONFIG_DIR, 'accounts.json');
const SCRIPTS_FILE = path.join(CONFIG_DIR, 'scripts.json');
const AI_FILE = path.join(CONFIG_DIR, 'ai.json');
const INBOX_FILE = path.join(DATA_DIR, 'inbox.json');
const PRICING_FILE = path.join(CONFIG_DIR, 'pricing.json');

let accounts = [];
let scripts = [];
let inbox = [];
let aiConfig = null;
let pricing = [];
const saveTimers = new Map();

function ensureDirs() {
  for (const d of [ROOT, CONFIG_DIR, DATA_DIR, path.join(ROOT, 'downloads')]) {
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  }
}

function readJSON(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

function writeJSON(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
}

/** 延迟写盘，避免高频状态更新把磁盘写爆 */
function scheduleSave(key, file, getter) {
  if (saveTimers.has(key)) return;
  saveTimers.set(key, setTimeout(() => {
    saveTimers.delete(key);
    try { writeJSON(file, getter()); } catch (e) { console.error('[store] save fail', e.message); }
  }, 1200));
}

function defaultAccounts() {
  const list = [];
  for (let i = 1; i <= 20; i++) {
    const id = `acc_${String(i).padStart(3, '0')}`;
    list.push({
      id,
      name: `闲鱼号 ${String(i).padStart(2, '0')}`,
      owner: '',                 // 实名主体（哪位家人）
      alipay: '',                // 绑定支付宝（不要同号多绑）
      group: 'default',          // 话术分组：票务 / 卡券 / 数码 …
      proxy: '',                 // 例：http=127.0.0.1:7890，留空则用系统网络
      msgUrl: 'https://www.goofish.com/im', // 消息页地址，首次登录后校准
      enabled: true,
      cookieSince: null,         // 登录态建立时间，用于 7 天到期提醒
      lastOnlineAt: null,
      note: ''
    });
  }
  return list;
}

/**
 * 价目表默认数据（扬州枣林湾音乐盛典 2026-11-28 / 11-29）
 * floor = 7 折成本价；报价区间 = floor + 20 ~ floor + 30
 */
function defaultPricing() {
  const rows = [
    ['2026-11-28', 280, 196], ['2026-11-28', 380, 266], ['2026-11-28', 580, 406],
    ['2026-11-28', 780, 546], ['2026-11-28', 880, 616],
    ['2026-11-29', 208, 145.6], ['2026-11-29', 308, 215.6], ['2026-11-29', 508, 355.6],
    ['2026-11-29', 708, 495.6], ['2026-11-29', 808, 565.6]
  ];
  return rows.map(([date, face, floor], i) => ({
    id: `pr_${String(i + 1).padStart(3, '0')}`,
    event: '扬州枣林湾音乐盛典',
    venue: '扬州仪征世博园',
    date,
    face,
    floor,
    targetMin: Math.round(floor + 20),
    targetMax: Math.round(floor + 30),
    enabled: true,
    note: date === '2026-11-28' ? '于适/曾舜晞/余景天/喻言/安燊' : '张韶涵/倒二/杨坤/周蕙/隔壁老樊'
  }));
}

function round1(n) { return Math.round(n * 10) / 10; }

function defaultScripts() {
  const shared = [
    ['在的，请问您看的是哪一件？', ['在吗', '在不在', '在的', '有人吗'], 90],
    ['亲，这边是{商品标题}，{价格}，现在可以直接拍。', ['怎么拍', '怎么买', '怎么下单'], 80],
    ['付款后一般 24 小时内发出，节假日顺延一天。', ['什么时候发', '几天发货', '发货时间', '多久发货'], 85],
    ['支持的，拍下后按平台流程走就行。', ['支持', '可以吗'], 60],
    ['这边是实拍现货，成色和描述一致，介意细节可以再拍给您看。', ['成色', '实物', '照片', '细节'], 70],
    ['可以小刀，您出个价，合适就出。', ['便宜', '少点', '优惠', '刀'], 50],
    ['不好意思，这个价已经是最低了，实在让不了。', ['最低', '不能少', '底价'], 55],
    ['收到货有问题随时找我，按平台售后流程处理。', ['售后', '坏了', '退货', '退款'], 65]
  ];
  const rows = shared.map(([content, keywords, priority], idx) => ({
    id: `sh_${String(idx + 1).padStart(3, '0')}`,
    scope: 'shared',
    group: null,
    accountId: null,
    title: keywords[0],
    content,
    keywords,
    matchType: 'keyword',
    priority,
    enabled: true,
    forbidAuto: ['便宜', '少点', '优惠', '刀', '最低', '不能少', '底价'].some(k => keywords.includes(k)),
    updatedAt: Date.now(),
    usageCount: 0
  }));
  return rows;
}

/** 打包版首次运行时，从 resources/seed-config 复制一份配置（账号台账 / 话术 / 价目 / AI） */
function seedConfig() {
  const src = process.resourcesPath ? path.join(process.resourcesPath, 'seed-config') : '';
  if (!src || !fs.existsSync(src)) return;
  for (const f of ['accounts.json', 'scripts.json', 'ai.json', 'pricing.json']) {
    const from = path.join(src, f);
    const to = path.join(CONFIG_DIR, f);
    if (fs.existsSync(from) && !fs.existsSync(to)) {
      try { fs.copyFileSync(from, to); } catch (e) {}
    }
  }
}

/* 台账兼容两种写法：纯数组（本程序的写法）和 { accounts: [...] }（迁移/手改过的旧文件）。
   以前这里直接把 JSON 塞进 accounts，遇到对象写法全库都炸：getAccount → accounts.find is not a function，
   连带 chat:ensure / 镜像 / 自动回复一起失灵。 */
function normalizeAccounts(raw) {
  if (Array.isArray(raw)) return raw;
  if (raw && Array.isArray(raw.accounts)) return raw.accounts;
  if (raw && typeof raw === 'object') {
    const list = Object.values(raw).filter((v) => v && typeof v === 'object' && v.id);
    if (list.length) return list;
  }
  return null;
}

function init() {
  ensureDirs();
  seedConfig();
  const rawAccounts = readJSON(ACCOUNTS_FILE, null);
  accounts = normalizeAccounts(rawAccounts) || defaultAccounts();
  if (rawAccounts && !Array.isArray(rawAccounts)) {
    try { writeJSON(ACCOUNTS_FILE, accounts); } catch (e) {}   // 顺手把文件改回数组写法
  }
  pricing = readJSON(PRICING_FILE, null) || defaultPricing();
  scripts = readJSON(SCRIPTS_FILE, null) || defaultScripts();
  inbox = readJSON(INBOX_FILE, []);
  // 历史脏数据：旧解析器把「消息流虚拟列表」当成会话列表抓过（离屏视图视口是 0 宽，
  //   页面上昵称整列 display:none），写进去一堆 nick = 聊天内容、preview = 纯日期、
  //   没有 timeLabel 的假会话。这些 key 永远打不开（点进去必然找不到该会话），启动时清掉。
  //   判据：没有时间标签 —— 真会话一定带时间（时分/日期），脏行只有一条消息正文。
  const before = inbox.length;
  inbox = inbox.filter((r) => {
    if (r.unread) return true;   // 有未读的一律留着，让人自己判断
    return !!r.timeLabel;
  });
  if (inbox.length !== before) scheduleSave('inbox', INBOX_FILE, () => inbox);
  aiConfig = readJSON(AI_FILE, {
    enabled: false,
    baseURL: 'https://api.deepseek.com/v1',
    apiKey: '',
    model: 'deepseek-chat',
    autoSendIntents: ['greeting', 'stock', 'how_to_buy', 'ship_time', 'spec', 'price'],
    minConfidence: 0.55,
    autoSend: false,           // 总开关：默认关闭，先跑草稿
    autoBargain: true,         // 议价允许自动，但有价目 + 让价阶梯守卫
    maxConcessions: 2,
    replyDelayMs: [1500, 3000],
    quoteMaxAgeHours: 24,      // 价格口径超过这么久没更新 → 不许自动报价
    importDir: ''              // CSV 投放目录（空=ROOT/import）
  });
  if (!fs.existsSync(ACCOUNTS_FILE)) writeJSON(ACCOUNTS_FILE, accounts);
  if (!fs.existsSync(SCRIPTS_FILE)) writeJSON(SCRIPTS_FILE, scripts);
  if (!fs.existsSync(AI_FILE)) writeJSON(AI_FILE, aiConfig);
  if (!fs.existsSync(PRICING_FILE)) writeJSON(PRICING_FILE, pricing);
}

/* ---------------- 账号 ---------------- */

function listAccounts() { return accounts; }

function getAccount(id) { return accounts.find(a => a.id === id); }

function updateAccount(id, patch) {
  const acc = getAccount(id);
  if (!acc) return null;
  Object.assign(acc, patch || {});
  scheduleSave('accounts', ACCOUNTS_FILE, () => accounts);
  return acc;
}

/** 新增一个号：先建档，再点「扫码登录」在聊天区扫码 */
function addAccount(input = {}) {
  const now = Date.now();
  const id = `acc_${now.toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const row = {
    id,
    name: String(input.name || '').trim() || '新账号',
    owner: String(input.owner || '').trim(),
    alipay: String(input.alipay || '').trim(),
    group: input.group || 'default',
    proxy: '',
    msgUrl: input.msgUrl || 'https://www.goofish.com/im',
    enabled: true,
    cookieSince: null,
    lastOnlineAt: null,
    note: String(input.note || '')
  };
  accounts.push(row);
  writeJSON(ACCOUNTS_FILE, accounts);
  return row;
}

/** 删除账号：只删本地档案，不影响闲鱼那边 */
function deleteAccount(id) {
  const i = accounts.findIndex(a => a.id === id);
  if (i < 0) return false;
  accounts.splice(i, 1);
  writeJSON(ACCOUNTS_FILE, accounts);
  return true;
}

/* ---------------- 话术 ---------------- */

const SCOPE_RANK = { account: 3, group: 2, shared: 1 };

function listScripts() { return scripts; }

function saveScript(input) {
  const now = Date.now();
  const id = input.id || `sc_${now}_${Math.random().toString(36).slice(2, 7)}`;
  const row = {
    id,
    scope: input.scope || 'shared',
    group: input.group || null,
    accountId: input.scope === 'account' ? (input.accountId || null) : null,
    title: input.title || '',
    content: input.content || '',
    keywords: Array.isArray(input.keywords) ? input.keywords : String(input.keywords || '').split(/[|,，]/).map(s => s.trim()).filter(Boolean),
    matchType: input.matchType || 'keyword',
    priority: Number(input.priority) || 50,
    enabled: input.enabled !== false,
    forbidAuto: !!input.forbidAuto,
    updatedAt: now,
    usageCount: input.usageCount || 0
  };
  const idx = scripts.findIndex(s => s.id === id);
  if (idx >= 0) scripts[idx] = row; else scripts.push(row);
  writeJSON(SCRIPTS_FILE, scripts);
  return row;
}

function deleteScript(id) {
  scripts = scripts.filter(s => s.id !== id);
  writeJSON(SCRIPTS_FILE, scripts);
  return true;
}

function matchScripts({ accountId, group, text, limit = 3 }) {
  const t = String(text || '');
  const hits = scripts.filter(s => {
    if (!s.enabled) return false;
    if (s.scope === 'account' && s.accountId !== accountId) return false;
    if (s.scope === 'group' && group && s.group !== group) return false;
    if (s.scope === 'group' && !group) return false;
    return doesHit(s, t);
  });
  return hits
    .sort((a, b) => (SCOPE_RANK[b.scope] - SCOPE_RANK[a.scope]) || (b.priority - a.priority))
    .slice(0, limit);
}

function doesHit(s, text) {
  if (!text) return false;
  if (s.matchType === 'regex') {
    const pattern = (s.keywords || [])[0] || '';
    if (!pattern) return false;
    try { return new RegExp(pattern, 'i').test(text); } catch (_) { return false; }
  }
  return (s.keywords || []).some(k => k && text.includes(k));
}

/* ---------------- 收件箱 ---------------- */

function addInbox(items) {
  const now = Date.now();
  for (const raw of items || []) {
    const nick = String(raw.nick || '').trim();
    const preview = String(raw.preview || '').trim();
    const convKey = String(raw.convKey || nick).trim();
    // 过滤脏数据：无昵称、无预览、纯数字昵称（旧版误把角标当昵称）
    if (!nick || !preview || /^\d+$/.test(nick) || !convKey) continue;
    const key = `${raw.accId}|${convKey}`;
    const existing = inbox.find(x => x.key === key);
    if (existing) {
      // 这条会话又出现在扫描里了：之前"打不开"的失效标要撤掉
      if (existing.missingAt || existing.openFail) { existing.missingAt = 0; existing.openFail = 0; }
      if (preview !== existing.preview) {
        existing.preview = preview;
        if (raw.timeLabel || raw.time) existing.timeLabel = raw.timeLabel || raw.time;
        existing.ts = raw.ts || now;
      }
      // 以页面快照为准：读过之后页面会回报 0，这里必须跟着降，不能只增不减
      if (raw.unread != null) existing.unread = raw.unread;
    } else {
      inbox.push({
        key, accId: raw.accId, convKey, nick,
        preview, unread: raw.unread || 0, timeLabel: raw.timeLabel || raw.time || '',
        ts: raw.ts || now, suggestion: null, sent: false, dirty: true
      });
    }
  }
  inbox = inbox.sort((a, b) => (b.ts || 0) - (a.ts || 0)).slice(0, 400);
  scheduleSave('inbox', INBOX_FILE, () => inbox);
  return inbox;
}

function listInbox() { return inbox; }

/** 全部标为已读（可只清某个号） */
function markAllRead(accId) {
  for (const it of inbox) {
    if (!accId || it.accId === accId) it.unread = 0;
  }
  scheduleSave('inbox', INBOX_FILE, () => inbox);
  return true;
}

/** 清空收件箱（可只清某个号） */
function clearInbox(accId) {
  inbox = accId ? inbox.filter(x => x.accId !== accId) : [];
  scheduleSave('inbox', INBOX_FILE, () => inbox);
  return true;
}

/** 收件箱跟一次真实扫描对齐：这个号这次没扫到、又没有未读的旧行清掉。
 *  只动一小时以前的旧行，避免一次半截扫描把刚拿到的行也抹掉。 */
function reconcileInbox(accId, nicks) {
  const set = new Set((nicks || []).map(n => String(n || '').trim()).filter(Boolean));
  if (!accId || set.size < 8) return 0;
  const now = Date.now();
  const before = inbox.length;
  inbox = inbox.filter((r) => {
    if (r.accId !== accId) return true;
    if (r.unread) return true;
    if (!r.timeLabel) return false;                      // 脏行（没时间标签）直接清
    if (set.has(String(r.nick || '').trim())) return true;
    return now - (r.ts || 0) < 60 * 60 * 1000;
  });
  if (inbox.length !== before) scheduleSave('inbox', INBOX_FILE, () => inbox);
  return before - inbox.length;
}

function patchInbox(key, patch) {
  const it = inbox.find(x => x.key === key);
  if (it) Object.assign(it, patch);
  scheduleSave('inbox', INBOX_FILE, () => inbox);
  return it;
}

/* ---------------- 价目表 ---------------- */

function listPricing() { return pricing; }

function savePricing(input) {
  const id = input.id || `pr_${Date.now()}`;
  const prev = pricing.find(x => x.id === id) || {};
  const prevStock = prev.stock === undefined ? undefined : prev.stock;
  const prevGate = prev.quoteGate;
  const face = Number(input.face) || 0;
  const costRate = Number(input.costRate) || 0;      // 成本折扣，如 0.65
  const feeRate = input.feeRate === undefined ? 0.016 : Number(input.feeRate) || 0;
  const margin = input.margin === undefined ? 15 : Number(input.margin) || 0; // 成本上加价（+20-5）
  // 成本 = 面值 * 成本折扣；最低报价 = (成本 + 加价) / (1 - 手续费)，保证到手不亏
  const cost = face && costRate ? face * costRate : 0;
  const autoFloor = cost ? Math.ceil((cost + margin) / (1 - feeRate) / 10) * 10 : 0;   // 含手续费的报价底线
  const row = {
    id,
    itemId: String(input.itemId || '').trim(),
    event: input.event || '',
    venue: input.venue || '',
    city: input.city || '',
    session: input.session || '',
    date: input.date || '',
    zone: input.zone || '',
    face,
    costRate,
    feeRate,
    cost: input.cost !== undefined ? Number(input.cost) : Math.round(cost * 100) / 100,
    floor: Number(input.floor) || autoFloor,
    targetMin: Number(input.targetMin) || Number(input.targetMax) || Math.round((Number(input.floor) || autoFloor)) + 30,
    targetMax: Number(input.targetMax) || Math.round(Number(input.floor) || autoFloor) + 30,
    // 没写库存就保留原值，避免 CSV 里没填库存把已有库存清空
    stock: input.stock === undefined || input.stock === '' ? (prevStock === undefined ? null : prevStock) : (Number(input.stock) || 0),
    enabled: input.enabled !== false,
    note: input.note || '',
    // 价格口径管理：每次保存都打时间戳；超时未更新就不许自动报价
    updatedAt: Date.now(),
    updatedBy: input.updatedBy || 'manual',
    effectiveAt: input.effectiveAt || '',
    quoteGate: input.quoteGate === undefined ? (prevGate || 'auto') : (input.quoteGate === 'manual' ? 'manual' : 'auto')
  };
  const i = pricing.findIndex(x => x.id === id);
  if (i >= 0) pricing[i] = row; else pricing.push(row);
  writeJSON(PRICING_FILE, pricing);
  return row;
}

/** 这个链接挂了哪些票档（按 itemId 精确匹配，权威口径） */
function listPricingByItem(itemId) {
  const key = String(itemId || '').trim();
  if (!key) return [];
  return pricing.filter(p => p.enabled && String(p.itemId) === key);
}

/** 按链接 + 文本挑票档：给了 itemId 就只在该链接内匹配 */
function matchPricingByItem(text, itemId) {
  const rows = listPricingByItem(itemId);
  if (!rows.length) return [];
  const t = String(text || '');
  const nums = (t.match(/\d{2,4}(\.\d+)?/g) || []).map(Number);
  const byFace = rows.filter(p => nums.some(n => Math.abs(n - p.face) < 3));
  if (byFace.length) return byFace.slice(0, 3);
  return rows.sort((a, b) => a.face - b.face);
}

/** 价格口径是否过期（过期就不许自动报价，只能转人工确认） */
function isQuoteStale(row, now) {
  if (!row) return true;
  if (row.quoteGate === 'manual') return true;
  const maxAge = (Number(aiConfig.quoteMaxAgeHours) || 24) * 3600e3;
  const at = Number(row.updatedAt) || 0;
  return !at || (now || Date.now()) - at > maxAge;
}

/** 资料库总览：按链接聚合，附带是否过期、票档数、库存合计 */
function listCatalog() {
  const now = Date.now();
  const map = new Map();
  for (const p of pricing) {
    if (!p.enabled || !p.itemId) continue;
    if (!map.has(p.itemId)) {
      map.set(p.itemId, {
        itemId: p.itemId,
        event: p.event,
        city: p.city,
        venue: p.venue,
        session: p.session,
        date: p.date,
        zones: 0,
        stock: 0,
        updatedAt: 0,
        stale: false,
        zones_list: []
      });
    }
    const it = map.get(p.itemId);
    it.zones += 1;
    it.stock += Number(p.stock) || 0;
    it.updatedAt = Math.max(it.updatedAt, Number(p.updatedAt) || 0);
    it.stale = it.stale || isQuoteStale(p, now);
    it.zones_list.push({
      id: p.id, zone: p.zone, face: p.face, cost: p.cost,
      floor: p.floor, targetMax: p.targetMax, stock: p.stock,
      quoteGate: p.quoteGate, updatedAt: p.updatedAt
    });
  }
  return [...map.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

/** 批量改库存 */
function setStock(id, stock) {
  const row = pricing.find(p => p.id === id);
  if (!row) return null;
  row.stock = Number(stock) || 0;
  row.updatedAt = Date.now();
  writeJSON(PRICING_FILE, pricing);
  return row;
}

/**
 * 改某个链接的价格口径：一次性重算该链接所有票档
 * rule: { quoteRate, floorRate, margin, feeRate, quoteGate }
 */
function setQuoteRule(itemId, rule) {
  const rows = listPricingByItem(itemId);
  if (!rows.length) return { ok: false, error: 'no_rows' };
  const fee = rule.feeRate === undefined ? rows[0].feeRate : Number(rule.feeRate) || 0;
  const margin = rule.margin === undefined ? 15 : Number(rule.margin) || 0;
  const quoteRate = rule.quoteRate === undefined ? null : Number(rule.quoteRate);
  const floorRate = rule.floorRate === undefined ? null : Number(rule.floorRate);
  const now = Date.now();
  for (const r of pricing) {
    if (String(r.itemId) !== String(itemId)) continue;
    const face = Number(r.face) || 0;
    if (floorRate !== null) r.floor = Math.ceil((face * floorRate + margin) / (1 - fee));
    if (quoteRate !== null) r.targetMax = Math.ceil((face * quoteRate + margin) / (1 - fee));
    if (quoteRate !== null) r.targetMin = r.targetMax; // 报价起点=最低报价；让价空间到 floor（硬底线）
    if (rule.feeRate !== undefined) r.feeRate = fee;
    if (rule.quoteGate) r.quoteGate = rule.quoteGate;
    r.updatedAt = now;
    r.updatedBy = rule.by || 'rule';
  }
  writeJSON(PRICING_FILE, pricing);
  return { ok: true, rows: listPricingByItem(itemId) };
}

/**
 * CSV 导入资料库（一行一个票档，同 itemId 自动归并）
 * 表头支持中英文别名；重复导入按 id = pr_<itemId>_<zone> 覆盖，不会重复堆行
 */
function importCatalogCsv(csv) {
  const lines = String(csv || '').split(/\r?\n/).filter(l => l.trim());
  if (lines.length < 2) return { ok: false, error: 'no_rows' };
  const split = (line) => {
    const out = [];
    let cur = '';
    let q = false;
    for (const ch of line) {
      if (ch === '"') { q = !q; continue; }
      if (ch === ',' && !q) { out.push(cur.trim()); cur = ''; continue; }
      cur += ch;
    }
    out.push(cur.trim());
    return out;
  };
  const head = split(lines[0]).map(s => s.toLowerCase());
  const alias = {
    itemId: ['itemid', '商品id', '链接', '商品链接', 'item'],
    event: ['演出名', 'event', '演出', '名称'],
    city: ['城市', 'city'],
    venue: ['场馆', 'venue', '地点'],
    session: ['场次', 'session', '时间'],
    date: ['日期', 'date'],
    zone: ['票档', 'zone', '档位'],
    face: ['面值', 'face', '票面'],
    costRate: ['成本折扣', 'costrate', '成本'],
    floor: ['最低价', 'floor', '底价'],
    price: ['售价', 'price', '标价'],
    stock: ['库存', 'stock', '数量'],
    note: ['备注', 'note'],
    shipping: ['发货说明', 'shipping', '发货']
  };
  const idx = {};
  for (const [k, names] of Object.entries(alias)) {
    idx[k] = head.findIndex(h => names.includes(h));
  }
  if (idx.itemId < 0) return { ok: false, error: 'missing_itemId_column' };
  const rows = [];
  for (const line of lines.slice(1)) {
    const cells = split(line);
    const get = (k) => (idx[k] >= 0 ? cells[idx[k]] : '');
    const itemId = get('itemId');
    if (!itemId) continue;
    const zone = get('zone');
    const input = {
      id: `pr_${itemId}_${zone || Math.random().toString(36).slice(2, 6)}`,
      itemId: String(itemId).replace(/[^\d]/g, ''),
      event: get('event'), city: get('city'), venue: get('venue'),
      session: get('session'), date: get('date'), zone,
      face: get('face'),
      costRate: (() => {
        const raw = get('costRate');
        if (!raw) return undefined;
        const isPct = /[%折]/.test(raw);
        const n = Number(String(raw).replace(/[%折\s]/g, ''));
        if (!isFinite(n) || !n) return undefined;
        return isPct ? n / 100 : n;
      })(),
      floor: get('floor'), price: get('price'), stock: get('stock') === '' ? undefined : get('stock'),
      note: get('note'), shipping: get('shipping'),
      updatedBy: 'csv',
      quoteGate: 'auto'
    };
    if (input.price && !input.targetMax) input.targetMax = Number(input.price);
    rows.push(savePricing(input));
  }
  return { ok: true, saved: rows.length, rows };
}

function deletePricing(id) {
  pricing = pricing.filter(x => x.id !== id);
  writeJSON(PRICING_FILE, pricing);
  return true;
}

/** 从买家消息里猜场次（11.28 / 28 号 / 11-28 都认），再按票档面值匹配 */
function detectDate(text) {
  if (/11\.28|11-28|11\/28|28号|28日|28\./.test(text)) return '2026-11-28';
  if (/11\.29|11-29|11\/29|29号|29日|29\./.test(text)) return '2026-11-29';
  return '';
}

function matchPricing(text) {
  const t = String(text || '');
  const date = detectDate(t);
  const nums = (t.match(/\d{2,4}(\.\d+)?/g) || []).map(Number);
  const pool = pricing.filter(p => p.enabled && (!date || p.date === date));
  const byFace = pool.filter(p => nums.some(n => Math.abs(n - p.face) < 3));
  if (byFace.length) return byFace.slice(0, 3);
  // 没点面值就按场次返回最低价档，供 AI 报价参考
  return pool.sort((a, b) => a.face - b.face).slice(0, 5);
}

/** 报价守卫：只有当文本里点明了票档面值时，才拿该档底价对比，避免跨档误判 */
function priceGuard(text, rows, ignoreNums) {
  const t = String(text || '');
  const ign = (ignoreNums || []).slice();
  const pool = (rows && rows.length ? rows : pricing).filter(r => r.enabled);
  const faces = pool.map(r => r.face);
  // 报「有哪些票档」时会列出面值（208/308/508…），面值本身不能当低报价判罚
  const nums = (t.match(/\d{2,4}(\.\d+)?/g) || []).map(Number)
    .filter(n => !ign.some(x => Math.abs(x - n) < 1))
    .filter(n => !faces.some(f => Math.abs(f - n) < 3));
  const named = pool.filter(r => nums.some(n => Math.abs(n - r.face) < 3));
  if (!named.length) return null;
  for (const n of nums) {
    for (const r of named) {
      if (n === r.face) continue;                       // 面值本身不算报价
      if (n < r.floor - 1 && n >= r.floor * 0.5 && n >= 80) {
        return { level: 'high', reason: `低于 ${r.face} 票档底价 ${r.floor}（草稿里出现 ${n}）`, face: r.face, floor: r.floor };
      }
    }
  }
  return null;
}

/* ---------------- AI 配置 ---------------- */

function getAIConfig() { return aiConfig; }

function setAIConfig(patch) {
  aiConfig = Object.assign({}, aiConfig, patch || {});
  writeJSON(AI_FILE, aiConfig);
  return aiConfig;
}

module.exports = {
  ROOT, CONFIG_DIR, DATA_DIR,
  listPricing, savePricing, deletePricing, matchPricing, priceGuard,
  listPricingByItem, matchPricingByItem, importCatalogCsv,
  isQuoteStale, listCatalog, setStock, setQuoteRule,
  init, normalizeAccounts, listAccounts, getAccount, updateAccount, addAccount, deleteAccount,
  listScripts, saveScript, deleteScript, matchScripts,
  addInbox, listInbox, patchInbox, reconcileInbox, markAllRead, clearInbox,
  getAIConfig, setAIConfig
};
