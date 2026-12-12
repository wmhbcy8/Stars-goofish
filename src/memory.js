'use strict';

/**
 * 客服记忆：议价进度 + 卖家话术风格采样
 *  - data/negotiation.json：每个会话谈到哪个票档、报过多少、让过几次
 *  - data/style-samples.json：我们真实发出去的回复（自动 + 手动）
 *  - config/style.json：由样本总结出来的风格画像，注入到 AI 的系统提示
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = process.env.DESK_DATA_ROOT ? path.resolve(process.env.DESK_DATA_ROOT) : path.join(os.homedir(), 'XianyuDesk');
const NEG_FILE = path.join(ROOT, 'data', 'negotiation.json');
const SAMPLE_FILE = path.join(ROOT, 'data', 'style-samples.json');
const STYLE_FILE = path.join(ROOT, 'config', 'style.json');

const MAX_CONCESSIONS = 2;   // 最多让 2 次
const CONCESSION_STEP = 10;  // 每次最多 10 元

function ensure(dir) { try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {} }

function readJson(file, dflt) {
  try {
    if (!fs.existsSync(file)) return dflt;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) { return dflt; }
}

function writeJson(file, data) {
  try {
    ensure(path.dirname(file));
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
  } catch (e) { console.error('[memory] write', e.message); }
}

/* ---------------- 议价进度 ---------------- */

let negCache = null;

function loadNeg() {
  if (!negCache) negCache = readJson(NEG_FILE, {});
  return negCache;
}

function saveNeg() { writeJson(NEG_FILE, loadNeg()); }

/** key = accId|nick */
function getNego(key) {
  const all = loadNeg();
  const n = all[key];
  if (!n) return null;
  return Object.assign({ maxConcessions: MAX_CONCESSIONS, step: CONCESSION_STEP }, n);
}

/** 记一次报价：同票档再报更低的价格 = 让价一次 */
function recordQuote(key, quote) {
  if (!key || !quote || quote.face == null || quote.price == null) return null;
  const all = loadNeg();
  const prev = all[key] || { face: null, quoted: 0, concessions: 0, turns: 0, firstAt: Date.now() };
  const price = Number(quote.price);
  const sameFace = Math.abs((prev.face || 0) - Number(quote.face)) < 3;

  if (sameFace && prev.quoted && price < prev.quoted - 0.5) prev.concessions = (prev.concessions || 0) + 1;
  prev.face = Number(quote.face);
  prev.quoted = price;
  prev.turns = (prev.turns || 0) + 1;
  prev.updatedAt = Date.now();
  all[key] = prev;
  negCache = all;
  saveNeg();
  return prev;
}

/** 本轮还能报到多少（用于提示模型，不让它乱让） */
function allowance(nego, floor) {
  if (!nego) return null;
  const left = Math.max(0, MAX_CONCESSIONS - (nego.concessions || 0));
  const lowest = Math.max(Number(floor || 0), Number(nego.quoted || 0) - CONCESSION_STEP);
  return { left, lowest, quoted: nego.quoted };
}

/* ---------------- 话术风格 ---------------- */

function getStyle() {
  return readJson(STYLE_FILE, { profile: '', samples: 0, updatedAt: 0 });
}

function saveStyle(obj) {
  writeJson(STYLE_FILE, Object.assign({ updatedAt: Date.now() }, obj));
}

function addSample(text, meta) {
  const t = String(text || '').trim();
  if (!t || t.length > 300) return;
  const arr = readJson(SAMPLE_FILE, []);
  if (arr.some(x => x.text === t)) return;
  arr.push(Object.assign({ text: t, at: Date.now() }, meta || {}));
  while (arr.length > 300) arr.shift();
  writeJson(SAMPLE_FILE, arr);
}

function listSamples(n) {
  const arr = readJson(SAMPLE_FILE, []);
  return arr.slice(-(n || 60));
}

function styleSamplesCount() { return readJson(SAMPLE_FILE, []).length; }

module.exports = {
  getNego, recordQuote, allowance,
  getStyle, saveStyle, addSample, listSamples, styleSamplesCount,
  MAX_CONCESSIONS, CONCESSION_STEP,
  ROOT
};
