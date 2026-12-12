'use strict';
/**
 * 闲鱼客服台 ↔ AI8 Work 本地桥
 *
 * 只监听 127.0.0.1，必须带 token；不含任何业务逻辑，全部复用客服台已有能力。
 * 目的：让 AI8 能以 MCP / HTTP 方式读取会话、发送消息、生成草稿、切换“单写者”。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const DEFAULT_PORT = 17890;

function loadToken(configDir) {
  const file = path.join(configDir, 'bridge.json');
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (raw && typeof raw.token === 'string' && raw.token.length >= 16) return { cfg: raw, file };
  } catch (e) {}
  const cfg = { token: crypto.randomBytes(24).toString('hex'), owner: 'desk', port: DEFAULT_PORT, createdAt: new Date().toISOString() };
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  return { cfg, file };
}

function saveToken(file, cfg) {
  try { fs.writeFileSync(file, JSON.stringify(cfg, null, 2), { mode: 0o600 }); } catch (e) {}
}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('body_too_large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(new Error('invalid_json')); }
    });
    req.on('error', reject);
  });
}

/**
 * @param {object} ctx
 * @param {object} ctx.store       src/store.js 导出的对象
 * @param {Map}    ctx.views       accountId -> BrowserWindow
 * @param {Map}    ctx.runtime     accountId -> { online, ... }
 * @param {function} ctx.readThread (accountId, nick) => Promise<{ok, thread, reason}>
 * @param {object} ctx.memory      src/memory.js（用于记录样本）
 * @param {object} ctx.ai          src/ai.js（suggest / decide）
 * @param {object} ctx.AUTO        自动回复引擎状态
 * @param {object} ctx.configDir   ~/XianyuDesk/config
 * @param {object} ctx.dataDir     ~/XianyuDesk/data
 * @param {function} ctx.broadcast (?force)
 */
function start(ctx) {
  const { cfg, file } = loadToken(ctx.configDir);
  const port = Number(process.env.DESK_BRIDGE_PORT || cfg.port || DEFAULT_PORT);
  let owner = cfg.owner === 'ai8' ? 'ai8' : 'desk';

  const suppressAuto = () => owner === 'ai8';

  // 发送结果等待表：key -> { resolve, timer }
  const pendingSends = new Map();
  const awaitSent = (key, ms) => new Promise((resolve) => {
    if (!key) return resolve(null);
    const timer = setTimeout(() => { pendingSends.delete(key); resolve({ ok: false, reason: 'timeout' }); }, ms);
    pendingSends.set(key, { resolve, timer });
  });
  const onSent = (accId, request, result) => {
    const key = request && request.key;
    if (!key) return;
    const hit = pendingSends.get(key);
    if (!hit) return;
    clearTimeout(hit.timer);
    pendingSends.delete(key);
    hit.resolve(result || { ok: false, reason: 'no_result' });
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const token = req.headers['x-bridge-token'] || url.searchParams.get('token');

    if (url.pathname === '/health') {
      return json(res, 200, {
        ok: true,
        owner,
        port,
        accounts: ctx.store.listAccounts().length,
        open: [...ctx.views.keys()],
        time: new Date().toISOString(),
      });
    }

    if (token !== cfg.token) return json(res, 401, { ok: false, error: 'unauthorized' });

    try {
      // ---------- 账号 ----------
      if (req.method === 'GET' && url.pathname === '/accounts') {
        return json(res, 200, {
          ok: true,
          owner,
          accounts: ctx.store.listAccounts(),
          runtime: Object.fromEntries(ctx.runtime),
          open: [...ctx.views.keys()],
        });
      }

      // ---------- 收件箱 ----------
      if (req.method === 'GET' && url.pathname === '/inbox') {
        const limit = Math.min(Number(url.searchParams.get('limit') || 200), 1000);
        const onlyUnread = url.searchParams.get('unread') === '1';
        const account = url.searchParams.get('account');
        let list = ctx.store.listInbox();
        if (onlyUnread) list = list.filter((x) => x && x.unread);
        const accOf = (x) => (x && (x.accId || x.accountId)) || '';
        if (account) list = list.filter((x) => accOf(x) === account);
        return json(res, 200, { ok: true, total: list.length, inbox: list.slice(0, limit) });
      }

      // ---------- 会话消息 ----------
      if (req.method === 'GET' && url.pathname === '/thread') {
        const accountId = url.searchParams.get('accountId');
        const nick = url.searchParams.get('nick');
        if (!accountId || !nick) return json(res, 400, { ok: false, error: 'accountId_and_nick_required' });
        const r = await ctx.readThread(accountId, nick);
        const thread = Array.isArray(r && r.thread) ? r.thread : [];
        const blank = thread.length === 0 || thread.every((m) => /尚未选择|暂无消息|还没有/.test(String((m && m.text) || '')));
        return json(res, 200, Object.assign({}, r, { convNotFound: !!blank, thread }));
      }

      // ---------- DOM 侦察（只读） ----------
      if (req.method === 'GET' && url.pathname === '/probe') {
        const accountId = url.searchParams.get('accountId') || [...ctx.views.keys()][0];
        const v = ctx.views.get(accountId);
        if (!v || v.webContents.isDestroyed()) return json(res, 200, { ok: false, reason: 'window_not_open' });
        const code = '(() => {' +
          'const cnt = new Map();' +
          'document.querySelectorAll("*").forEach(el => {' +
          '  const c = (el.className && typeof el.className === "string") ? el.className : "";' +
          '  c.split(/\\s+/).filter(Boolean).forEach(n => cnt.set(n, (cnt.get(n) || 0) + 1));' +
          '});' +
          'const top = [...cnt.entries()].filter(e => /item|conv|session|chat|msg|list|contact/i.test(e[0]))' +
          '  .sort((a,b) => b[1] - a[1]).slice(0, 40);' +
          'const inputs = [...document.querySelectorAll("input,textarea,[contenteditable=true]")]' +
          '  .map(el => ({tag: el.tagName, ph: el.getAttribute("placeholder") || el.getAttribute("data-placeholder") || "",' +
          '    cls: (typeof el.className === "string" ? el.className : "").slice(0, 60)})).slice(0, 10);' +
          'const lists = [...document.querySelectorAll("[role=list],[class*=list],[class*=conv],[class*=contact],[class*=session]")]' +
          '  .slice(0, 12).map(el => ({cls: (typeof el.className === "string" ? el.className : "").slice(0, 90), n: el.children.length,' +
          '    sample: [...el.children].slice(0, 4).map(c => (c.innerText || "").replace(/\\s+/g, " ").slice(0, 70))}));' +
          'const items = [...document.querySelectorAll("[class*=conversation-item]")].map((el, i) => {' +
          '  const lines = (el.innerText || el.textContent || "").split("\\n").map(s => s.trim()).filter(Boolean);' +
          '  const attrs = {};' +
          '  for (const a of el.attributes) attrs[a.name] = String(a.value).slice(0, 60);' +
          '  return {i, cls: String(el.className || "").slice(0, 40), lines: lines.slice(0, 6), first: lines[0] || "",' +
          '    alt: [...el.querySelectorAll("[alt],[title]")].map(x => (x.getAttribute("alt") || x.getAttribute("title") || "").slice(0, 30)).slice(0, 4),' +
          '    attrs, html: (el.outerHTML || "").slice(0, 400)};' +
          '});' +
          'return {url: location.href, title: document.title, textLen: (document.body.innerText || "").length, top, inputs, lists, items};' +
          '})()';
        const probe = await v.webContents.executeJavaScript(code, true);
        return json(res, 200, { ok: true, accountId, probe });
      }

      // ---------- 调试用：在某账号窗口里执行任意 JS（仅本机+token） ----------
      if (req.method === 'POST' && url.pathname === '/eval') {
        const body = await readBody(req);
        const accountId = body.accountId || url.searchParams.get('accountId');
        const v = ctx.views.get(accountId);
        if (!v || v.webContents.isDestroyed()) return json(res, 200, { ok: false, reason: 'window_not_open' });
        try {
          const out = await v.webContents.executeJavaScript(String(body.code || 'null'), true);
          return json(res, 200, { ok: true, accountId, result: out === undefined ? null : out });
        } catch (e) {
          return json(res, 200, { ok: false, reason: 'eval_failed', error: e.message });
        }
      }

      // ---------- 只读结构探查：找“这个会话属于哪个商品链接” ----------
      if (req.method === 'GET' && url.pathname === '/inspect') {
        const accountId = url.searchParams.get('accountId');
        const v = ctx.views.get(accountId);
        if (!v || v.webContents.isDestroyed()) return json(res, 200, { ok: false, reason: 'window_not_open' });
        const code = '(() => {' +
          'const pane = (() => {' +
          '  const list = document.querySelector("[class*=conv-list-container]");' +
          '  const c = list ? list.closest("[class*=chat-container]") : document.querySelector("[class*=chat-container]");' +
          '  if (!c) return document.body;' +
          '  const kids = [...c.children];' +
          '  return kids.length > 1 ? kids[kids.length - 1] : c;' +
          '})();' +
          'const lines = (pane.innerText || "").split("\\n").map(s => s.trim()).filter(Boolean);' +
          'const anchors = [...pane.querySelectorAll("a[href]")].slice(0, 30).map(a => ({' +
          '  href: String(a.getAttribute("href") || "").slice(0, 200), text: (a.innerText || "").replace(/\\s+/g, " ").slice(0, 80)}));' +
          'const cards = [...pane.querySelectorAll("[class*=card],[class*=item],[class*=product],[class*=goods],[class*=trade]")]' +
          '  .filter(el => el.offsetParent !== null).slice(0, 12).map(el => ({' +
          '    cls: String(el.className || "").slice(0, 60),' +
          '    text: (el.innerText || "").replace(/\\s+/g, " ").slice(0, 160),' +
          '    href: (el.querySelector("a[href]") || {}).href || "",' +
          '    attrs: Object.fromEntries([...el.attributes].filter(a => /data|id/i.test(a.name)).slice(0, 6).map(a => [a.name, String(a.value).slice(0, 80)]))' +
          '  }));' +
          'const imgs = [...pane.querySelectorAll("img")].slice(0, 8).map(i => ({' +
          '  src: String(i.getAttribute("src") || "").slice(0, 160), alt: i.getAttribute("alt") || "",' +
          '  w: Math.round(i.getBoundingClientRect().width)}));' +
          'const header = pane ? (pane.innerText || "").split("\\n").slice(0, 12) : [];' +
          'return {url: location.href, bodyText: (document.body.innerText || "").replace(/\\s+/g, " ").slice(0, 400),' +
          '  lines: lines.slice(0, 16), anchors, cards, imgs, header};' +
          '})()';
        const data = await v.webContents.executeJavaScript(code, true);
        return json(res, 200, { ok: true, accountId, data });
      }

      // ---------- 刷新某个账号窗口（登录墙卡住 / 页面白屏时用） ----------
      if (req.method === 'GET' && url.pathname === '/reload') {
        const accountId = url.searchParams.get('accountId');
        const v = ctx.views.get(accountId);
        if (!v || v.webContents.isDestroyed()) return json(res, 200, { ok: false, reason: 'window_not_open' });
        const target = url.searchParams.get('url');
        try {
          if (target && /^https?:\/\//i.test(target)) await v.webContents.loadURL(target);
          else v.webContents.reload();
          return json(res, 200, { ok: true, accountId, reloaded: true, url: v.webContents.getURL() });
        } catch (e) {
          return json(res, 200, { ok: false, reason: 'reload_failed', error: e.message });
        }
      }

      // ---------- 点击第 N 个会话（用于校准 DOM） ----------
      if (req.method === 'GET' && url.pathname === '/click') {
        const accountId = url.searchParams.get('accountId');
        const idx = Number(url.searchParams.get('index') || 0);
        const v = ctx.views.get(accountId);
        if (!v || v.webContents.isDestroyed()) return json(res, 200, { ok: false, reason: 'window_not_open' });
        const clickCode = '(() => {' +
          'const items = [...document.querySelectorAll("[class*=conversation-item]")];' +
          'if (!items[' + idx + ']) return {ok: false, reason: "no_item", count: items.length};' +
          'items[' + idx + '].scrollIntoView({block: "center"});' +
          'items[' + idx + '].click();' +
          'return {ok: true, count: items.length, clicked: (items[' + idx + '].innerText || "").split("\\n")[0]};' +
          '})()';
        const clicked = await v.webContents.executeJavaScript(clickCode, true);
        await new Promise((r) => setTimeout(r, 1500));
        const paneCode = '(() => {' +
          'const inputs = [...document.querySelectorAll("textarea,[contenteditable=true],input[type=text]")]' +
          '  .map(el => ({tag: el.tagName, ph: el.getAttribute("placeholder") || "", vis: el.offsetParent !== null,' +
          '    cls: (typeof el.className === "string" ? el.className : "").slice(0, 50)}));' +
          'const list = document.querySelector("[class*=conv-list-container]");' +
          'const container = list ? list.closest("[class*=chat-container]") : document.querySelector("[class*=chat-container]");' +
          'const kids = container ? [...container.children] : [];' +
          'const pane = kids.length > 1 ? kids[kids.length - 1] : null;' +
          'const lines = pane ? (pane.innerText || "").split("\\n").map(s => s.trim()).filter(Boolean).slice(0, 25) : [];' +
          'const msgCls = pane ? [...new Set([...pane.querySelectorAll("[class*=message],[class*=bubble],[class*=msg]")]' +
          '  .map(el => String(el.className || "").split(" ")[0]).filter(Boolean))].slice(0, 12) : [];' +
          'const paneRect = pane ? pane.getBoundingClientRect() : null;' +
          'const rows = pane ? [...pane.querySelectorAll("[class*=message-row]")].filter(el => el.offsetParent !== null)' +
          '  .filter(el => ![...pane.querySelectorAll("[class*=message-row]")].some(o => o !== el && el.contains(o)))' +
          '  .slice(-6).map(el => {' +
          '    const lines = (el.innerText || "").split("\\n").map(s => s.trim()).filter(Boolean);' +
          '    const r = el.getBoundingClientRect();' +
          '    const kids = [...el.children].map(c => ({cls: String(c.className || "").slice(0, 40),' +
          '      x: Math.round(c.getBoundingClientRect().left), w: Math.round(c.getBoundingClientRect().width)}));' +
          '    return {cls: String(el.className || "").slice(0, 50), lines: lines.slice(0, 3),' +
          '      x: Math.round(r.left), w: Math.round(r.width), kids: kids.slice(0, 4),' +
          '      html: (el.outerHTML || "").slice(0, 260)};' +
          '  }) : [];' +
          'return {kids: kids.length, lines, msgCls, inputs, paneX: paneRect ? Math.round(paneRect.left) : null,' +
          '  paneW: paneRect ? Math.round(paneRect.width) : null, rows};' +
          '})()';
        const pane = await v.webContents.executeJavaScript(paneCode, true);
        return json(res, 200, { ok: true, accountId, index: idx, clicked, pane });
      }

      // ---------- 发送 ----------
      if (req.method === 'POST' && url.pathname === '/send') {
        const body = await readBody(req);
        const { nick, text } = body;
        const key = body.key || ('bridge_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8));
        const accountId = body.accountId || body.accId;
        if (!accountId || !nick || !text) return json(res, 400, { ok: false, error: 'accountId_nick_text_required' });
        const v = ctx.views.get(accountId);
        if (!v || v.webContents.isDestroyed()) return json(res, 200, { ok: false, reason: 'window_not_open' });
        v.webContents.send('ui:send', { nick, message: String(text), key });
        try { ctx.memory.addSample(String(text), { acc: accountId, nick, auto: false }); } catch (e) {}
        if (key) {
          ctx.AUTO.lastAt.set(key, Date.now());
          ctx.AUTO.lastSent.set(key, String(text));
        }
        try { ctx.broadcast && ctx.broadcast(true); } catch (e) {}
        const wait = body.wait !== false;
        if (wait) {
          const result = await awaitSent(key, 15000);
          return json(res, 200, { ok: !!(result && result.ok), queued: true, accountId, nick, key, result });
        }
        return json(res, 200, { ok: true, queued: true, accountId, nick });
      }

      // ---------- 草稿 ----------
      if (req.method === 'POST' && url.pathname === '/draft') {
        const body = await readBody(req);
        const { key, text, history, nick } = body;
        const accountId = body.accountId || body.accId;
        const acc = ctx.store.getAccount(accountId) || {};
        const item = ctx.store.listInbox().find((x) => x.key === key) || {};
        const msg = String(text || item.preview || '');
        if (!msg) return json(res, 400, { ok: false, error: 'empty_text' });

        // 没显式给上下文时，自己把最近对话抓一遍（草稿质量差别很大）
        let ctxHistory = Array.isArray(history) ? history : [];
        let itemId = item.itemId || body.itemId || '';
        const nickForRead = nick || item.nick;
        let opened = null;
        if (nickForRead) {
          try {
            const t = await ctx.readThread(accountId, nickForRead);
            opened = !!(t && t.opened !== false);
            if (opened) {
              if (!ctxHistory.length) {
                ctxHistory = (t.thread || []).map((m) => ({
                  role: m.dir === 'seller' ? 'seller' : 'buyer',
                  text: m.text,
                }));
              }
              if (t.item && t.item.itemId) itemId = t.item.itemId;
            }
          } catch (e) {}
        }
        // 打不开这个会话就别硬答：否则会拿错链接的价格/上下文瞎报价
        if (nickForRead && opened === false) {
          return json(res, 200, { ok: false, reason: 'open_failed', accountId, nick: nickForRead, itemId });
        }

        const result = await ctx.ai.suggest({
          text: msg,
          accountId,
          group: acc.group,
          history: ctxHistory,
          ctx: { account: acc.name, owner: acc.owner, key, nick: nickForRead, itemId },
        });
        const decision = ctx.ai.decide(result, ctx.store.getAIConfig(), 0);
        if (key) ctx.store.patchInbox(key, { suggestion: result, decision, itemId });
        try { ctx.broadcast && ctx.broadcast(true); } catch (e) {}
        return json(res, 200, { ok: true, result, decision, historyUsed: ctxHistory.length, itemId });
      }

      // ---------- 资料库（按链接挂票档） ----------
      if (req.method === 'GET' && url.pathname === '/catalog') {
        const itemId = url.searchParams.get('itemId');
        const rows = itemId ? ctx.store.listPricingByItem(itemId) : ctx.store.listPricing();
        return json(res, 200, { ok: true, itemId: itemId || null, count: rows.length, rows });
      }

      if (req.method === 'POST' && url.pathname === '/catalog') {
        const body = await readBody(req);
        const rows = Array.isArray(body.rows) ? body.rows : [body];
        const saved = rows.map((r) => ctx.store.savePricing(r));
        try { ctx.broadcast && ctx.broadcast(true); } catch (e) {}
        return json(res, 200, { ok: true, saved: saved.length, rows: saved });
      }

      if (req.method === 'POST' && url.pathname === '/catalog/import') {
        const body = await readBody(req);
        const csv = String(body.csv || '');
        const out = ctx.store.importCatalogCsv ? ctx.store.importCatalogCsv(csv) : { ok: false, error: 'csv_import_unavailable' };
        try { ctx.broadcast && ctx.broadcast(true); } catch (e) {}
        return json(res, 200, out);
      }

      // 改单个票档库存
      if (req.method === 'POST' && url.pathname === '/catalog/stock') {
        const body = await readBody(req);
        const row = ctx.store.setStock(body.id, body.stock);
        return json(res, 200, row ? { ok: true, row } : { ok: false, error: 'not_found' });
      }

      // 一键改某个链接的价格口径（主办方降价时用这个）
      if (req.method === 'POST' && url.pathname === '/catalog/rule') {
        const body = await readBody(req);
        const out = ctx.store.setQuoteRule(body.itemId, body);
        try { ctx.broadcast && ctx.broadcast(true); } catch (e) {}
        return json(res, 200, out);
      }

      // 自动发送开关
      if (url.pathname === '/auto') {
        if (req.method === 'GET') {
          const cfg = ctx.store.getAIConfig();
          return json(res, 200, {
            ok: true,
            autoSend: !!cfg.autoSend,
            autoBargain: !!cfg.autoBargain,
            quoteMaxAgeHours: cfg.quoteMaxAgeHours,
            autoSendIntents: cfg.autoSendIntents || [],
            owner: owner
          });
        }
        const body = await readBody(req);
        const out = ctx.autoControl ? ctx.autoControl(body) : { ok: false, error: 'not_wired' };
        return json(res, 200, out);
      }

      // 最近需要人工的单
      if (req.method === 'GET' && url.pathname === '/escalations') {
        const items = ctx.store.listInbox()
          .filter((x) => x.decision && (x.decision.action === 'human' || x.decision.reason === 'catalog_miss' || x.decision.reason === 'quote_stale'))
          .slice(0, 30);
        return json(res, 200, { ok: true, count: items.length, items });
      }

      // 价格口径编辑页
      if (req.method === 'GET' && (url.pathname === '/catalog-editor' || url.pathname === '/')) {
        try {
          const file = path.join(__dirname, 'assets', 'catalog-editor.html');
          const html = fs.readFileSync(file, 'utf8');
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          return res.end(html);
        } catch (e) {
          return json(res, 500, { ok: false, error: 'editor_missing', detail: e.message });
        }
      }

      // ---------- 单写者：desk | ai8 ----------
      if (req.method === 'POST' && url.pathname === '/owner') {
        const body = await readBody(req);
        const next = body.owner === 'ai8' ? 'ai8' : 'desk';
        owner = next;
        cfg.owner = next;
        saveToken(file, cfg);
        return json(res, 200, { ok: true, owner });
      }

      // ---------- 统计 ----------
      if (req.method === 'GET' && url.pathname === '/stats') {
        const inbox = ctx.store.listInbox();
        const unread = inbox.filter((x) => x && x.unread).length;
        const byAcc = {};
        for (const x of inbox) { const a = x && (x.accId || x.accountId); if (a) byAcc[a] = (byAcc[a] || 0) + 1; }
        let autoTail = [];
        try {
          const log = fs.readFileSync(path.join(ctx.dataDir, 'auto.log'), 'utf8').trim().split('\n').slice(-30);
          autoTail = log;
        } catch (e) {}
        return json(res, 200, { ok: true, owner, total: inbox.length, unread, byAcc, autoTail });
      }

      return json(res, 404, { ok: false, error: 'not_found' });
    } catch (e) {
      return json(res, 500, { ok: false, error: String((e && e.message) || e) });
    }
  });

  // 端口被占用时自动向后找 10 个端口
  let tries = 0;
  const listen = (p) => {
    const onError = () => {
      tries += 1;
      if (tries <= 10) setTimeout(() => listen(p + 1), 200);
      else console.error('[bridge] no free port near', p);
    };
    server.once('error', onError);
    server.listen(p, '127.0.0.1', () => {
      server.removeListener('error', onError);
      console.log(`[bridge] listening http://127.0.0.1:${p} (owner=${owner})`);
      console.log(`[bridge] token file: ${file}`);
    });
  };
  listen(port);

  return { server, suppressAuto, getOwner: () => owner, token: cfg.token, port, awaitSent, onSent };
}

module.exports = { start };
