'use strict';

/**
 * 行情模块：关键词采样、热度指数、DeepSeek 热度报告
 *
 * 数据布局：
 *   config/market.json                  关键词表 + 采样账号
 *   data/market/<slug>.json             每个词的采样历史（最多 60 次）
 *   data/market/<slug>-report.json      最新一次 DeepSeek 报告
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = process.env.DESK_DATA_ROOT
  ? path.resolve(process.env.DESK_DATA_ROOT)
  : path.join(os.homedir(), 'XianyuDesk');
const CONFIG_DIR = path.join(ROOT, 'config');
const MARKET_DIR = path.join(ROOT, 'data', 'market');
const CONFIG_FILE = path.join(CONFIG_DIR, 'market.json');

const MAX_SAMPLES = 60;

function ensureDirs() {
  for (const d of [CONFIG_DIR, MARKET_DIR]) {
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  }
}

function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return fallback; }
}
function writeJSON(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
}

function slug(q) {
  return String(q).replace(/[^\u4e00-\u9fa5a-zA-Z0-9]+/g, '_').slice(0, 60) || 'kw';
}

function defaultConfig() {
  return {
    accountId: 'acc_001',
    keywords: [
      { q: '扬州枣林湾音乐盛典', addedAt: Date.now(), lastScanAt: null, score: null, band: null }
    ]
  };
}

function getConfig() {
  ensureDirs();
  const cfg = readJSON(CONFIG_FILE, null) || defaultConfig();
  if (!cfg.keywords || !cfg.keywords.length) cfg.keywords = defaultConfig().keywords;
  return cfg;
}

function saveConfig(cfg) { ensureDirs(); writeJSON(CONFIG_FILE, cfg); }

function listKeywords() {
  const cfg = getConfig();
  return cfg.keywords.map(k => {
    const hist = readJSON(path.join(MARKET_DIR, slug(k.q) + '.json'), { samples: [] });
    const latest = hist.samples[hist.samples.length - 1] || null;
    const prev = hist.samples[hist.samples.length - 2] || null;
    const report = readJSON(path.join(MARKET_DIR, slug(k.q) + '-report.json'), null);
    return Object.assign({}, k, {
      lastScanAt: latest ? latest.ts : k.lastScanAt,
      latest,
      trend: trendOf(latest, prev),
      report
    });
  });
}

function addKeyword(q) {
  const cfg = getConfig();
  q = String(q || '').trim();
  if (!q) throw new Error('关键词不能为空');
  if (!cfg.keywords.some(k => k.q === q)) {
    cfg.keywords.push({ q, addedAt: Date.now(), lastScanAt: null, score: null, band: null });
    saveConfig(cfg);
  }
  return listKeywords();
}

function removeKeyword(q) {
  const cfg = getConfig();
  cfg.keywords = cfg.keywords.filter(k => k.q !== q);
  saveConfig(cfg);
  return listKeywords();
}

function median(nums) {
  const arr = nums.filter(n => typeof n === 'number' && n > 0).sort((a, b) => a - b);
  if (!arr.length) return null;
  const mid = Math.floor(arr.length / 2);
  return arr.length % 2 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
}

function computeStats(items, pricingRows) {
  const prices = items.map(i => i.price).filter(p => typeof p === 'number' && p > 0);
  const supply = items.length;
  const sumWant = items.reduce((n, i) => n + (i.want || 0), 0);
  const med = median(prices);
  const refFace = median((pricingRows || []).map(r => Number(r.face) || 0)) || null;
  const freshShare = supply ? items.filter(i => (i.tags || []).includes('新发布') || (i.tags || []).includes('降价')).length / supply : 0;

  const ratio = med && refFace ? med / refFace : null;

  // 分项 0~100
  const D = supply ? Math.max(0, Math.min(100, Math.round((sumWant / supply) / 120 * 100))) : 0;
  const S = Math.max(0, Math.min(100, Math.round(100 - supply * 2)));
  const P = ratio == null ? 50 : Math.max(0, Math.min(100, Math.round((ratio - 0.55) / 0.5 * 100)));
  const F = Math.max(0, Math.min(100, Math.round(freshShare * 200)));
  const score = Math.round(0.4 * D + 0.3 * P + 0.15 * S + 0.15 * F);
  const band = score >= 80 ? '爆' : score >= 60 ? '热' : score >= 40 ? '温' : '冷';

  const bands = [
    { label: '≤200', min: 0, max: 200 },
    { label: '201–400', min: 200, max: 400 },
    { label: '401–600', min: 400, max: 600 },
    { label: '601–800', min: 600, max: 800 },
    { label: '>800', min: 800, max: Infinity }
  ].map(b => ({
    label: b.label,
    count: prices.filter(p => p > b.min && (b.max === Infinity ? true : p <= b.max)).length
  }));

  return {
    supply, sumWant, median: med, min: prices.length ? Math.min(...prices) : null,
    max: prices.length ? Math.max(...prices) : null, refFace, ratio, freshShare,
    parts: { D, P, S, F }, score, band, bands,
    avgWant: supply ? Math.round(sumWant / supply) : 0
  };
}

function trendOf(latest, prev) {
  if (!latest || !prev) return null;
  const cur = latest.stats && latest.stats.sumWant;
  const old = prev.stats && prev.stats.sumWant;
  if (!cur || !old) return null;
  return { deltaWant: cur - old, pct: Math.round((cur - old) / old * 1000) / 10 };
}

function appendSample(q, items, stats) {
  ensureDirs();
  const file = path.join(MARKET_DIR, slug(q) + '.json');
  const hist = readJSON(file, { q, samples: [] });
  hist.q = q;
  hist.samples.push({
    ts: Date.now(),
    stats,
    items: (items || []).slice(0, 120)
  });
  if (hist.samples.length > MAX_SAMPLES) hist.samples = hist.samples.slice(-MAX_SAMPLES);
  writeJSON(file, hist);
  const cfg = getConfig();
  const kw = cfg.keywords.find(k => k.q === q);
  if (kw) { kw.lastScanAt = Date.now(); kw.score = stats.score; kw.band = stats.band; saveConfig(cfg); }
  return hist.samples[hist.samples.length - 1];
}

function saveReport(q, text, model) {
  ensureDirs();
  writeJSON(path.join(MARKET_DIR, slug(q) + '-report.json'), { ts: Date.now(), text, model });
}

function reportPrompt(q, latest, pricingRows) {
  const s = latest.stats;
  const top = latest.items.slice().sort((a, b) => (b.want || 0) - (a.want || 0)).slice(0, 12)
    .map(i => ({ 标题: i.title, 价格: i.price, 想要: i.want, 地区: i.area }));
  const priceRows = (pricingRows || []).slice(0, 10).map(p => ({ 日期: p.date, 面值: p.face, 底价: p.floor, 目标区间: [p.targetMin, p.targetMax] }));
  return JSON.stringify({
    关键词: q,
    采样时间: new Date(latest.ts).toLocaleString('zh-CN'),
    统计: {
      在售数: s.supply, 想要合计: s.sumWant, 平均每件想要: s.avgWant,
      价格中位: s.median, 最低: s.min, 最高: s.max, 参考面值中位: s.refFace,
      中位价与面值比: s.ratio ? Math.round(s.ratio * 100) / 100 : null,
      新发布或降价占比: Math.round(s.freshShare * 100) / 100,
      热度分: s.score, 热度档: s.band,
      分项: s.parts
    },
    我的票档: priceRows,
    热门商品: top
  });
}

module.exports = {
  ROOT, slug, getConfig, saveConfig, listKeywords, addKeyword, removeKeyword,
  computeStats, appendSample, trendOf, saveReport, reportPrompt,
  loadLatest(q) {
    const hist = readJSON(path.join(MARKET_DIR, slug(q) + '.json'), { samples: [] });
    return hist.samples[hist.samples.length - 1] || null;
  },
  loadHistory(q) {
    return readJSON(path.join(MARKET_DIR, slug(q) + '.json'), { samples: [] }).samples || [];
  }
};
