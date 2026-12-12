'use strict';

/**
 * 场次 / 票档识别（确定性优先，模型只做最后一步选择题）
 *
 * 顺序：别名精确匹配 → 拼音首字母 → 日期/城市/面值组合打分 → 候选集交给模型
 * 90% 的识别问题在这里解决，而不是在 prompt 里。
 */

const norm = s =>
  String(s || '')
    .toLowerCase()
    .replace(/[\uff01-\uff5e]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[\s·・,，。!！?？~、|/\\_\-—()（）【】\[\]"'“”]/g, '');

const pinyin = s =>
  String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

function extractDates(text) {
  const out = [];
  const t = String(text || '');
  // 12.20 / 12-20 / 12月20日
  let m;
  const re1 = /(\d{1,2})\s*[.\-/月]\s*(\d{1,2})/g;
  while ((m = re1.exec(t))) out.push(`${Number(m[1])}-${Number(m[2])}`);
  // 1220
  const re2 = /\b(\d{2})(\d{2})\b/g;
  while ((m = re2.exec(t))) {
    const mm = Number(m[1]);
    const dd = Number(m[2]);
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) out.push(`${mm}-${dd}`);
  }
  return [...new Set(out)];
}

function sessionDateKey(s) {
  const m = String(s || '').match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  return m ? `${Number(m[2])}-${Number(m[3])}` : '';
}

function tokens(row) {
  const ev = row.event || {};
  const list = [
    row.city,
    row.venue,
    ev.name,
    ev.artist,
    ev.tour,
    ...(safeArr(ev.aliases)),
    ...(safeArr(row.aliases)),
  ];
  return [...new Set(list.map(norm).filter(Boolean))];
}

function safeArr(v) {
  if (Array.isArray(v)) return v;
  try {
    const p = JSON.parse(v || '[]');
    return Array.isArray(p) ? p : [];
  } catch (_) {
    return [];
  }
}

/**
 * @param {string} text      客户原话
 * @param {Array}  sessions  [{id, city, venue, date, aliases, event:{name,artist,tour,aliases}}]
 * @param {object} [opts]    { anchorSessionId, tiersOf: fn(sessionId)=>tiers }
 */
function matchSession(text, sessions = [], opts = {}) {
  const q = norm(text);
  const qp = pinyin(text);
  const qd = extractDates(text);
  if (!q) return { sessionId: '', confidence: 0, reason: 'empty' };

  const scored = sessions.map(s => {
    let score = 0;
    const hits = [];
    const toks = tokens(s);
    for (const t of toks) {
      if (t.length >= 2 && q.includes(t)) { score += t.length >= 4 ? 4 : 3; hits.push(t); }
      else if (t.length >= 3 && qp.includes(pinyin(t))) { score += 2; hits.push(`${t}(py)`); }
    }
    const dk = sessionDateKey(s.date);
    if (dk && qd.includes(dk)) { score += 5; hits.push(`date:${dk}`); }
    if (opts.anchorSessionId && s.id === opts.anchorSessionId) { score += 2.5; hits.push('anchor'); }
    return { id: s.id, score, hits, session: s };
  }).sort((a, b) => b.score - a.score);

  const top = scored[0];
  if (!top || top.score <= 0) {
    return { sessionId: '', confidence: 0, reason: 'no_alias_hit', alternatives: [] };
  }
  const second = scored[1];
  // 只有一个候选命中的场景，置信度天然更高
  const margin = second ? top.score - second.score : top.score;
  let conf = Math.min(0.98, 0.45 + top.score * 0.05 + margin * 0.03);
  if (top.score < 3) conf = Math.min(conf, 0.55);
  return {
    sessionId: top.id,
    confidence: Number(conf.toFixed(2)),
    reason: top.hits.slice(0, 4).join(' + '),
    alternatives: scored.slice(1, 4).filter(x => x.score > 0).map(x => ({ id: x.id, score: x.score })),
  };
}

/** 票档识别：面值数字优先，其次区域词（内场/看台/A 区） */
function matchTier(text, tiers = []) {
  const q = norm(text);
  const nums = (String(text || '').match(/\d{3,5}/g) || []).map(Number);
  const scored = tiers.map(t => {
    let score = 0;
    const hits = [];
    if (t.face && nums.includes(Number(t.face))) { score += 6; hits.push(`face:${t.face}`); }
    const names = [...new Set([t.name, t.area, ...safeArr(t.aliases)].map(norm).filter(Boolean))];
    for (const n of names) {
      if (n.length >= 2 && q.includes(n)) { score += 3; hits.push(n); }
    }
    return { id: t.id, tier: t, score, hits };
  }).sort((a, b) => b.score - a.score);

  const top = scored[0];
  if (!top || top.score <= 0) return { tierId: '', confidence: 0, alternatives: [] };
  const second = scored[1];
  const margin = second ? top.score - second.score : top.score;
  return {
    tierId: top.id,
    confidence: Number(Math.min(0.97, 0.4 + top.score * 0.06 + margin * 0.04).toFixed(2)),
    reason: top.hits.join(' + '),
    alternatives: scored.slice(1, 3).filter(x => x.score > 0).map(x => ({ id: x.id, score: x.score })),
  };
}

/** 给模型看的候选集：用 listing 做锚点，只扩展一圈，控制在 8-15 条 */
function buildCandidateBlock(sessions = [], tiersBySession = new Map(), limit = 12) {
  const lines = [];
  for (const s of sessions.slice(0, limit)) {
    const ev = s.event || {};
    lines.push(
      `${s.id} ${ev.name || ev.artist || ''} · ${s.city} · ${s.date} ${s.time || ''} · ${s.venue || ''} · 别名:${safeArr(ev.aliases).concat(safeArr(s.aliases)).slice(0, 5).join('/') || '-'}`
    );
    const tiers = tiersBySession.get(s.id) || [];
    for (const t of tiers) {
      const stock = t.stock_left != null ? t.stock_left : '';
      lines.push(`  ${t.id} ${t.name} 面值${t.face || '-'} ${stock !== '' ? `可售${stock}张` : ''}`.trimEnd());
    }
  }
  return lines.join('\n');
}

module.exports = { matchSession, matchTier, buildCandidateBlock, extractDates, norm, safeArr };
