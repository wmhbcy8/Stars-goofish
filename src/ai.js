'use strict';

/**
 * AI 客服 —— 报价型接待
 *
 * 业务口径（用户确认）：
 *   · 链接是低价引流，客户问什么价，直接报该票档的「底价」，不做议价阶梯
 *   · AI 的任务只有三步：认出是哪场哪档 → 查出底价 → 报给客户 + 捎一句家常
 *   · 出票/发货一律人工（大麦票夹截图 + 手机发货），系统不碰交付
 *
 * 铁律：价格永远来自数据库，模型只负责把这句话说得像人。
 */

const catalog = require('./catalog');
const setting = require('./setting');

const INTENTS = [
  'greet', 'stock', 'quote', 'chat', 'bargain', 'ship', 'how_to_buy',
  'aftersale', 'complaint', 'unknown',
];

const fmt = n => {
  const v = Number(n) || 0;
  return Number.isInteger(v) ? String(v) : v.toFixed(0);
};

/* ───────────────────────── 意图 ───────────────────────── */

function guessIntent(text) {
  const t = String(text || '');
  if (/退款|退货|投诉|骗子|曝光|举报|消协/.test(t)) return 'complaint';
  if (/售后|退了|坏了|进不去|验不过/.test(t)) return 'aftersale';
  if (/怎么拍|怎么买|下单|怎么付|链接在哪|拍下/.test(t)) return 'how_to_buy';
  if (/发货|几天|多久|什么时候发|多久能到/.test(t)) return 'ship';
  if (/还有吗|有票吗|还有票|库存|几张|余票/.test(t)) return 'stock';
  // 压价 ≠ 问价：「什么价」是正常询价，「便宜点」才是压价
  if (/便宜|少点|少一点|优惠|能刀|刀一下|最低多少|最低价|底价|打个折|打折|再少/.test(t)) return 'bargain';
  if (/多少钱|什么价|价格|怎么卖|几多钱|多钱|报价|一张多少/.test(t)) return 'quote';
  if (/^(在吗|你好|您好|哈喽|hi|hello|在不在|在么)/i.test(t.trim())) return 'greet';
  if (/座|位置|前排|内场|看台|连座|视野/.test(t)) return 'chat';
  if (t.length <= 6) return 'chat';
  return 'unknown';
}

/* ───────────────────────── 文案拼装 ───────────────────────── */

function sessionLabel(session) {
  if (!session) return '';
  const ev = session.event || {};
  const bits = [ev.name || ev.artist, session.city, (session.date || '').replace(/-/g, '.')]
    .filter(Boolean);
  return bits.join(' ') || session.id;
}

function pickHook(list, seed) {
  const arr = Array.isArray(list) ? list.filter(Boolean) : [];
  if (!arr.length) return '';
  const i = Math.abs(hash(String(seed || ''))) % arr.length;
  return arr[i];
}

function hash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h;
}

/**
 * 报价文案：底价 + 票档 + 场次，尾缀一句家常/追问
 */
function composeQuote({ session, tier, qty, seed }) {
  const tpl = setting.get('ai.quoteTemplate');
  const hooks = setting.get('ai.chatHooks');
  const stockLeft = tier ? tier.stock_left : 0;
  let qtyHint = '';
  if (tier) {
    if (stockLeft <= 0) qtyHint = '这场这个档暂时没票了，别的档我帮您看看。';
    else if (stockLeft <= 3) qtyHint = `就剩 ${stockLeft} 张了，要的话尽快跟我说。`;
    else if (qty > 1) qtyHint = `${qty} 张没问题，连座我给您备注。`;
    else qtyHint = '';
  }
  let text = String(tpl || '')
    .replace('{session}', sessionLabel(session))
    .replace('{tier}', tier ? tier.name : '')
    .replace('{price}', tier ? fmt(tier.price_low) : '')
    .replace('{face}', tier ? fmt(tier.face) : '')
    .replace('{qtyHint}', qtyHint)
    .replace(/\n{2,}/g, '\n')
    .trim();
  if (tier && tier.price_note) text += `（${tier.price_note}）`;
  const hook = pickHook(hooks, seed || (session && session.id) || '');
  if (hook) text += '\n' + hook;
  return text;
}

/** 多个票档时列出来，让客户自己挑 */
function composeTierList({ session, tiers }) {
  const lines = (tiers || [])
    .filter(t => t.price_low > 0)
    .sort((a, b) => b.face - a.face)
    .map(t => `${t.name}：${fmt(t.price_low)}${t.stock_left <= 0 ? '（暂时没票）' : ''}`);
  if (!lines.length) return '';
  const hooks = setting.get('ai.chatHooks');
  const hook = pickHook(hooks, (session && session.id) || '');
  return `${sessionLabel(session)}这边有这几个档：\n${lines.join('\n')}\n您要哪个？${hook ? '\n' + hook : ''}`;
}

/* ───────────────────────── 红线 ───────────────────────── */

function hitRedline(text) {
  const list = setting.get('ai.redline') || [];
  const t = String(text || '');
  return (Array.isArray(list) ? list : []).filter(w => w && t.includes(w));
}

/**
 * 报价越界不是"底线"，而是"说错价"：出现的金额必须能对上某个票档。
 *
 * 先把日期、年份、张数这类"长得像价但不是价"的数字剥掉，
 * 否则「2026.12.20 的 1180 一张」会因为年份 2026 被误判成报错价。
 */
function checkPriceConsistency(reply, allowedPrices) {
  const strip = String(reply || '')
    .replace(/\d{4}\s*[.\-/年]\s*\d{1,2}\s*[.\-/月]\s*\d{1,2}\s*日?/g, ' ') // 2026.12.20
    .replace(/\b(19|20)\d{2}\b/g, ' ')                                        // 年份
    .replace(/\d{1,2}\s*[.\-/月]\s*\d{1,2}\s*日?/g, ' ')                      // 12.20
    .replace(/\d+\s*(张|人|个|位|天|小时|分钟|点|折|%|％)/g, ' ');            // 数量/折扣

  const nums = (strip.match(/\d{2,6}(\.\d+)?/g) || []).map(Number).filter(n => n >= 50);
  if (!nums.length) return null;

  const allowed = new Set((allowedPrices || []).map(v => Number(v)).filter(Boolean));
  const bad = nums.filter(n => {
    if (allowed.has(n)) return false;
    for (const a of allowed) if (Math.abs(a - n) <= 5) return false; // 取整误差
    return true;
  });

  const suspicious = bad.filter(n => n >= 100 && n <= 99999);
  if (!suspicious.length) return null;
  return { level: 'high', reason: `出现未登记的金额 ${suspicious.join('/')}`, values: suspicious };
}

/* ───────────────────────── 大模型（只做润色/闲聊） ───────────────────────── */

async function callLLM({ text, history, ctx, draft, session, tiers, persona }) {
  const apiKey = setting.get('ai.apiKey');
  const baseURL = String(setting.get('ai.baseUrl') || '').replace(/\/$/, '');
  const model = setting.get('ai.model');
  if (!apiKey || !baseURL) return null;

  const priceTable = (tiers || []).map(t => ({ name: t.name, face: t.face, price_low: t.price_low, stock: t.stock_left }));
  const sys = [
    persona || '',
    '',
    '【硬性规则】',
    '1) 只能报 price_table 里 price_low 的数字，一个字都不能改、不能算、不能打折。',
    '2) 客户问的票档不在 price_table 里，就说"这个档我确认一下"，不要编。',
    '3) 不说折扣（几折），只说金额；不承诺座位号；不承诺"保证有票"；不留微信手机号。',
    '4) 客户压价：直接说"这已经是实价了"，不还价、不松口。',
    '5) 一次回复不超过 2 句，口语，短句，不堆感叹号。',
    '6) 客户没说清场次，就问清是哪一场，不要猜。',
    '',
    '只输出 JSON：{"reply":"...","intent":"' + INTENTS.join('|') + '","confidence":0~1}',
  ].join('\n');

  const user = JSON.stringify({
    客户原话: text,
    系统草稿: draft || '',
    当前场次: session ? sessionLabel(session) : '',
    price_table: priceTable,
    最近对话: (history || []).slice(-6).map(m => ({ role: m.role || m.from, text: (m.text || m.content || '').slice(0, 120) })),
    context: ctx || {},
  });

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const res = await fetch(`${baseURL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        temperature: Number(setting.get('ai.temperature')) || 0.6,
        max_tokens: Number(setting.get('ai.maxTokens')) || 400,
        response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: sys }, { role: 'user', content: user }],
      }),
      signal: ctrl.signal,
    }).finally(() => clearTimeout(timer));
    if (!res.ok) throw new Error(`LLM ${res.status}`);
    const data = await res.json();
    const raw = data.choices?.[0]?.message?.content;
    const out = JSON.parse(raw);
    return {
      reply: String(out.reply || '').slice(0, 400),
      intent: INTENTS.includes(out.intent) ? out.intent : 'chat',
      confidence: Math.max(0, Math.min(1, Number(out.confidence) || 0.6)),
    };
  } catch (e) {
    clearTimeout(timer);
    return null;
  }
}

/* ───────────────────────── 主流程 ───────────────────────── */

/**
 * @param {object} p
 * @param {string} p.text    客户原话
 * @param {string} [p.itemId] 当前会话所在链接
 * @param {string} [p.buyerId]
 * @param {Array}  [p.history]
 * @param {object} [p.ctx]
 */
async function suggest({ text, itemId = '', buyerId = '', history = [], ctx = {} }) {
  const intent = guessIntent(text);
  const qtyMatch = String(text || '').match(/(\d{1,3})\s*张/);
  const qty = qtyMatch ? Number(qtyMatch[1]) : 0;

  const resolved = catalog.resolveQuote(text, { itemId, sessionHint: ctx.sessionId || '' });
  const session = resolved.ok ? resolved.session : null;
  const tiers = resolved.ok ? resolved.tiers : [];
  const tier = resolved.ok ? resolved.tier : null;

  let reply = '';
  let source = 'rule';
  let quote = null;
  const allowedPrices = tiers.flatMap(t => [t.price_low, t.face]).filter(Boolean);

  if (resolved.reason === 'no_catalog' || resolved.reason === 'no_session') {
    const clarify = pickHook(setting.get('ai.clarifyHooks'), text);
    reply = clarify || '您说的是哪一场？我这边好几场，怕给您报错。';
    source = 'clarify';
  } else if (!session) {
    reply = pickHook(setting.get('ai.clarifyHooks'), text) || '您说的是哪一场？';
    source = 'clarify';
  } else if (intent === 'greet') {
    reply = '在的，您说。' + (tier ? `\n${tier.name}这边 ${fmt(tier.price_low)} 一张。` : '');
    if (tier) quote = { tier: tier.name, face: tier.face, price: tier.price_low };
    source = 'rule';
  } else if (intent === 'complaint' || intent === 'aftersale') {
    reply = '这个我马上给您查，稍等一下。';
    source = 'handoff_draft';
  } else if (['quote', 'bargain', 'stock'].includes(intent)) {
    if (tier) {
      reply = composeQuote({ session, tier, qty, seed: `${buyerId}|${session.id}|${tier.id}` });
      quote = { tier: tier.name, face: tier.face, price: tier.price_low };
      source = 'rule';
      catalog.rememberInquiry(buyerId, session.id, tier.id, tier.price_low);
    } else if (tiers.length) {
      reply = composeTierList({ session, tiers });
      source = 'tier_list';
    } else {
      reply = '这场暂时没票，您要哪个城市的？我帮您看看别的。';
      source = 'rule';
    }
  } else if (intent === 'how_to_buy') {
    reply = '拍下就行，我给您安排出票。' + (tier ? `\n${tier.name} ${fmt(tier.price_low)} 一张。` : '');
    source = 'rule';
  } else if (intent === 'ship') {
    reply = '付款后我这边安排出票，票夹里绑好后把截图发您手机，您到场刷码进。';
    source = 'rule';
  } else {
    // chat / unknown：先给具体信息，再让模型润色
    if (tier) {
      reply = composeQuote({ session, tier, qty, seed: `${buyerId}|${tier.id}` });
      quote = { tier: tier.name, face: tier.face, price: tier.price_low };
    } else if (tiers.length) {
      reply = composeTierList({ session, tiers });
    } else {
      reply = '您具体想问哪一场？我给您查。';
    }
    source = 'rule';
  }

  // 模型润色（有 key 才走），失败一律退回规则文案
  if (setting.get('ai.enabled') && setting.get('ai.apiKey')) {
    const polished = await callLLM({
      text, history, ctx, draft: reply, session, tiers,
      persona: setting.get('ai.persona'),
    });
    if (polished && polished.reply) {
      const bad = checkPriceConsistency(polished.reply, allowedPrices);
      // 模型改写出现未登记金额 → 丢弃改写，用规则文案（规则文案的数字一定是对的）
      if (!bad) {
        reply = polished.reply;
        source = 'llm';
      }
    }
  }

  // 红线（对最终文案做最后一道检查）
  const red = hitRedline(reply);
  if (red.length) {
    return {
      reply: '', intent, confidence: 0, risk: 'high', source: 'redline',
      redline: red, session, tiers, quote: null,
      note: `命中红线词：${red.join('/')}`,
    };
  }

  const priceIssue = checkPriceConsistency(reply, allowedPrices);
  const dec = decide({
    intent,
    confidence: resolved.ok ? Math.max(0.6, resolved.confidence?.session || 0.6) : 0.3,
    risk: priceIssue ? 'high' : intent === 'complaint' ? 'high' : 'low',
    source,
  });

  return {
    reply,
    intent,
    confidence: resolved.ok ? Math.max(0.6, resolved.confidence?.session || 0.6) : 0.3,
    risk: priceIssue ? 'high' : 'low',
    source,
    session: session ? { id: session.id, label: sessionLabel(session), date: session.date, city: session.city } : null,
    tiers: tiers.map(t => ({ id: t.id, name: t.name, face: t.face, price: t.price_low, stock: t.stock_left })),
    quote,
    priceIssue: priceIssue || null,
    decision: dec.mode,
    note: dec.note,
  };
}

/**
 * 三档决策：auto 直接发 / draft 出草稿 / handoff 转人工
 */
function decide({ intent, confidence = 0.6, risk = 'low', source = 'rule' }) {
  const map = setting.get('ai.tiers') || {};
  let mode = (map && map[intent]) || 'draft';
  let note = '';

  if (risk === 'high') { mode = 'handoff'; note = '高风险内容，转人工'; }
  else if (source === 'redline') { mode = 'handoff'; note = '命中红线'; }
  else if (source === 'clarify') { mode = 'auto'; note = '向客户追问场次'; }
  else if (confidence < 0.4 && mode === 'auto') { mode = 'draft'; note = '置信度低，转为草稿'; }

  return { mode, note };
}

module.exports = { suggest, decide, guessIntent, composeQuote, composeTierList, hitRedline, checkPriceConsistency, sessionLabel, INTENTS };
