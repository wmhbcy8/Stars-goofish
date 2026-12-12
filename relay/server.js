'use strict';

/**
 * 中继服务器（部署在云上，一台 1C2G 足够）
 *
 * 职责只有三件：
 *   ① 接受桌面端出站连接（/agent）
 *   ② 给手机 PWA 提供快照与指令转发（/api/*）
 *   ③ 缓存最后一次快照，桌面端离线时手机端也能看到"离线"和最近内容
 *
 * 它不存数据库、不存登录态。桌面端一断，手机端显示"电脑离线"，
 * 这是有意的：宁可让人知道"现在没人守着"，也不要给假象。
 *
 * 启动：
 *   DESK_RELAY_TOKEN=xxx node relay/server.js
 *   PORT=8080 DESK_RELAY_TOKEN=xxx node relay/server.js
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT || 8080);
const TOKEN = process.env.DESK_RELAY_TOKEN || '';
const PUBLIC_DIR = path.join(__dirname, 'public');
const CMD_TIMEOUT_MS = 20000;

if (!TOKEN || TOKEN.length < 8) {
  console.error('请设置 DESK_RELAY_TOKEN（至少 8 位）。例：DESK_RELAY_TOKEN=my-secret-token node relay/server.js');
  process.exit(1);
}

/* ── 状态 ─────────────────────────────────────────── */

const hub = {
  agent: null,          // 桌面端 ws
  snapshot: null,       // 最后一次全量快照
  snapshotAt: 0,
  alerts: [],           // 最近告警（手机端列表）
};

const pending = new Map(); // cmdId → { resolve, timer }
let seq = 0;

/* ── HTTP ─────────────────────────────────────────── */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

const json = (res, code, obj) => {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'content-type,x-desk-token',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  });
  res.end(body);
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > 1e6) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (_) { resolve({}); }
    });
    req.on('error', reject);
  });
}

const authed = req => {
  const t = req.headers['x-desk-token'] || new URL(req.url, 'http://x').searchParams.get('token');
  return t && t === TOKEN;
};

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('forbidden'); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('not found'); }
    const ext = path.extname(file);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      // PWA 的 html 必须不缓存，否则更新推不下去
      'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=3600',
    });
    res.end(buf);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;

  if (req.method === 'OPTIONS') return json(res, 204, {});

  // 登录校验
  if (p === '/api/login') {
    const body = await readBody(req);
    if (String(body.token || '') === TOKEN) return json(res, 200, { ok: true });
    return json(res, 401, { ok: false, reason: 'token 不对' });
  }

  if (p.startsWith('/api/')) {
    if (!authed(req)) return json(res, 401, { ok: false, reason: '未登录' });

    if (p === '/api/state') {
      return json(res, 200, {
        ok: true,
        online: !!hub.agent,
        snapshotAt: hub.snapshotAt,
        snapshot: hub.snapshot,
        alerts: hub.alerts.slice(0, 20),
      });
    }

    if (p === '/api/cmd') {
      if (!hub.agent) return json(res, 503, { ok: false, reason: '电脑端离线，指令没有送达' });
      const body = await readBody(req);
      const action = String(body.action || '');
      if (!action) return json(res, 400, { ok: false, reason: '缺少 action' });

      const id = `c${++seq}`;
      const result = await new Promise(resolve => {
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve({ ok: false, reason: '电脑端没有响应（超时）' });
        }, CMD_TIMEOUT_MS);
        pending.set(id, { resolve, timer });
        hub.agent.send(JSON.stringify({ type: 'cmd', id, action, payload: body.payload || {} }));
      });
      clearTimeout(pending.get(id)?.timer);
      pending.delete(id);
      return json(res, 200, result);
    }

    if (p === '/api/alerts/clear') {
      hub.alerts = [];
      return json(res, 200, { ok: true });
    }

    return json(res, 404, { ok: false, reason: 'no such api' });
  }

  return serveStatic(req, res, p);
});

/* ── WebSocket：桌面端 ────────────────────────────── */

const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname !== '/agent') { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
});

wss.on('connection', ws => {
  let authed = false;

  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(String(raw)); } catch (_) { return; }

    if (msg.type === 'hello') {
      if (String(msg.token || '') !== TOKEN) {
        ws.send(JSON.stringify({ type: 'error', reason: 'token 不对' }));
        return ws.close();
      }
      authed = true;
      hub.agent = ws;
      ws.send(JSON.stringify({ type: 'hello_ok' }));
      console.log(`[relay] 桌面端已连接 ${new Date().toLocaleTimeString()}`);
      return;
    }

    if (!authed) return;

    if (msg.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }

    if (msg.type === 'state') {
      hub.snapshot = msg.payload;
      hub.snapshotAt = Date.now();
      return;
    }

    if (msg.type === 'alert') {
      hub.alerts.unshift({ ...msg.payload, ts: Date.now() });
      hub.alerts = hub.alerts.slice(0, 50);
      // 转给手机端在线会话（手机用轮询，这里只做记录）
      return;
    }

    if (msg.type === 'result') {
      const p = pending.get(msg.id);
      if (p) {
        clearTimeout(p.timer);
        p.resolve({ ok: msg.ok !== false, data: msg.data, reason: msg.reason || '' });
        pending.delete(msg.id);
      }
      return;
    }
  });

  ws.on('close', () => {
    if (hub.agent === ws) {
      hub.agent = null;
      console.log('[relay] 桌面端断开');
    }
  });
});

// 服务端主动探活，清理半死连接
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { ws.terminate(); continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch (_) {}
  }
}, 30000).unref();

server.listen(PORT, () => {
  console.log(`[relay] 监听 :${PORT}`);
  console.log(`[relay] 手机端: http://<你的域名>:${PORT}/`);
  console.log(`[relay] 桌面端: wss://<你的域名>:${PORT}/agent`);
});
