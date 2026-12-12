'use strict';

/* 手机端：待办优先，其次会话；一切操作都转发给电脑端执行 */

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

const S = {
  token: localStorage.getItem('desk.token') || '',
  base: localStorage.getItem('desk.base') || location.origin,
  view: 'todo',
  state: null,
  online: false,
  conv: null,
  msgs: [],
  timer: null,
};

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function toast(msg, ms = 2200) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(el._t);
  el._t = setTimeout(() => (el.hidden = true), ms);
}

async function api(path, opt = {}) {
  const res = await fetch(S.base + path, {
    ...opt,
    headers: {
      'Content-Type': 'application/json',
      'x-desk-token': S.token,
      ...(opt.headers || {}),
    },
  });
  if (res.status === 401) { logout('登录已失效'); throw new Error('unauth'); }
  return res.json();
}

/* ── 登录 ── */

async function login() {
  const token = $('#token-in').value.trim();
  if (!token) return;
  $('#login-err').textContent = '';
  try {
    const r = await api('/api/login', { method: 'POST', body: JSON.stringify({ token }) });
    if (!r.ok) { $('#login-err').textContent = r.reason || 'token 不对'; return; }
    S.token = token;
    localStorage.setItem('desk.token', token);
    start();
  } catch (e) {
    $('#login-err').textContent = '连不上中继服务器';
  }
}

function logout(msg) {
  S.token = '';
  localStorage.removeItem('desk.token');
  clearInterval(S.timer);
  $('#app').hidden = true;
  $('#login').hidden = false;
  if (msg) $('#login-err').textContent = msg;
}

/* ── 数据 ── */

async function refresh() {
  try {
    const r = await api('/api/state');
    S.online = !!r.online;
    S.state = r.snapshot;
    S.snapshotAt = r.snapshotAt;
    renderStatus();
    render();
    registerSW();
  } catch (e) {
    if (e.message !== 'unauth') renderStatus(true);
  }
}

function renderStatus(failed) {
  const el = $('#status');
  const em = el.querySelector('em');
  el.className = 'status ' + (failed ? 'off' : S.online ? 'on' : 'off');
  em.textContent = failed ? '连不上' : S.online ? '电脑在线' : '电脑离线';
}

/* ── 渲染 ── */

const KIND = {
  reprice: ['改价', 'amber'],
  confirm: ['确认草稿', ''],
  relogin: ['重新登录', 'red'],
  stock: ['补库存', 'amber'],
  market: ['采集异常', 'red'],
};

function render() {
  const main = $('#main');
  const snap = S.state || {};
  const todo = snap.todo || [];
  const inbox = snap.inbox || [];

  $('#tab-todo-dot').hidden = !todo.length;
  $('#tab-inbox-dot').hidden = !inbox.some(c => c.unread > 0);

  if (S.view === 'todo') {
    $('#top-title').textContent = '待办';
    main.innerHTML = `
      ${!S.online ? offlineBanner() : ''}
      ${todo.length ? `<div class="card">
        ${todo.map(t => {
          const [label, color] = KIND[t.kind] || [t.kind || '待办', ''];
          return `<div class="item">
            <div class="body">
              <div class="t">${esc(t.title)}</div>
              ${t.body ? `<div class="d">${esc(t.body)}</div>` : ''}
              <div class="m">
                <span class="pill ${color}">${esc(label)}</span>
                ${t.createdAt ? `<span>${timeAgo(t.createdAt)}</span>` : ''}
              </div>
            </div>
          </div>
          <div class="acts">
            <button data-dismiss="${esc(t.id)}">忽略</button>
            <button class="primary" data-done="${esc(t.id)}">完成</button>
          </div>`;
        }).join('')}
      </div>` : `<div class="card"><div class="empty">
        <b>没有待办</b><p>AI 判断需要你动手的时候，会推到这里。</p>
      </div></div>`}

      ${(snap.stats) ? `<div class="card" style="margin-top:12px">
        <div class="card-h"><b>盘面</b><span>${snap.stats.sessions || 0} 场 · ${snap.stats.listings || 0} 挂单</span></div>
        <div class="item"><div class="body">
          <div class="t" style="font-size:13.5px">可售票 ${snap.stats.stock || 0} 张</div>
          <div class="d">${snap.stats.tiers || 0} 个票档在售</div>
        </div></div>
      </div>` : ''}`;

    $$('[data-done]').forEach(b => (b.onclick = () => closeTodo(b.dataset.done, 'done')));
    $$('[data-dismiss]').forEach(b => (b.onclick = () => closeTodo(b.dataset.dismiss, 'dismissed')));
    return;
  }

  if (S.view === 'inbox') {
    if (S.conv) return renderChat();
    $('#top-title').textContent = '会话';
    main.innerHTML = `
      ${!S.online ? offlineBanner() : ''}
      ${inbox.length ? `<div class="card">
        ${inbox.map(c => `<div class="conv" data-key="${esc(c.key)}">
          <div class="av">${esc((c.nick || '?').slice(0, 1))}</div>
          <div class="b">
            <div class="n"><b>${esc(c.nick)}</b><span>${esc(c.timeLabel || timeAgo(c.ts))}</span></div>
            <div class="p">${esc((c.preview || '').slice(0, 40))}</div>
          </div>
          ${c.unread ? '<i class="u"></i>' : ''}
        </div>`).join('')}
      </div>` : `<div class="card"><div class="empty"><b>没有会话</b><p>电脑端打开账号窗口后，这里会出现最近的聊天。</p></div></div>`}`;

    $$('[data-key]').forEach(el => (el.onclick = () => openConv(el.dataset.key)));
    return;
  }

  // 我的
  $('#top-title').textContent = '我的';
  const last = S.snapshotAt ? timeAgo(S.snapshotAt) : '—';
  main.innerHTML = `
    <div class="card">
      <div class="card-h"><b>中继</b><span>${S.online ? '在线' : '离线'}</span></div>
      <div class="item"><div class="body">
        <div class="t" style="font-size:13.5px">服务器</div>
        <div class="d">${esc(S.base)}</div>
        <div class="m"><span>上次同步 ${esc(last)}</span></div>
      </div></div>
      <div class="acts">
        <button id="me-addr">改地址</button>
        <button id="me-logout">退出登录</button>
      </div>
    </div>

    <div class="card">
      <div class="card-h"><b>说明</b></div>
      <div class="item"><div class="body">
        <div class="d">改价、发货仍然要在电脑或闲鱼 App 里做。
        这里只负责把「该做什么」推到你手上，并把你的回复送回去。
        电脑关机时，这里不会假装在线。</div>
      </div></div>
    </div>`;

  $('#me-logout').onclick = () => { if (confirm('退出登录？')) logout(); };
  $('#me-addr').onclick = () => {
    const v = prompt('中继服务器地址', S.base);
    if (v) { localStorage.setItem('desk.base', v.replace(/\/$/, '')); S.base = v.replace(/\/$/, ''); refresh(); }
  };
}

const offlineBanner = () => `
  <div class="card" style="margin-bottom:12px;background:#fbf2e0;border-color:#f0e0bc">
    <div class="item" style="padding:12px 15px">
      <div class="body"><div class="d" style="color:#8a6417">
        <b>电脑端离线。</b>下面的内容是最后一次同步的，点按钮不会有反应。
      </div></div>
    </div>
  </div>`;

async function closeTodo(id, status) {
  const r = await api('/api/cmd', { method: 'POST', body: JSON.stringify({ action: 'todoClose', payload: { id, status } }) });
  if (!r.ok) return toast(r.reason || '失败了');
  toast('已处理');
  refresh();
}

/* ── 聊天 ── */

async function openConv(key) {
  const c = (S.state?.inbox || []).find(x => x.key === key);
  if (!c) return;
  S.conv = c;
  S.msgs = [];
  renderChat();
  const r = await api('/api/cmd', {
    method: 'POST',
    body: JSON.stringify({ action: 'thread', payload: { accountId: c.accId, nick: c.nick } }),
  });
  if (r.ok) {
    S.msgs = (r.data?.messages || r.data?.thread || []) || [];
    renderChat();
  } else {
    toast(r.reason || '读不到历史消息');
  }
}

function renderChat() {
  const c = S.conv;
  $('#top-title').innerHTML = '';
  $('#main').innerHTML = `
    <div class="chat">
      <div class="card-h" style="background:#fff">
        <div>
          <b>${esc(c.nick)}</b>
          <div style="font-size:11px;color:var(--text-3)">${esc(accName(c.accId))}</div>
        </div>
        <button class="icon" id="chat-back" style="color:var(--text-2)">
          <svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>
        </button>
      </div>
      <div class="msgs" id="msgs">
        ${S.msgs.length ? S.msgs.map(m => {
          const out = m.from === 'me' || m.role === 'me' || m.self;
          return `<div class="bub ${out ? 'out' : 'in'}">${esc(m.text || m.content || '')}</div>`;
        }).join('') : `<div class="empty" style="padding:30px"><p>还没有消息，或历史未载入</p></div>`}
      </div>
      <div class="compose">
        <textarea id="msg" placeholder="回复…"></textarea>
        <div class="row">
          <button id="btn-ai">AI 草稿</button>
          <button class="primary" id="btn-send">发送</button>
        </div>
      </div>
    </div>`;

  $('#chat-back').onclick = () => { S.conv = null; render(); };
  const msgs = $('#msgs');
  if (msgs) msgs.scrollTop = msgs.scrollHeight;

  $('#btn-ai').onclick = async () => {
    toast('生成中…');
    const r = await api('/api/cmd', {
      method: 'POST',
      body: JSON.stringify({ action: 'ai', payload: { key: c.key, accountId: c.accId, text: c.preview || '' } }),
    });
    if (!r.ok || !r.data?.reply) return toast(r.reason || 'AI 没给出可用文案');
    $('#msg').value = r.data.reply;
    toast(`已生成（${r.data.decision || 'draft'}），确认后发送`);
  };

  $('#btn-send').onclick = async () => {
    const text = $('#msg').value.trim();
    if (!text) return;
    const btn = $('#btn-send');
    btn.disabled = true;
    const r = await api('/api/cmd', {
      method: 'POST',
      body: JSON.stringify({ action: 'send', payload: { accountId: c.accId, nick: c.nick, key: c.key, text } }),
    });
    btn.disabled = false;
    if (!r.ok) return toast(r.reason || '发送失败，可能窗口没开');
    S.msgs.push({ from: 'me', text });
    $('#msg').value = '';
    renderChat();
  };
}

function accName(id) {
  const a = (S.state?.accounts || []).find(x => x.id === id);
  return a ? a.nick || a.id : id;
}

function timeAgo(ts) {
  if (!ts) return '';
  const d = Date.now() - ts;
  if (d < 60000) return '刚刚';
  if (d < 3600000) return Math.floor(d / 60000) + ' 分钟前';
  if (d < 86400000) return Math.floor(d / 3600000) + ' 小时前';
  const dt = new Date(ts);
  return `${dt.getMonth() + 1}/${dt.getDate()}`;
}

/* ── 启动 ── */

function start() {
  $('#login').hidden = true;
  $('#app').hidden = false;
  refresh();
  clearInterval(S.timer);
  // 轮询：一台机器一个人用，8 秒足够；比长连接省事得多
  S.timer = setInterval(() => {
    if (!document.hidden) refresh();
  }, 8000);
}

function registerSW() {
  if (!('serviceWorker' in navigator) || S._sw) return;
  S._sw = true;
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

document.addEventListener('DOMContentLoaded', () => {
  $('#btn-login').onclick = login;
  $('#token-in').onkeydown = e => { if (e.key === 'Enter') login(); };
  $('#btn-cancel').onclick = () => {
    const v = prompt('中继服务器地址（含端口）', S.base);
    if (v) { localStorage.setItem('desk.base', v.replace(/\/$/, '')); S.base = v.replace(/\/$/, ''); toast('已切换，重新输入 token'); }
  };
  $('#btn-refresh').onclick = () => { refresh(); toast('已刷新'); };

  $$('.tab').forEach(t => t.onclick = () => {
    S.view = t.dataset.view;
    S.conv = null;
    $$('.tab').forEach(x => x.classList.toggle('on', x === t));
    render();
  });

  if (S.token) start();
  else $('#login').hidden = false;

  document.addEventListener('visibilitychange', () => { if (!document.hidden && S.token) refresh(); });
});
