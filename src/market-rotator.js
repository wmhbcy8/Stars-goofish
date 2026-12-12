'use strict';

/**
 * 大盘采集调度器
 *
 * 核心思路：不翻页，切片。
 * 翻页是最容易被风控盯的动作；把一个大样本拆成多个「首屏」，
 * 合并去重后能覆盖 150–300 条，风险只有翻页的几分之一。
 *
 * 每个关键词切成 6 片：默认 / 低价 / 高价 / 三段价格带。
 * 调度器按「关键词轮转 + 切片轮转」推进，受四条约束：
 *   ① 每小时总片数上限（market.maxSlicesPerHour）
 *   ② 两次采集之间加随机抖动（market.sliceGapMs ± 40%）
 *   ③ 只在 market.dailyHours 指定的时段跑
 *   ④ 同一关键词两片之间至少间隔一片别家的
 */

const SLICES = [
  { key: 'default', label: '默认', opts: {} },
  { key: 'asc', label: '低价优先', opts: { sort: 'price_asc' } },
  { key: 'desc', label: '高价优先', opts: { sort: 'price_desc' } },
  { key: 'band1', label: '500 以下', opts: { maxPrice: 500 } },
  { key: 'band2', label: '500–1200', opts: { minPrice: 500, maxPrice: 1200 } },
  { key: 'band3', label: '1200 以上', opts: { minPrice: 1200 } },
];

const DEFAULT_STATE = {
  enabled: true,
  startedAt: 0,
  lastRunAt: 0,
  lastError: '',
  slices: {},      // kw → 已跑到第几片
  hours: {},       // 'YYYY-MM-DD-HH' → 片数
  keywords: {},    // kw → { lastAt, todayCount, day, lastCount, selfCount, p50, total }
};

function hourKey(ts = Date.now()) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}`;
}
function dayKey(ts = Date.now()) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function create({ scan, saveSample, getSetting, setSetting, listKeywords, listSelfItemIds, log = console.log }) {
  let timer = null;
  let running = false;
  let state = load();

  function load() {
    const raw = getSetting('market.rotator', null);
    let s = null;
    if (raw) {
      try { s = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (_) { s = null; }
    }
    return { ...structuredClone(DEFAULT_STATE), ...(s || {}) };
  }

  function save() {
    setSetting('market.rotator', state);
  }

  const gapMs = () => Math.max(3000, Number(getSetting('market.sliceGapMs', 12000)) || 12000);
  const hourlyCap = () => Math.max(1, Number(getSetting('market.maxSlicesPerHour', 6)) || 6);

  function hoursAllowed(ts = Date.now()) {
    const raw = String(getSetting('market.dailyHours', '9,13,19') || '');
    const list = raw.split(',').map(x => Number(String(x).trim())).filter(n => Number.isFinite(n) && n >= 0 && n <= 23);
    if (!list.length) return true;
    return list.includes(new Date(ts).getHours());
  }

  function todayCount() {
    const dk = dayKey();
    return Object.values(state.keywords || {}).reduce((n, k) => n + (k.day === dk ? k.todayCount || 0 : 0), 0);
  }

  /** 选出这一轮该采的关键词 + 切片 */
  function nextJob() {
    const kws = (listKeywords() || []).map(k => (typeof k === 'string' ? k : k.keyword)).filter(Boolean);
    if (!kws.length) return null;

    // 按「最久没采」排序，避免某个词被饿死
    const sorted = kws.sort((a, b) => (state.keywords[a]?.lastAt || 0) - (state.keywords[b]?.lastAt || 0));
    const kw = sorted[0];
    const idx = (state.slices[kw] || 0) % SLICES.length;
    const slice = SLICES[idx];
    return { keyword: kw, slice, sliceIndex: idx, total: SLICES.length };
  }

  async function runOnce(jobOverride = null) {
    if (running) return { ok: false, reason: '上一轮还没结束' };
    const job = jobOverride || nextJob();
    if (!job) return { ok: false, reason: '没有关键词，先在「大盘」里加一个' };

    const hk = hourKey();
    const usedThisHour = state.hours[hk] || 0;
    if (!jobOverride && usedThisHour >= hourlyCap()) {
      return { ok: false, reason: `本小时已采 ${usedThisHour} 片，达到上限 ${hourlyCap()}` };
    }

    running = true;
    try {
      const res = await scan(job.keyword, job.slice.opts || {});
      if (!res || res.error) throw new Error(res?.error || '采集无返回');

      const items = Array.isArray(res.items) ? res.items : [];
      const selfIds = typeof listSelfItemIds === 'function' ? listSelfItemIds() : [];
      const row = saveSample({
        keyword: job.keyword,
        items,
        selfItemIds: getSetting('market.excludeSelf', true) !== false ? selfIds : [],
      });

      const dk = dayKey();
      const prev = state.keywords[job.keyword] || {};
      state.keywords[job.keyword] = {
        lastAt: Date.now(),
        day: dk,
        todayCount: (prev.day === dk ? prev.todayCount || 0 : 0) + 1,
        lastCount: row.raw_count - row.self_cnt,
        selfCount: row.self_cnt,
        p50: Math.round(row.p50),
        total: (prev.total || 0) + (row.raw_count - row.self_cnt),
      };
      state.slices[job.keyword] = (job.sliceIndex + 1) % SLICES.length;
      state.hours[hk] = usedThisHour + 1;
      state.lastRunAt = Date.now();
      state.lastError = '';
      prune();
      save();
      log(`[market] ${job.keyword} · ${job.slice.label} → ${row.raw_count - row.self_cnt} 条（剔除自己 ${row.self_cnt}）`);
      return { ok: true, keyword: job.keyword, slice: job.slice.label, count: row.raw_count - row.self_cnt, self: row.self_cnt, p50: row.p50 };
    } catch (e) {
      state.lastError = e.message;
      state.lastRunAt = Date.now();
      save();
      log(`[market] 失败：${e.message}`);
      return { ok: false, reason: e.message };
    } finally {
      running = false;
    }
  }

  function prune() {
    // 只留最近 3 天的小时计数
    const keep = new Set();
    for (let i = 0; i < 72; i++) keep.add(hourKey(Date.now() - i * 3600000));
    for (const k of Object.keys(state.hours)) if (!keep.has(k)) delete state.hours[k];
  }

  function schedule() {
    clearTimeout(timer);
    if (!state.enabled || getSetting('market.enabled', true) === false) return;
    const base = gapMs();
    const jitter = base * (0.6 + Math.random() * 0.8); // ±40%
    timer = setTimeout(async () => {
      if (hoursAllowed()) await runOnce();
      schedule();
    }, jitter);
    if (timer.unref) timer.unref();
  }

  function start() {
    state.enabled = true;
    state.startedAt = state.startedAt || Date.now();
    save();
    schedule();
    return status();
  }

  function stop() {
    state.enabled = false;
    clearTimeout(timer);
    timer = null;
    save();
    return status();
  }

  function status() {
    const kws = (listKeywords() || []).map(k => (typeof k === 'string' ? k : k.keyword)).filter(Boolean);
    const dk = dayKey();
    return {
      enabled: !!state.enabled,
      running,
      lastRunAt: state.lastRunAt,
      lastError: state.lastError,
      hoursAllowed: hoursAllowed(),
      dailyHours: String(getSetting('market.dailyHours', '9,13,19')),
      hourlyCap: hourlyCap(),
      usedThisHour: state.hours[hourKey()] || 0,
      todaySlices: todayCount(),
      gapMs: gapMs(),
      slicesPerKeyword: SLICES.length,
      keywords: kws.map(kw => ({
        keyword: kw,
        inCycle: state.slices[kw] || 0,
        lastAt: state.keywords[kw]?.lastAt || 0,
        todayCount: state.keywords[kw]?.day === dk ? state.keywords[kw]?.todayCount || 0 : 0,
        lastCount: state.keywords[kw]?.lastCount || 0,
        p50: state.keywords[kw]?.p50 || 0,
      })),
      slicePlan: SLICES.map(s => s.label),
    };
  }

  return { start, stop, runOnce, status, nextJob, SLICES };
}

module.exports = { create, SLICES };
