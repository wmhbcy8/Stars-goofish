'use strict';

/**
 * 中继端到端冒烟
 *
 * 需要：桌面端已用 --remote-debugging-port=9222 启动
 *      中继服务器已启动（默认 127.0.0.1:8099）
 *
 * 验证链路：
 *   桌面 → 云（出站 WS）
 *   手机 → 云（REST 取快照）
 *   手机 → 云 → 桌面（下发指令，拿回执）
 */

const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const RELAY = process.env.RELAY_URL || 'http://127.0.0.1:8099';
const TOKEN = process.env.DESK_RELAY_TOKEN || 'smoke-token-1234';

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function cdp() {
  const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
  const page = targets.find(t => (t.url || '').includes('ui/index.html'));
  if (!page) throw new Error('找不到界面窗口');
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    let id = 0;
    const pending = new Map();
    ws.onopen = () => resolve({
      eval: (expr, awaitPromise = true) => new Promise((res, rej) => {
        const mid = ++id;
        pending.set(mid, { res, rej });
        ws.send(JSON.stringify({
          id: mid, method: 'Runtime.evaluate',
          params: { expression: expr, awaitPromise, returnByValue: true },
        }));
      }),
      close: () => ws.close(),
    });
    ws.onerror = e => reject(new Error('CDP 连接失败'));
    ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const { res, rej } = pending.get(m.id);
        pending.delete(m.id);
        m.error ? rej(new Error(m.error.message)) : res(m.result?.result?.value);
      }
    };
  });
}

const api = async (path, opt = {}) => {
  const res = await fetch(RELAY + path, {
    ...opt,
    headers: { 'Content-Type': 'application/json', 'x-desk-token': TOKEN, ...(opt.headers || {}) },
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};

(async () => {
  let bad = 0;
  const check = (ok, label, extra = '') => {
    if (!ok) bad++;
    console.log(`${ok ? '✓' : '✗'} ${label}${extra ? '  ' + extra : ''}`);
  };

  // 0. 服务在线
  const health = await fetch(RELAY + '/').then(r => r.status).catch(() => 0);
  check(health === 200, '中继服务在线', `HTTP ${health}`);

  // 1. 登录校验
  const badLogin = await api('/api/login', { method: 'POST', body: JSON.stringify({ token: 'wrong' }) });
  check(badLogin.status === 401, '错误 token 被拒绝');
  const goodLogin = await api('/api/login', { method: 'POST', body: JSON.stringify({ token: TOKEN }) });
  check(goodLogin.body.ok === true, '正确 token 通过');

  const noAuth = await api('/api/state', { headers: { 'x-desk-token': '' } });
  check(noAuth.status === 401, '未带 token 的接口被拒绝');

  // 2. 让桌面端连上中继
  const c = await cdp();
  await c.eval(`(async () => {
    await window.ticket.saveSettings({
      'relay.url': ${JSON.stringify(RELAY.replace('http', 'ws') + '/agent')},
      'relay.token': ${JSON.stringify(TOKEN)},
      'relay.enabled': true,
    });
    await window.ticket.relayStop();
    const st = await window.ticket.relayStart();
    return JSON.stringify(st);
  })()`);
  await sleep(2500);

  const relaySt = JSON.parse(await c.eval(`(async () => JSON.stringify(await window.ticket.relayStatus()))()`));
  check(relaySt.connected === true, '桌面端已连上云端', relaySt.lastError || '');

  // 3. 手机端取快照
  const state = await api('/api/state');
  check(state.body.online === true, '手机端看到电脑在线');
  const snap = state.body.snapshot || {};
  check(Array.isArray(snap.todo), '快照含待办', `${(snap.todo || []).length} 条`);
  check(Array.isArray(snap.inbox), '快照含会话', `${(snap.inbox || []).length} 条`);
  check(!!snap.stats && snap.stats.sessions > 0, '快照含盘面统计', JSON.stringify(snap.stats || {}));

  // 4. 手机端下发指令 → 桌面执行 → 回执
  const todo = (snap.todo || [])[0];
  if (todo) {
    const r = await api('/api/cmd', {
      method: 'POST',
      body: JSON.stringify({ action: 'todoClose', payload: { id: todo.id, status: 'done' } }),
    });
    check(r.body.ok === true, '下发 todoClose 并拿到回执');
    await sleep(600);
    const after = await api('/api/state');
    const still = (after.body.snapshot?.todo || []).some(t => t.id === todo.id);
    check(!still, '桌面端确实执行了（待办已消失）');
  } else {
    console.log('· 没有待办，跳过指令回执测试');
  }

  // 5. 不支持的动作要有可读错误
  const badAction = await api('/api/cmd', { method: 'POST', body: JSON.stringify({ action: 'nuke' }) });
  check(badAction.body.ok === false, '不支持的动作被拒绝', badAction.body.reason || '');

  // 6. PWA 资源
  for (const f of ['/', '/app.js', '/style.css', '/manifest.webmanifest', '/sw.js']) {
    const r = await fetch(RELAY + f);
    check(r.status === 200, `PWA 资源 ${f}`);
  }
  const idx = await fetch(RELAY + '/').then(r => r.text());
  check(idx.includes('票务台'), 'PWA 首页内容正确');

  // 7. 桌面断线后手机端应显示离线
  await c.eval(`(async () => window.ticket.relayStop())()`);
  await sleep(800);
  const off = await api('/api/state');
  check(off.body.online === false, '桌面断开后手机端显示离线');
  const cmdOffline = await api('/api/cmd', { method: 'POST', body: JSON.stringify({ action: 'refresh' }) });
  check(cmdOffline.status === 503, '离线时指令返回 503（不假装送达）');

  c.close();
  console.log(bad ? `\n有 ${bad} 项失败` : '\n中继链路全部通过');
  process.exit(bad ? 1 : 0);
})().catch(e => {
  console.error('冒烟失败：', e.message);
  process.exit(1);
});
