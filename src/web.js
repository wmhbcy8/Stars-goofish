'use strict';

/**
 * 工作台网页版
 *
 * Electron 主进程里起一个 HTTP 服务，把 ui/ 那套页面原样搬到浏览器：
 *   GET  /               工作台（登录后）
 *   POST /api/login      { token } → 种 cookie
 *   POST /api/call       { ch, args } → 直接调用主进程里注册过的那个 IPC handler
 *   GET  /api/snapshot   账号/收件箱/在线状态快照
 *   GET  /api/events     SSE，广播 ui:state / ui:goto / ui:ai-auto
 *
 * 关键取舍：
 * - 不重写业务逻辑。79 个 ipcMain.handle 已经登记在 HANDLERS 里，网页端
 *   通过 /api/call 原样调用，所以桌面端和网页端永远同一份代码、同一个 SQLite 写者。
 * - 聊天区在浏览器里没有原生 WebContentsView：宽屏用 CDP 把那个号的窗口投屏到网页
 *   （SSE 的 frame 事件推 JPEG，点击回传），窄屏降级成网页自己画的会话列表 + 输入框。
 * - 必须有口令：绑 0.0.0.0 才能被局域网访问，裸奔等于把 20 个闲鱼号送人。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const COOKIE = 'desk_web';

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readRaw(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('body_too_large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readBody(req, limit) {
  const raw = await readRaw(req, limit);
  if (!raw) return {};
  const type = String(req.headers['content-type'] || '');
  if (type.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(raw));
  }
  try { return JSON.parse(raw); } catch (e) { throw new Error('invalid_json'); }
}

function parseCookies(req) {
  const raw = req.headers.cookie || '';
  const out = {};
  raw.split(';').forEach((pair) => {
    const i = pair.indexOf('=');
    if (i < 0) return;
    out[pair.slice(0, i).trim()] = decodeURIComponent(pair.slice(i + 1).trim());
  });
  return out;
}

function lanAddresses() {
  const out = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const ni of nets[name] || []) {
      if (ni.family === 'IPv4' && !ni.internal) out.push({ name, address: ni.address });
    }
  }
  return out;
}

function loginPage(err) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>零点星辰票务台 · 网页版</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; display:grid; place-items:center; background:#f5f6f8;
    font:14px/1.6 -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; color:#1c1f26; }
  .box { width:min(360px, 88vw); background:#fff; border:1px solid #e4e7ec; border-radius:14px;
    padding:26px 24px; box-shadow:0 12px 32px rgba(20,22,27,.08); }
  h1 { font-size:17px; margin:0 0 4px; }
  p { margin:0 0 18px; color:#6b7280; font-size:12.5px; }
  input { width:100%; height:40px; padding:0 12px; font-size:15px; letter-spacing:2px;
    border:1px solid #d7dbe2; border-radius:9px; outline:none; }
  input:focus { border-color:#2f6bff; box-shadow:0 0 0 3px rgba(47,107,255,.12); }
  button { width:100%; height:40px; margin-top:12px; border:0; border-radius:9px;
    background:#2f6bff; color:#fff; font-size:14px; font-weight:600; cursor:pointer; }
  button:hover { background:#265ae0; }
  .err { color:#d33; font-size:12.5px; min-height:18px; margin-top:8px; }
  .tip { margin-top:16px; color:#98a1ae; font-size:11.5px; }
</style></head><body>
<form class="box" method="POST" action="/api/login">
  <h1>零点星辰票务台 · 网页版</h1>
  <p>输入客服台上「系统 → 网页访问」里显示的口令</p>
  <input name="token" type="password" inputmode="text" autocomplete="current-password"
         placeholder="访问口令" autofocus ${err ? 'aria-invalid="true"' : ''}>
  <button type="submit">进入工作台</button>
  <div class="err">${err ? '口令不对，再试一次' : ''}</div>
  <div class="tip">这台电脑必须开着客服台，网页才有数据。</div>
</form>
</body></html>`;
}

function create(opts) {
  const {
    staticDir,
    handlers,
    snapshot,
    getConfig,
    log = () => {},
    version = '',
  } = opts;

  let server = null;
  let port = 0;
  let host = '0.0.0.0';
  const sseClients = new Set();
  let startedAt = 0;

  const current = () => getConfig() || {};
  const authed = (req, url) => {
    const cfg = current();
    if (!cfg.token) return false;
    const cookie = parseCookies(req)[COOKIE];
    const header = req.headers['x-web-token'];
    const query = url.searchParams.get('token');
    return cookie === cfg.token || header === cfg.token || query === cfg.token;
  };

  function sendSse(res, event, data) {
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch (e) {}
  }

  function push(event, data) {
    for (const res of sseClients) sendSse(res, event, data);
  }

  function serveStatic(req, res, url) {
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.join(staticDir, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
    if (!file.startsWith(staticDir)) { json(res, 403, { ok: false, error: 'forbidden' }); return; }
    fs.readFile(file, (err, buf) => {
      if (err) { json(res, 404, { ok: false, error: 'not_found' }); return; }
      // 网页版要在 app.js 之前注入桥接层；桌面端 index.html 不用改
      if (rel === '/index.html') {
        let html = buf.toString('utf8');
        if (!html.includes('web-bridge.js')) {
          html = html.replace(/<script\s+src="app\.js"/, '<script src="web-bridge.js"></script>\n  <script src="app.js"');
        }
        const body = Buffer.from(html, 'utf8');
        res.writeHead(200, { 'Content-Type': MIME['.html'], 'Content-Length': body.length, 'Cache-Control': 'no-store' });
        res.end(body);
        return;
      }
      const ext = path.extname(file).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Content-Length': buf.length,
        'Cache-Control': 'no-store',
      });
      res.end(buf);
    });
  }

  async function onRequest(req, res) {
    const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
    const p = url.pathname;
    const cfg = current();

    try {
      if (p === '/api/health') {
        return json(res, 200, { ok: true, app: 'xianyu-desk', version, port, host, up: startedAt, clients: sseClients.size });
      }

      if (p === '/api/login') {
        if (req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': MIME['.html'] });
          return res.end(loginPage(false));
        }
        let token = url.searchParams.get('token') || '';
        if (!token && req.method === 'POST') {
          const body = await readBody(req).catch(() => ({}));
          token = body.token || '';
        }
        if (!cfg.token || String(token) !== String(cfg.token)) {
          res.writeHead(401, { 'Content-Type': MIME['.html'] });
          return res.end(loginPage(true));
        }
        res.writeHead(302, {
          'Set-Cookie': `${COOKIE}=${encodeURIComponent(cfg.token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`,
          Location: '/',
        });
        return res.end();
      }

      if (p === '/api/logout') {
        res.writeHead(302, { 'Set-Cookie': `${COOKIE}=; Path=/; HttpOnly; Max-Age=0`, Location: '/api/login' });
        return res.end();
      }

      if (!authed(req, url)) {
        if (p.startsWith('/api/')) return json(res, 401, { ok: false, error: 'unauthorized' });
        res.writeHead(302, { Location: '/api/login' });
        return res.end();
      }

      // 口令放进 query 时，顺手种 cookie 并跳到干净地址
      if (url.searchParams.get('token') === cfg.token && req.method === 'GET' && p === '/') {
        res.writeHead(302, {
          'Set-Cookie': `${COOKIE}=${encodeURIComponent(cfg.token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`,
          Location: '/',
        });
        return res.end();
      }

      if (p === '/api/snapshot') return json(res, 200, { ok: true, state: snapshot() });

      if (p === '/api/call' && req.method === 'POST') {
        const body = await readBody(req);
        const ch = String(body.ch || '');
        const fn = handlers.get(ch);
        if (!fn) return json(res, 200, { ok: false, error: 'no_handler', ch });
        try {
          const result = await fn({ web: true }, body.args);
          return json(res, 200, { ok: true, result: result === undefined ? null : result });
        } catch (e) {
          log('[web] handler failed:', ch, e && e.message);
          return json(res, 200, { ok: false, error: String((e && e.message) || e), ch });
        }
      }

      if (p === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.write(': connected\n\n');
        sseClients.add(res);
        sendSse(res, 'state', snapshot());
        const ping = setInterval(() => {
          try { res.write(': ping\n\n'); } catch (e) {}
        }, 25000);
        req.on('close', () => {
          clearInterval(ping);
          sseClients.delete(res);
        });
        return;
      }

      if (p.startsWith('/api/')) return json(res, 404, { ok: false, error: 'not_found' });
      return serveStatic(req, res, url);
    } catch (e) {
      log('[web] request error:', e && e.message);
      if (!res.headersSent) json(res, 500, { ok: false, error: String((e && e.message) || e) });
      else res.end();
    }
  }

  function start() {
    return new Promise((resolve) => {
      const cfg = current();
      if (server) return resolve(status());
      port = Number(cfg.port) || 7788;
      host = cfg.bind === 'local' ? '127.0.0.1' : '0.0.0.0';
      server = http.createServer(onRequest);
      server.on('error', (e) => {
        log('[web] listen failed:', e.message);
        try { server.close(); } catch (err) {}
        server = null;
        resolve(Object.assign(status(), { error: e.code === 'EADDRINUSE' ? '端口被占了，换一个' : e.message }));
      });
      server.listen(port, host, () => {
        startedAt = Date.now();
        log(`[web] 网页版已启动 http://127.0.0.1:${port}`);
        resolve(status());
      });
      server.on('connection', (socket) => socket.setNoDelay(true));
    });
  }

  function stop() {
    for (const res of sseClients) { try { res.end(); } catch (e) {} }
    sseClients.clear();
    if (!server) return Promise.resolve();
    const s = server;
    server = null;
    return new Promise((resolve) => {
      try {
        s.close(() => resolve());
        // 关掉 keep-alive 连接，否则浏览器/fetch 的长连接会把进程吊住
        if (typeof s.closeAllConnections === 'function') s.closeAllConnections();
      } catch (e) { resolve(); }
      setTimeout(resolve, 800);
    });
  }

  function status() {
    const cfg = current();
    return {
      enabled: !!cfg.enabled,
      running: !!server,
      port: Number(cfg.port) || 7788,
      host,
      token: cfg.token || '',
      bind: cfg.bind || 'lan',
      urls: (cfg.enabled ? lanAddresses() : []).map((n) => `http://${n.address}:${Number(cfg.port) || 7788}`),
      local: `http://127.0.0.1:${Number(cfg.port) || 7788}`,
    };
  }

  return { start, stop, status, push, lanes: lanAddresses };
}

module.exports = { create, lanAddresses };
