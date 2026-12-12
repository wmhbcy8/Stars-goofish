'use strict';

/**
 * 网页版（src/web.js）冒烟：起真服务，走真 HTTP。
 * 重点验三件事：没口令进不去、口令对了能读到快照、/api/call 能打到主进程的 handler。
 */

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const os = require('os');
const fs = require('fs');

const { create } = require('../src/web');

const TOKEN = 'testtoken123';
const BASE_PORT = 18790 + Math.floor(Math.random() * 40);

function setup(offset = 0) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-web-'));
  fs.writeFileSync(path.join(dir, 'index.html'),
    '<!doctype html><html><body><div id="app"></div><script src="app.js"></script></body></html>');
  fs.writeFileSync(path.join(dir, 'app.js'), 'console.log("app")');
  fs.writeFileSync(path.join(dir, 'web-bridge.js'), 'window.__bridge=1');
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'nope');

  const handlers = new Map([
    ['ticket:pulse', async (_e, args) => ({ ok: 1, echo: args || null })],
    ['boom:x', async () => { throw new Error('炸了'); }],
    ['echo:args', async (_e, args) => ({ got: args === undefined ? null : args })],
    ['slow:ok', async () => { await new Promise(r => setTimeout(r, 120)); return { ok: true, waited: true }; }],
  ]);

  const port = BASE_PORT + offset;
  const cfg = { enabled: true, port, bind: 'local', token: TOKEN };
  const server = create({
    staticDir: dir,
    handlers,
    snapshot: () => ({ accounts: [{ id: 'acc_001' }], mark: 1 }),
    getConfig: () => cfg,
    log: () => {},
    version: 'test',
  });
  return { server, dir, cfg, port };
}

test('网页版：没口令 → 页面跳登录、API 401', async () => {
  const { server, port: PORT } = setup(0);
  await server.start();

  const page = await fetch(`http://127.0.0.1:${PORT}/`, { redirect: 'manual' });
  assert.equal(page.status, 302);
  assert.match(page.headers.get('location'), /\/api\/login/);

  const api = await fetch(`http://127.0.0.1:${PORT}/api/snapshot`);
  assert.equal(api.status, 401);

  const login = await fetch(`http://127.0.0.1:${PORT}/api/login`);
  assert.equal(login.status, 200);
  assert.match(await login.text(), /访问口令/);

  await server.stop();
});

test('网页版：口令对了 → 种 cookie、能读快照、能调 handler', async () => {
  const { server, port: PORT } = setup(1);
  await server.start();

  // 表单登录（浏览器用的就是这条路径）
  const bad = await fetch(`http://127.0.0.1:${PORT}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'token=wrong',
    redirect: 'manual',
  });
  assert.equal(bad.status, 401);

  const ok = await fetch(`http://127.0.0.1:${PORT}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `token=${TOKEN}`,
    redirect: 'manual',
  });
  assert.equal(ok.status, 302);
  const cookie = (ok.headers.get('set-cookie') || '').split(';')[0];
  assert.match(cookie, /^desk_web=/);

  const snap = await fetch(`http://127.0.0.1:${PORT}/api/snapshot`, { headers: { cookie } });
  const snapJson = await snap.json();
  assert.equal(snapJson.ok, true);
  assert.equal(snapJson.state.accounts[0].id, 'acc_001');

  const call = await fetch(`http://127.0.0.1:${PORT}/api/call`, {
    method: 'POST',
    headers: { cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ch: 'ticket:pulse', args: { days: 3 } }),
  });
  const callJson = await call.json();
  assert.equal(callJson.ok, true);
  assert.deepEqual(callJson.result, { ok: 1, echo: { days: 3 } });

  // handler 抛错要变成 ok:false，而不是 500 崩掉
  const boom = await fetch(`http://127.0.0.1:${PORT}/api/call`, {
    method: 'POST',
    headers: { cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ch: 'boom:x' }),
  });
  const boomJson = await boom.json();
  assert.equal(boomJson.ok, false);
  assert.match(boomJson.error, /炸了/);

  // 没有这个通道
  const missing = await fetch(`http://127.0.0.1:${PORT}/api/call`, {
    method: 'POST',
    headers: { cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ch: 'nope:nope' }),
  });
  assert.equal((await missing.json()).error, 'no_handler');

  await server.stop();
});

test('网页版：静态页注入桥接层，且不能越权读上级目录', async () => {
  const { server, port: PORT } = setup(2);
  await server.start();

  const login = await fetch(`http://127.0.0.1:${PORT}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `token=${TOKEN}`,
    redirect: 'manual',
  });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

  const html = await (await fetch(`http://127.0.0.1:${PORT}/`, { headers: { cookie } })).text();
  assert.match(html, /web-bridge\.js/);
  // 桥接层必须排在 app.js 前面
  assert.ok(html.indexOf('web-bridge.js') < html.indexOf('app.js'));

  const trav = await fetch(`http://127.0.0.1:${PORT}/../../etc/passwd`, { headers: { cookie } });
  assert.notEqual(trav.status, 200);

  await server.stop();
});

test('网页版：参数按对象原样传给 handler（回复功能靠这条契约）', async () => {
  const { server, port: PORT } = setup(3);
  await server.start();

  const login = await fetch(`http://127.0.0.1:${PORT}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `token=${TOKEN}`,
    redirect: 'manual',
  });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  const call = (body) => fetch(`http://127.0.0.1:${PORT}/api/call`, {
    method: 'POST',
    headers: { cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).then(r => r.json());

  // 网页端发消息传的是 {accountId, nick, text, key, wait}
  const args = { accountId: 'acc_001', nick: '张三', text: '在的', key: 'acc_001|张三', wait: true };
  const echoed = await call({ ch: 'echo:args', args });
  assert.equal(echoed.ok, true);
  assert.deepEqual(echoed.result.got, args);

  // 不带参数要能兜住，不能 500
  const none = await call({ ch: 'echo:args' });
  assert.equal(none.ok, true);
  assert.equal(none.result.got, null);

  // 慢 handler 要等到底再回，否则网页端会把"发出去没有"判断错
  const slow = await call({ ch: 'slow:ok' });
  assert.deepEqual(slow.result, { ok: true, waited: true });

  await server.stop();
});
