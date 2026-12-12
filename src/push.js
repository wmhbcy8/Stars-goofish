'use strict';

/**
 * 企业微信群机器人推送
 *
 * 为什么是企微：iOS 的 Web Push 在国内基本不可用，PWA 通知靠不住。
 * 企微机器人在微信/企微里都能实时弹，是目前唯一可靠的"叫人"通道。
 *
 * 只在"人必须动手"的时候发：
 *   待确认草稿 / 转人工 / 号掉线 / 该改价
 */

const LIMIT = 3800; // 企微 markdown 有长度上限，留余量

function truncate(s, n = 300) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

const COLOR = { info: 'info', warn: 'warning', bad: 'warning', good: 'info' };

/**
 * @param {object} p
 * @param {string} p.webhookKey 企微机器人 key（只 key，不含 URL）
 * @param {string} p.kind       draft | handoff | relogin | reprice | market | info
 * @param {string} p.title
 * @param {string} p.body
 * @param {Array}  [p.fields]   [{k,v}]
 * @param {string} [p.link]
 * @param {function} [p.fetchImpl]
 */
async function push({ webhookKey, kind = 'info', title, body = '', fields = [], link = '', fetchImpl = fetch }) {
  if (!webhookKey) return { ok: false, reason: '未配置企微机器人 key' };
  const url = `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${encodeURIComponent(webhookKey)}`;

  const lines = [`**${truncate(title, 120)}**`];
  if (body) lines.push(`> ${truncate(body, 400)}`);
  for (const f of fields.slice(0, 6)) {
    if (f && f.v !== undefined && f.v !== null && f.v !== '') lines.push(`> ${f.k}：${truncate(f.v, 120)}`);
  }
  if (link) lines.push(`[打开处理](${link})`);

  const content = lines.join('\n').slice(0, LIMIT);

  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ msgtype: 'markdown', markdown: { content } }),
    });
    const data = await res.json().catch(() => ({}));
    if (data.errcode === 0) return { ok: true };
    return { ok: false, reason: data.errmsg || `HTTP ${res.status}`, errcode: data.errcode };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}

/** 各类待办的消息模板 */
const TEMPLATES = {
  draft: ({ title, nick, account, text, decision }) => ({
    kind: 'draft',
    title: `待确认：${nick || '客户'} 的回复`,
    body: truncate(text, 300),
    fields: [
      { k: '账号', v: account },
      { k: '判定', v: decision || 'draft' },
    ],
  }),
  handoff: ({ title, nick, account, text }) => ({
    kind: 'handoff',
    title: `转人工：${nick || '客户'}`,
    body: truncate(text, 300),
    fields: [{ k: '账号', v: account }],
  }),
  relogin: ({ account, detail }) => ({
    kind: 'relogin',
    title: `账号需要重新登录：${account}`,
    body: detail || '登录态可能已失效，请扫码。',
    fields: [],
  }),
  reprice: ({ title, from, to }) => ({
    kind: 'reprice',
    title: `待改价：${title}`,
    body: `链接价 ${from} 应改为 ${to}，请在闲鱼 App 手动修改。`,
    fields: [],
  }),
  market: ({ title, detail }) => ({
    kind: 'market',
    title: `采集异常：${title}`,
    body: detail || '',
    fields: [],
  }),
};

module.exports = { push, TEMPLATES, truncate, COLOR };
