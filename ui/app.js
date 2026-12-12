'use strict';

/* ════════════════════════════════════════════════════
   零点星辰票务台 · 前端
   ─ 无框架，纯 DOM，避免为了一点交互引入构建链
   ════════════════════════════════════════════════════ */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const T = window.ticket;
const D = window.desk;

/* ── 工具 ─────────────────────────────────────────── */

const esc = s =>
  String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const money = n => {
  const v = Number(n) || 0;
  return v ? String(Math.round(v)) : '—';
};

// 成交额/毛利这种"0 也要显示 0"的地方用这个
const money0 = n => {
  const v = Math.round(Number(n) || 0);
  return v.toLocaleString('zh-CN');
};

const timeAgo = ts => {
  if (!ts) return '';
  const d = Date.now() - ts;
  if (d < 60000) return '刚刚';
  if (d < 3600000) return Math.floor(d / 60000) + ' 分钟前';
  if (d < 86400000) return Math.floor(d / 3600000) + ' 小时前';
  const dt = new Date(ts);
  return `${dt.getMonth() + 1}/${dt.getDate()}`;
};

const dayDiff = ymd => {
  if (!ymd) return null;
  const m = String(ymd).match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!m) return null;
  const t = new Date(+m[1], +m[2] - 1, +m[3], 23, 59).getTime();
  return Math.ceil((t - Date.now()) / 86400000);
};

function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = msg;
  $('#toast-wrap').appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity .2s';
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 220);
  }, 2600);
}

function modal(title, bodyHtml, footHtml = '', wide = false) {
  $('#modal').className = 'modal' + (wide ? ' wide' : '');
  $('#modal').innerHTML = `
    <div class="modal-head">
      <h3>${esc(title)}</h3>
      <button class="btn ghost tiny" data-close>关闭</button>
    </div>
    <div class="modal-body">${bodyHtml}</div>
    ${footHtml ? `<div class="modal-foot">${footHtml}</div>` : ''}`;
  $('#modal-mask').hidden = false;
  $('#modal-mask').onclick = e => {
    if (e.target.id === 'modal-mask' || e.target.closest('[data-close]')) closeModal();
  };
  return $('#modal');
}
const closeModal = () => { $('#modal-mask').hidden = true; $('#modal').innerHTML = ''; };

// 兜底：Esc / 点遮罩都能退出，任何弹窗都不该把界面锁死
window.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !$('#modal-mask').hidden) closeModal();
});

/* ── 状态 ─────────────────────────────────────────── */

const state = {
  route: 'overview',
  accounts: [],
  inbox: [],
  events: [],
  sessions: [],
  activeSessionId: '',
  activeEventId: '',
  listingTab: 'all',
  marketKeyword: '',
  marketDays: 14,
  inboxAcc: '',
  inboxPick: null,
};

/* ── 路由 ─────────────────────────────────────────── */

const ROUTES = {
  overview: { title: '今日盘面', sub: '号、链接、成交、场次，一眼看清家底', render: pageOverview },
  inbox:    { title: '聚合聊天', sub: '账号库 · 多号切换 · 聊天 · 快捷话术 · AI 客服', render: pageInbox },
  accounts: { title: '帐号管理', sub: '新增 / 扫码登录 / 主体备注行内改 / 停用 / 删除', render: pageAccounts },
  scripts:  { title: '快捷话术', sub: '换行原样保留，命中关键词就进候选', render: pageScripts },
  catalog:  { title: '演出票源', sub: '演出 → 场次 → 票档，报价的唯一来源', render: pageCatalog },
  listings: { title: '挂单矩阵', sub: '一个号 × 一个场次 = 一条闲鱼链接，谁挂了什么一眼看到', render: pageListings },
  market:   { title: '大盘采集', sub: '同行挂什么价，你该挂什么价', render: pageMarket },
  todo:     { title: '成交待办', sub: '手机上只需要处理这几件事', render: pageTodo },
  ai:       { title: 'AI 设置', sub: '人设、话术、红线，改完立即生效', render: pageAI },
  settings: { title: '系统', sub: '数据库、账号、数据目录', render: pageSettings },
};

function go(route) {
  if (!ROUTES[route]) route = 'overview';
  state.route = route;
  location.hash = route;
  $$('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.route === route));
  const r = ROUTES[route];
  $('#page-title').textContent = r.title;
  $('#page-sub').textContent = r.sub;
  $('#topbar-actions').innerHTML = '';
  // 聊天台要满屏铺开；离开这一页得把闲鱼视图挪走，不然它盖在新页面上
  $('#view').classList.toggle('flush', route === 'inbox');
  if (route !== 'inbox') {
    // 待回复抽屉是聊天页的东西，离开这一页必须收起来
    // （否则它会在别的页面上继续占着右侧，聊天区也被莫名挤窄）
    if (document.getElementById('cd-drawer') && !document.getElementById('cd-drawer').hidden) setDrawer(false);
    stopWCPoll();
    if (wc.mirror) wcMirrorOff();
    D.layout({ x: 0, y: 0, width: 0, height: 0 });
  }
  $('#view').innerHTML = '<div class="loading">载入中…</div>';
  r.render().catch(err => {
    console.error(err);
    $('#view').innerHTML = `<div class="empty"><strong>页面出错了</strong><p>${esc(err.message)}</p></div>`;
  });
}

/* ══════════════════ 1. 今日盘面 ══════════════════ */

async function pageOverview() {
  const [p, todo, accounts] = await Promise.all([
    T.pulse(), T.todo({ status: 'pending' }), T.accounts().catch(() => []),
  ]);
  const s = p.stats || {};
  const upcoming = p.upcoming || [];
  const sales = p.sales || { today: {}, total: {} };
  const today = sales.today || {};
  const rival = p.rival || {};
  const cats = p.catalogs || {};

  const accs = Array.isArray(accounts) ? accounts : (accounts?.accounts || state.accounts || []);
  const accRuntime = (accounts && !Array.isArray(accounts) && accounts.runtime) || state.runtime || {};
  const openIds = (accounts && accounts.open) || state.open || [];
  const onlineN = accs.filter(a => openIds.includes(a.id) || accRuntime[a.id]?.online).length;
  const days = upcoming.map(x => dayDiff(x.date)).filter(d => d !== null);
  const nearest = days.length ? Math.min(...days) : null;

  $('#topbar-actions').innerHTML = `
    <button class="btn" id="btn-refresh">刷新</button>
    <button class="btn" id="btn-new-sale">记一笔成交</button>
    <button class="btn primary" id="btn-new-event">新建演出</button>`;
  $('#btn-refresh').onclick = () => go('overview');
  $('#btn-new-event').onclick = () => eventForm();
  $('#btn-new-sale').onclick = () => saleForm();

  $('#view').innerHTML = `
    <div class="grid g3">
      ${stat('已登录客服号', `${onlineN}/${accs.length}`, '个',
        accs.length ? (onlineN === accs.length ? '全部在线' : `${accs.length - onlineN} 个没登录`) : '还没加账号',
        'accent')}
      ${stat('已发布链接', cats.activeListings ?? s.activeListings ?? 0, '条', '同号同场只挂 1 条', 'accent')}
      ${stat('已录入演出', cats.events ?? s.events ?? 0, '个', `${cats.sessions ?? s.sessions ?? 0} 个场次 · ${s.tiers ?? 0} 个票档`)}
    </div>

    <div class="grid g3 mt14">
      ${stat('今日成交', today.orders ?? 0, '单', (today.qty ?? 0) + ' 张 · 累计 ' + (sales.total?.orders ?? 0) + ' 单')}
      ${stat('今日成交额', money0(today.amount ?? 0), '', '毛利 ' + money0(today.profit ?? 0), 'accent')}
      ${stat('同行链接', rival.links ?? 0, '条', rival.samples ? `${rival.samples} 次采集 · ${timeAgo(rival.ts)}` : '还没采集')}
    </div>

    <div class="grid g-2-1 mt14">
      <div class="card">
        <div class="card-head">
          <h2>最近场次<span class="sub">按开演日期</span></h2>
          <button class="btn tiny" id="to-catalog">打开演出票源</button>
        </div>
        <div class="card-body flush">
          ${upcoming.length ? `
          <table class="tbl">
            <thead><tr>
              <th>演出 / 场次</th><th>开演</th><th class="num">库存</th>
              <th class="num">挂单</th><th>状态</th>
            </tr></thead>
            <tbody>
              ${upcoming.map(u => {
                const d = dayDiff(u.date);
                const urgent = d !== null && d <= 3;
                return `<tr>
                  <td><strong>${esc(u.event_name)}</strong>
                      <div class="muted" style="font-size:11px">${esc(u.city)} · ${esc(u.venue || '')}</div></td>
                  <td>${esc(u.date)}<div class="muted" style="font-size:11px">${d !== null ? (d === 0 ? '今天' : d + ' 天后') : ''}</div></td>
                  <td class="num ${u.stock > 0 ? '' : 'muted'}">${u.stock}</td>
                  <td class="num">${u.listings}</td>
                  <td>${urgent ? '<span class="tag red dot">临期</span>' : '<span class="tag green dot">在售</span>'}</td>
                </tr>`;
              }).join('')}
            </tbody>
          </table>` : emptyBox('还没有场次', '先建一场演出，再往里加场次和票档。', '新建演出', 'ev-empty-btn')}
        </div>
      </div>

      <div class="grid" style="align-content:start">
        <div class="card">
          <div class="card-head"><h2>待办</h2>
            ${todo.length ? '<button class="btn tiny" id="to-todo">全部</button>' : ''}
          </div>
          <div class="card-body flush">
            ${todo.length ? `<div class="list">
              ${todo.slice(0, 5).map(t => `
                <div class="list-item" data-todo="${esc(t.id)}">
                  <div class="l1"><strong>${esc(t.title)}</strong></div>
                  <div class="l2"><span>${esc(t.kind)}</span><span>${timeAgo(t.created_at)}</span></div>
                </div>`).join('')}
            </div>` : '<div class="empty" style="padding:26px"><p>没有待处理的事。</p></div>'}
          </div>
        </div>

        <div class="card">
          <div class="card-head"><h2>大盘</h2>
            ${p.lastMarket ? '<button class="btn tiny" id="to-market">详情</button>' : ''}
          </div>
          <div class="card-body">
            ${p.lastMarket ? `<dl class="kv">
              <dt>关键词</dt><dd>${esc(p.lastMarket.keyword)}</dd>
              <dt>中位价</dt><dd class="price">${money(p.lastMarket.p50)}</dd>
              <dt>样本</dt><dd>${p.lastMarket.raw_count} 条</dd>
              <dt>时间</dt><dd>${timeAgo(p.lastMarket.ts)}</dd>
            </dl>` : '<p style="color:var(--text-3);font-size:12px;margin:0">还没采集过。去「大盘采集」加一个关键词。</p>'}
          </div>
        </div>
      </div>
    </div>

    <p class="hint" style="margin-top:12px">成交数据来自「成交待办」里记的每一笔（下单仍在闲鱼，系统不接订单接口，所以不自动统计）。</p>`;

  $('#to-catalog')?.addEventListener('click', () => go('catalog'));
  $('#ev-empty-btn')?.addEventListener('click', () => eventForm());
  $('#to-todo')?.addEventListener('click', () => go('todo'));
  $('#to-market')?.addEventListener('click', () => go('market'));
  $$('[data-todo]').forEach(el => (el.onclick = () => go('todo')));
}

const stat = (label, value, unit, foot, cls = '') => `
  <div class="stat ${cls}">
    <div class="label">${esc(label)}</div>
    <div class="value">${value}<small>${esc(unit)}</small></div>
    <div class="foot">${esc(foot)}</div>
  </div>`;

const emptyBox = (title, desc, btn, id) => `
  <div class="empty">
    <strong>${esc(title)}</strong>
    <p>${esc(desc)}</p>
    ${btn ? `<button class="btn primary" id="${id}">${esc(btn)}</button>` : ''}
  </div>`;

/* ══════════════════ 2. 收件箱 = 聊天台 ══════════════════
   这一页就是原来老界面的聊天台：左边账号库，中间闲鱼聊天区（原生视图贴进来），
   右边快捷话术。切号不掉线，点账号直接换，双击话术填进输入框。 */

let qrScripts = [];
let qrFilter = '';

async function pageInbox() {
  const data = await D.accounts();
  state.accounts = data.accounts || [];
  state.runtime = data.runtime || {};
  state.openAccs = data.open || [];
  state.inbox = data.inbox || [];

  const enabled = state.accounts.filter(a => a.enabled !== false);
  if (!state.inboxAcc || !enabled.some(a => a.id === state.inboxAcc)) {
    state.inboxAcc = state.openAccs[0] || (enabled[0] && enabled[0].id) || '';
  }

  const pending = state.inbox.filter(i => i.unread > 0).length;
  $('#topbar-actions').innerHTML = `
    <button class="btn" id="btn-inbox-refresh">刷新会话</button>
    <button class="btn" id="btn-pending">待回复${pending ? ` <b>${pending}</b>` : ''}</button>
    <button class="btn primary" id="btn-detach">独立窗口</button>`;

  $('#btn-inbox-refresh').onclick = async () => {
    await D.inboxRefresh();
    toast('已通知各账号刷新', 'ok');
    setTimeout(pageInbox, 1200);
  };
  $('#btn-pending').onclick = openPendingDrawer;
  $('#btn-detach').onclick = () => state.inboxAcc && D.detach(state.inboxAcc);

  const unreadOf = id => state.inbox.filter(i => i.accId === id).reduce((n, i) => n + (i.unread || 0), 0);
  const onCount = Object.values(state.runtime).filter(r => r.online).length;
  const acc = enabled.find(a => a.id === state.inboxAcc);

  $('#view').innerHTML = `
  <div class="chatdesk">
    <aside class="cd-rail">
      <div class="cd-head">
        <div><strong>账号</strong><span>在线 ${onCount}/${enabled.length}</span></div>
        <button class="btn tiny ghost" id="btn-wake">唤醒全部</button>
      </div>
      <div class="cd-accs">
        ${enabled.map((a, i) => {
          const rt = state.runtime[a.id] || {};
          const un = unreadOf(a.id);
          const on = rt.online || state.openAccs.includes(a.id);
          return `<div class="cd-acc ${a.id === state.inboxAcc ? 'active' : ''}" data-acc="${esc(a.id)}">
            <span class="cd-acc-ix">${String(i + 1).padStart(2, '0')}</span>
            <div class="cd-acc-main">
              <div class="cd-acc-name">${esc(a.nick || a.name || a.id)}<i class="dot ${rt.online ? 'on' : ''}"></i></div>
              <div class="cd-acc-sub">${esc(a.owner || a.remark || '未绑定主体')}${on ? ' · 已唤醒' : ''}</div>
            </div>
            ${un ? `<span class="tag red">${un}</span>` : ''}
            <button class="cd-acc-x" data-close="${esc(a.id)}" title="关掉这个号">×</button>
          </div>`;
        }).join('') || '<div class="cd-empty-inline">没有启用的账号</div>'}
      </div>
      <div class="cd-split cd-split-acc" id="split-acc" title="拖我调账号栏宽度"></div>
    </aside>

    <section class="cd-main">
      <div class="cd-bar">
        <button class="cd-fold" id="fold-left" title="收起/展开账号库">${cdFold.left ? '»' : '«'}</button>
        ${acc ? `
          <strong>${esc(acc.nick || acc.name || acc.id)}</strong>
          <span class="tag ${(state.runtime[acc.id] || {}).online ? 'green' : ''} dot">
            ${(state.runtime[acc.id] || {}).online ? '在线' : '未在线'}</span>
          <span class="cd-bar-sub">${esc(acc.owner || '')}</span>` : '<span class="muted">左边选一个号</span>'}
        <div class="cd-bar-right">
          <label class="ai-switch" id="ai-auto" title="人不在的时候打开：手机端中继交给 AI 接待">
            <span class="ai-switch-label">AI 客服</span>
            <i class="ai-switch-track"><i class="ai-switch-dot"></i></i>
            <span class="ai-switch-state">关</span>
          </label>
          <div class="cd-zoom" title="闲鱼聊天页最小要 1040px 宽，这里按需要缩放它，跟浏览器 Ctrl +/- 一样">
            <button class="btn tiny" id="zoom-out" title="缩小">−</button>
            <b id="zoom-val">100%</b>
            <button class="btn tiny" id="zoom-in" title="放大">＋</button>
            <button class="btn tiny ghost" id="zoom-fit" title="自动缩到刚好放得下（不会遮挡发送按钮）">适应</button>
          </div>
          <button class="btn tiny" id="btn-reload" ${acc ? '' : 'disabled'}>重载</button>
          <button class="btn tiny" id="btn-focus" ${acc ? '' : 'disabled'}>切到前台</button>
          <button class="cd-fold" id="fold-right" title="收起/展开快捷话术">${cdFold.right ? '«' : '»'}</button>
        </div>
      </div>
      <div class="cd-slot" id="chat-slot">
        ${window.__DESK_WEB__ ? webChatSlotHtml(acc) : `
        <div class="cd-slot-empty">
          <strong>选左边一个号，聊天就出现在这里</strong>
          <p>第一次用会显示扫码登录页，扫完就能收消息；切号不掉线。</p>
        </div>`}
      </div>
    </section>

    <aside class="cd-scripts">
      <div class="cd-head">
        <div><strong>快捷话术</strong><span>双击填入</span></div>
        <button class="btn tiny ghost" id="btn-qr-refresh">刷新</button>
      </div>
      <input class="input cd-search" id="qr-search" placeholder="搜关键词或内容" value="${esc(qrFilter)}" />
      <div class="qr-list" id="qr-list"><div class="cd-empty-inline">载入中…</div></div>
      <div class="cd-split cd-split-scripts" id="split-scripts" title="拖我调话术栏宽度"></div>
    </aside>
  </div>

  <div class="cd-drawer" id="cd-drawer" hidden></div>`;

  // 账号切换
  $$('.cd-acc').forEach(el => {
    el.onclick = async e => {
      if (e.target.closest('[data-close]')) return;
      const id = el.dataset.acc;
      state.inboxAcc = id;
      await D.open(id);       // 没打开过的号会在这里启动（首次是扫码）
      pageInbox();
    };
  });
  $$('[data-close]').forEach(el => {
    el.onclick = async e => {
      e.stopPropagation();
      await D.close(el.dataset.close);
      toast('已关闭该号（登录态还在）', 'ok');
      pageInbox();
    };
  });
  $('#btn-wake').onclick = async () => {
    await D.openAll(enabled.map(a => a.id));
    toast('正在后台依次唤醒，不弹窗', 'ok');
    setTimeout(pageInbox, 2500);
  };
  if (acc) {
    $('#btn-reload').onclick = async () => { await D.reload(acc.id); toast('已重载', 'ok'); };
    $('#btn-focus').onclick = () => D.focus(acc.id);
  }

  // 折叠 / 展开两侧栏：窗口小时把中间让给聊天
  $('#fold-left').onclick = () => { cdFold.left = !cdFold.left; saveFold(); applyFold(); };
  $('#fold-right').onclick = () => { cdFold.right = !cdFold.right; saveFold(); applyFold(); };
  applyFold();
  watchSlot();
  bindZoom();
  bindDeskSplitters();

  // AI 客服总闸：人不在时打开，手机端中继才让 AI 接管
  const paintAi = on => {
    const el = $('#ai-auto');
    if (!el) return;
    el.classList.toggle('on', !!on);
    el.querySelector('.ai-switch-state').textContent = on ? '开' : '关';
  };
  T.settings().then(s => paintAi(s && s['ai.auto'])).catch(() => {});
  $('#ai-auto').onclick = async e => {
    e.preventDefault();
    const next = !$('#ai-auto').classList.contains('on');
    const r = await T.aiAuto(next);
    paintAi(r && r.on);
    toast(r && r.on ? 'AI 客服已接管，手机端会自动回' : 'AI 客服已关，消息等你手动回', r && r.on ? 'ok' : '');
  };
  watchAiAuto();

  if (window.__DESK_WEB__) {
    // 网页端没有原生窗口，「切到前台 / 独立窗口」没有意义
    const focusBtn = $('#btn-focus');
    if (focusBtn) focusBtn.remove();
  }

  await loadQR();
  $('#btn-qr-refresh').onclick = loadQR;
  $('#qr-search').oninput = e => { qrFilter = e.target.value; renderQR(); };
  $('#qr-list').ondblclick = async e => {
    const item = e.target.closest('.qr-item');
    if (!item || !state.inboxAcc) return;
    const s = qrScripts.find(x => x.id === item.dataset.id);
    if (!s) return;
    // 网页端：直接塞进网页的输入框，换行原样保留
    if (window.__DESK_WEB__) {
      const ta = document.getElementById('wc-text');
      if (!ta || ta.disabled) { toast('先在中间点开一个会话', 'warn'); return; }
      const text = String(s.content || '').replace(/\r\n?/g, '\n');
      ta.value = ta.value.trim() ? (ta.value.replace(/\s+$/, '') + '\n' + text) : text;
      wc.draft = ta.value;
      ta.focus();
      ta.selectionStart = ta.selectionEnd = ta.value.length;
      toast('已填入回复框', 'ok');
      return;
    }
    const r = await D.fill(state.inboxAcc, s.content);
    if (r && r.ok === false) toast('没找到输入框，先在右边点开一个会话', 'warn');
    else if (r && r.kept === false) toast(`这条话术有 ${r.want} 行，输入框只收下 ${r.lines || 1} 行`, 'warn');
    else toast('已填进输入框，确认后发送', 'ok');
  };
  window.ondblclick = null;

  if (window.__DESK_WEB__) bindWebChat();
  syncChatRect();
  if (window.__DESK_WEB__) autoFoldNarrow();
}

/* 两侧栏折叠状态记在本地，下次进来还是你上次的样子 */
let cdFold = (() => {
  try { return Object.assign({ left: false, right: false }, JSON.parse(localStorage.getItem('chatdesk.fold') || '{}')); }
  catch (_) { return { left: false, right: false }; }
})();
function saveFold() {
  try { localStorage.setItem('chatdesk.fold', JSON.stringify(cdFold)); } catch (_) {}
}
function applyFold() {
  const desk = document.querySelector('.chatdesk');
  if (!desk) return;
  desk.classList.toggle('fold-left', !!cdFold.left);
  desk.classList.toggle('fold-right', !!cdFold.right);
  const fl = document.getElementById('fold-left');
  const fr = document.getElementById('fold-right');
  if (fl) fl.textContent = cdFold.left ? '»' : '«';
  if (fr) fr.textContent = cdFold.right ? '«' : '»';
  syncChatRect();
}

/* 网页版在 1024 这类窄一点的屏上，账号栏 224 + 话术栏 236 一挤，
   中间的聊天只剩一百多像素。窗口不够宽就自动收起账号栏，宽回去再还给你。 */
let autoFoldedLeft = false;
let mirrorFoldedRight = false;
function autoFoldNarrow() {
  const desk = document.querySelector('.chatdesk');
  if (!desk) return;
  const narrow = window.innerWidth < 1200;
  const folded = desk.classList.contains('fold-left');
  if (narrow && !folded) { autoFoldedLeft = true; cdFold.left = true; applyFold(); }
  else if (!narrow && autoFoldedLeft && folded) { autoFoldedLeft = false; cdFold.left = false; applyFold(); }
}
window.addEventListener('resize', () => { if (window.__DESK_WEB__) autoFoldNarrow(); });
// 浏览器地址栏出现/消失、窗口从别处拖过来时 resize 不一定来，再挂一层
try {
  window.matchMedia('(max-width: 1199px)').addEventListener('change', () => { if (window.__DESK_WEB__) autoFoldNarrow(); });
} catch (e) {}

/** 把聊天区矩形交给主进程，闲鱼视图就贴在这一块里 */
let slotRO = null;let chatSyncRaf = 0;

/* ── 待回复抽屉 ──
   抽屉是网页层，聊天是原生 WebContentsView，原生视图永远在最上面，
   z-index 再大也盖不住。所以打开抽屉 = 给聊天区让出抽屉那么宽，
   主进程把闲鱼视图缩到左边，抽屉就露出来了。 */
let drawerFoldSnap = null;

function setDrawer(open) {
  const desk = document.querySelector('.chatdesk');
  const drawer = document.getElementById('cd-drawer');
  if (!desk || !drawer) return;
  if (open) {
    if (!drawerFoldSnap) drawerFoldSnap = { left: !!cdFold.left, right: !!cdFold.right };
    // 抽屉占的是右侧快捷话术那块，先把右侧收起来；窗口不够宽连左栏也收
    const w = (document.getElementById('view') || {}).clientWidth || 0;
    cdFold.right = true;
    if (w < 1240) cdFold.left = true;
    drawer.hidden = false;
    desk.classList.add('drawer-open');
  } else {
    drawer.hidden = true;
    drawer.innerHTML = '';
    desk.classList.remove('drawer-open');
    if (drawerFoldSnap) {
      cdFold.left = drawerFoldSnap.left;
      cdFold.right = drawerFoldSnap.right;
      drawerFoldSnap = null;
    }
  }
  applyFold(); // 里面会 syncChatRect
}

function watchSlot() {
  const slot = document.getElementById('chat-slot');
  if (!slot) {
    if (slotRO) { slotRO.disconnect(); slotRO = null; }
    return;
  }
  if (slotRO) slotRO.disconnect();
  // ResizeObserver 比 window.resize 靠谱：折叠侧栏、窗口缩放、字体变化都会触发
  slotRO = new ResizeObserver(() => { syncChatRect(); scheduleZoomFit(); });
  slotRO.observe(slot);
}

/* ── 聊天区缩放 ────────────────────────────────────────────────
   闲鱼聊天页最小要 1040px 宽（再窄就横向溢出，发送按钮被挤出可视区）。
   1K 屏三块栏一占，聊天区常常只有 700-900，所以这里像浏览器一样按比例缩放
   WebContentsView：宽松模式 = 刚好放下（w/1040），也可以手动 +/- 或点回 100%。 */
const CHAT_MIN_W = 1040;
let zoomTimer = 0;
const zoom = { fit: true, factor: 1 };

function zoomStored() {
  try {
    const raw = JSON.parse(localStorage.getItem('desk.chatZoom') || 'null');
    if (raw && typeof raw === 'object') { zoom.fit = raw.fit !== false; zoom.factor = Number(raw.factor) || 1; }
  } catch (e) {}
}
function zoomSave() {
  try { localStorage.setItem('desk.chatZoom', JSON.stringify({ fit: zoom.fit, factor: zoom.factor })); } catch (e) {}
}
function fitFactor(w) {
  if (!w || w >= CHAT_MIN_W) return 1;
  // 往下取整，保证缩放后页面宽度 >= 1040，不然还是差一点点溢出
  return Math.max(0.4, Math.floor((w / CHAT_MIN_W) * 100) / 100);
}
function currentZoom() {
  const slot = document.getElementById('chat-slot');
  const w = slot ? slot.clientWidth : 0;
  return zoom.fit ? fitFactor(w) : zoom.factor;
}
function applyChatZoom() {
  const f = currentZoom();
  const accId = state.inboxAcc;
  const slot = document.getElementById('chat-slot');
  const w = slot ? slot.clientWidth : 0;
  // 网页版/手机布局里聊天区是 0 宽，没有真的视图可缩，别瞎调
  if (w > 200 && accId && state.route === 'inbox' && !window.__DESK_WEB__) {
    try { D.chatZoom(accId, f); } catch (e) {}
  }
  const label = document.getElementById('zoom-val');
  if (label) {
    label.textContent = Math.round(f * 100) + '%';
    const box = label.parentElement;
    if (box) {
      box.classList.toggle('on', zoom.fit);
      // 缩到 60% 以下就基本看不清了，提示用户去收栏，而不是一直硬缩
      box.classList.toggle('tight', f < 0.6);
      box.title = f < 0.6
        ? '聊天区太窄（闲鱼聊天页要 1040px 宽）。收起左边主菜单或右侧话术栏，能把它放回 100%'
        : '闲鱼聊天页最小要 1040px 宽，这里按需要缩放它，跟浏览器 Ctrl +/- 一样';
    }
  }
  const fitBtn = document.getElementById('zoom-fit');
  if (fitBtn) {
    fitBtn.classList.toggle('on', zoom.fit);
    // 按钮写的是“点了会变成什么”，不是当前状态，省得用户猜
    fitBtn.textContent = zoom.fit ? '100%' : '适应';
    fitBtn.title = zoom.fit
      ? '正在跟着聊天区宽度缩放；点一下回到 100% 原始大小（宽了会横向滚动）'
      : '自动缩放到刚好放进聊天区，页面排版不变，跟浏览器 Ctrl+- 一样';
  }
}
function scheduleZoomFit() {
  if (!zoom.fit) return;
  clearTimeout(zoomTimer);
  zoomTimer = setTimeout(applyChatZoom, 120);
}
function bindZoom() {
  const out = document.getElementById('zoom-out');
  const inn = document.getElementById('zoom-in');
  const fit = document.getElementById('zoom-fit');
  if (!out || !inn) return;
  const set = (f) => { zoom.fit = false; zoom.factor = Math.min(1.6, Math.max(0.4, Math.round(f * 100) / 100)); zoomSave(); applyChatZoom(); };
  out.onclick = () => set(currentZoom() - 0.1);
  inn.onclick = () => set(currentZoom() + 0.1);
  if (fit) fit.onclick = () => { zoom.fit = !zoom.fit; zoom.factor = zoom.fit ? zoom.factor : 1; zoomSave(); applyChatZoom(); };
  applyChatZoom();
}

/* ── 三块栏拖宽度 ──────────────────────────────────────────────
   WebContentsView 是原生子窗口，鼠标划到聊天区就被它接走了，
   所以拖拽期间先让主进程把聊天视图挪走（chat:ghost），松手再摆回来。 */
function bindSplitter(el, opts) {
  if (!el || el.__splitBound) return;
  el.__splitBound = true;
  const sign = opts.sign === -1 ? -1 : 1;   // 分隔条在面板右边缘的，拖动方向要反过来
  let dragging = false, startX = 0, startW = 0;
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    dragging = true; startX = e.clientX; startW = opts.get();
    document.body.classList.add('splitting');
    try { el.setPointerCapture(e.pointerId); } catch (err) {}
    if (!window.__DESK_WEB__ && D.chatGhost) { try { D.chatGhost(true); } catch (err) {} }
  });
  el.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const next = opts.clamp(startW + sign * (e.clientX - startX));
    opts.set(next);
    syncChatRect();
  });
  const end = () => {
    if (!dragging) return;
    dragging = false;
    document.body.classList.remove('splitting');
    if (!window.__DESK_WEB__ && D.chatGhost) { try { D.chatGhost(false); } catch (err) {} }
    opts.save(opts.get());
    syncChatRect();
    scheduleZoomFit();
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('lostpointercapture', end);
}

/* 主菜单：折叠 / 拖宽度 */
let railMin = false, railW = 208, accW = 224, scriptsW = 236;

function panesStored() {
  const num = (v, d) => { const n = parseInt(v || '', 10); return Number.isFinite(n) ? n : d; };
  try {
    railMin = localStorage.getItem('desk.railMin') === '1';
    railW = Math.max(150, Math.min(340, num(localStorage.getItem('desk.railW'), 208)));
    accW = Math.max(168, Math.min(460, num(localStorage.getItem('desk.accW'), 224)));
    scriptsW = Math.max(150, Math.min(460, num(localStorage.getItem('desk.scriptsW'), 236)));
  } catch (e) {}
}

function applyRail() {
  const app = document.querySelector('.app');
  if (!app) return;
  app.classList.toggle('rail-min', !!railMin);
  // 折叠时就写死 56，别留旧宽度，不然 CSS 里的图标栏规则会被行内样式压住
  app.style.setProperty('--rail-w', (railMin ? 56 : railW) + 'px');
  const btn = document.getElementById('rail-fold');
  if (btn) {
    btn.textContent = railMin ? '»' : '«';
    btn.title = railMin ? '展开主菜单' : '收起主菜单（把宽度让给聊天）';
  }
}
function bindRail() {
  const btn = document.getElementById('rail-fold');
  if (btn) btn.onclick = () => { railMin = !railMin; try { localStorage.setItem('desk.railMin', railMin ? '1' : '0'); } catch (e) {} applyRail(); syncChatRect(); scheduleZoomFit(); };
  const sp = document.getElementById('split-rail');
  bindSplitter(sp, {
    get: () => railW,
    clamp: (w) => Math.max(150, Math.min(340, w)),
    set: (w) => { railW = w; if (railMin) { railMin = false; try { localStorage.setItem('desk.railMin', '0'); } catch (e) {} } applyRail(); },
    save: (w) => { try { localStorage.setItem('desk.railW', String(w)); } catch (e) {} },
  });
  applyRail();
}

/* 账号栏 / 话术栏 */
function applyPanes() {
  const desk = document.querySelector('.chatdesk');
  if (!desk) return;
  desk.style.setProperty('--acc-w', accW + 'px');
  desk.style.setProperty('--scripts-w', scriptsW + 'px');
}
function bindDeskSplitters() {
  const desk = document.querySelector('.chatdesk');
  if (!desk) return;
  const avail = () => ((document.getElementById('view') || {}).clientWidth || window.innerWidth) - (railMin ? 56 : railW);
  const MIN_CHAT = 320;
  // 中间聊天区至少留 MIN_CHAT；但算出来的上限不能低于下限，也不能小于当前宽度
  // （窗口本来就窄的时候，往右拖不该把栏“缩”一下，那就保持原样）
  const roomFor = (other, lo, cur) => Math.max(lo, Math.min(420, avail() - other - MIN_CHAT), cur);
  bindSplitter(document.getElementById('split-acc'), {
    get: () => accW,
    clamp: (w) => Math.max(168, Math.min(roomFor(scriptsW, 168, accW), w)),
    set: (w) => { accW = w; desk.style.setProperty('--acc-w', w + 'px'); },
    save: (w) => { try { localStorage.setItem('desk.accW', String(w)); } catch (e) {} },
  });
  bindSplitter(document.getElementById('split-scripts'), {
    get: () => scriptsW,
    // 分隔条在话术栏左边缘：鼠标往右拖 = 变窄，所以 sign 取反
    sign: -1,
    clamp: (w) => Math.max(150, Math.min(roomFor(accW, 150, scriptsW), w)),
    set: (w) => { scriptsW = w; desk.style.setProperty('--scripts-w', w + 'px'); },
    save: (w) => { try { localStorage.setItem('desk.scriptsW', String(w)); } catch (e) {} },
  });
  applyPanes();
}


function syncChatRect() {
  cancelAnimationFrame(chatSyncRaf);
  chatSyncRaf = requestAnimationFrame(() => {
    const slot = document.getElementById('chat-slot');
    if (!slot || !state.inboxAcc) {
      D.layout({ x: 0, y: 0, width: 0, height: 0 });
      return;
    }
    const r = slot.getBoundingClientRect();
    D.layout({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });
    // 换号/重新贴合后视图可能是一张新 webContents，缩放得再套一次
    applyChatZoom();
  });
}

window.addEventListener('resize', () => { if (state.route === 'inbox') syncChatRect(); });

// AI 开关是全局的：任何地方改了，聊天页的开关跟着变
let aiAutoWatched = false;
function watchAiAuto() {
  if (aiAutoWatched) return;
  aiAutoWatched = true;
  if (D.onAiAuto) {
    D.onAiAuto(({ on }) => {
      const el = document.getElementById('ai-auto');
      if (!el) return;
      el.classList.toggle('on', !!on);
      const s = el.querySelector('.ai-switch-state');
      if (s) s.textContent = on ? '开' : '关';
    });
  }
}

async function loadQR() {
  if (!state.inboxAcc) { qrScripts = []; renderQR(); return; }
  try { qrScripts = await D.scriptsForAccount(state.inboxAcc); } catch (e) { qrScripts = []; }
  renderQR();
}

function renderQR() {
  const list = $('#qr-list');
  if (!list) return;
  if (!state.inboxAcc) { list.innerHTML = '<div class="cd-empty-inline">先选左边一个号</div>'; return; }
  const kw = qrFilter.trim();
  const items = qrScripts.filter(s => !kw || String(s.content).includes(kw) ||
    (s.keywords || []).some(k => String(k).includes(kw)));
  if (!items.length) { list.innerHTML = '<div class="cd-empty-inline">这个号没有可用话术<br>去「话术库」加几条</div>'; return; }
  const labels = { account: '本号专用', group: '分组', shared: '共享' };
  let html = '', last = '';
  for (const s of items) {
    if (s.scope !== last) { html += `<div class="qr-group">${esc(labels[s.scope] || s.scope)}</div>`; last = s.scope; }
    html += `<div class="qr-item" data-id="${esc(s.id)}" title="双击填入输入框">
      <div class="qr-text">${esc(s.content)}</div>
      ${(s.keywords || []).length ? `<div class="qr-kw">${esc((s.keywords || []).join(' · '))}</div>` : ''}
    </div>`;
  }
  list.innerHTML = html;
}

/* ══════════════════ 网页端聊天台 ══════════════════
   浏览器里没有原生闲鱼 WebContentsView，但读会话(msg:thread/msg:peek)和发消息(msg:send)
   都是主进程里的普通 handler，网页通过 /api/call 调的是同一份代码 —— 所以网页端是真能收发的，
   不是只读列表。真正的闲鱼网页跑在桌面端，所以前提是那个号在桌面端登录着。
   轮询用 msg:peek：只读当前屏上的会话，不会把桌面端的会话顶掉。 */
const wc = {
  accId: '', nick: '', key: '', msgs: [], loading: false, err: '', timer: 0, sending: false, draft: '',
  mirror: false, frameW: 0, frameH: 0, gotFrame: false, pingTimer: 0,
  item: null,
};

/* 客人问的是哪个链接：原生页面给 itemId/商品图/售价/城市，本地票源库按 itemId 补
   演出名/场次/场馆/票档。这张卡就是客服“一眼看清问的是哪场票”的入口。 */
function wcItemHtml() {
  if (!wc.nick) return '';
  const it = wc.item;
  if (!it || !it.itemId) {
    return `<div class="wc-item-none">这个会话还没读到商品链接 —— 桌面端把会话点开一次，或点右上「重新读取」</div>`;
  }
  // 票源库里没这链接时，退回闲鱼商品卡上抓到的那行文案（纯价格/城市的不算文案）
  const scraped = String(it.text || '').replace(/[¥￥\d.,\s·\-:：]/g, '');
  const name = it.event || it.title || (scraped.length >= 3 ? it.text : '') || `闲鱼商品 ${it.itemId}`;
  const meta = [it.session, it.venue || it.city].filter(Boolean).join(' · ');
  const tiers = (it.tiers || []).filter(t => t.zone || t.face);
  const thumb = it.img
    ? `<img class="wc-item-img" src="${esc(it.img)}" alt="" referrerpolicy="no-referrer" loading="lazy" onerror="this.classList.add('ph');this.removeAttribute('src')">`
    : `<div class="wc-item-img ph">无图</div>`;
  return `<div class="wc-item-card">
    ${thumb}
    <div class="wc-item-main">
      <div class="wc-item-name" title="${esc(name)}">${esc(name)}</div>
      <div class="wc-item-meta">${meta ? esc(meta) : '未在本地票源库匹配到这条链接'}${
        it.price ? ` · 链接标价 <b>¥${esc(it.price)}</b>` : ''}${it.matched ? ' · 票源库已匹配' : ''}</div>
      ${tiers.length ? `<div class="wc-item-tiers">${tiers.map(t =>
        `<span class="wc-tier">${esc(t.zone || '票档')}<b>¥${esc(String(t.face || 0))}</b>${
          t.floor && t.floor !== t.face ? `<i>底价 ¥${esc(String(t.floor))}</i>` : ''}</span>`).join('')}</div>` : ''}
    </div>
    <div class="wc-item-ops">
      <button class="wc-mini" id="wc-item-copy" title="复制商品链接">复制链接</button>
      <a class="wc-mini" id="wc-item-open" href="${esc(it.href || ('https://www.goofish.com/item?id=' + it.itemId))}"
         target="_blank" rel="noreferrer">打开 ›</a>
    </div>
  </div>`;
}

function wcPaintItem() {
  const box = document.getElementById('wc-item');
  if (!box) return;
  box.innerHTML = wcItemHtml();
}

function wcConvs() {
  return (state.inbox || [])
    // 桌面端列表里翻不到的旧会话（missingAt）就别摆出来让人点了；
    // 有未读的照旧留着 —— 未读消息不能因为翻不到就藏起来
    .filter(x => x.accId === state.inboxAcc && (!x.missingAt || x.unread))
    .slice(0, 100);
}

function wcConvListHtml() {
  const convs = wcConvs();
  if (!convs.length) return `<div class="wc-empty sm">这个号还没有会话<br>等它在桌面端收一次消息</div>`;
  return convs.map(c => {
    const hasItem = c.itemImg || c.itemEvent || c.itemText || c.itemPrice;
    const label = c.itemEvent || c.itemText || '已关联商品链接';
    const showPrice = c.itemPrice && !String(label).includes(c.itemPrice);
    const it = hasItem
      ? `<div class="wc-conv-item">
           ${c.itemImg ? `<img src="${esc(c.itemImg)}" alt="" referrerpolicy="no-referrer" loading="lazy" onerror="this.remove()">` : ''}
           <span>${esc(label)}${showPrice ? ` · ¥${esc(c.itemPrice)}` : ''}</span>
         </div>` : '';
    return `
    <div class="wc-conv${wc.accId === state.inboxAcc && c.nick === wc.nick ? ' active' : ''}"
         data-nick="${esc(c.nick || '')}" data-key="${esc(c.key || '')}" data-hint="${esc(String(c.preview || '').slice(0, 24))}">
      <div class="wc-conv-top">
        <span class="wc-nick">${esc(c.nick || '')}</span>
        <span class="wc-time">${esc(c.timeLabel || (c.ts ? timeAgo(c.ts) : ''))}</span>
      </div>
      ${it}
      <div class="wc-prev">${esc(String(c.preview || '').slice(0, 60) || '（暂无消息）')}</div>
      ${c.unread ? `<span class="wc-badge">${c.unread > 99 ? '99+' : c.unread}</span>` : ''}
    </div>`;
  }).join('');
}

function wcThreadHtml() {
  if (!wc.nick) {
    return `<div class="wc-empty">左边点一个会话，这边就能看消息、直接回复。
      <div class="wc-empty-tip">网页端发消息用的还是桌面端那个号的登录态，桌面端别关。</div></div>`;
  }
  if (wc.loading) return `<div class="wc-empty">正在读取「${esc(wc.nick)}」的会话…</div>`;
  if (wc.err) return `<div class="wc-empty warn">${esc(wc.err)}
      <div class="wc-empty-tip">点右上角「重新读取」再试；还不行就去桌面端把这个会话点开一次。</div></div>`;
  if (!wc.msgs.length) return `<div class="wc-empty">没读到消息。这个会话可能还没在桌面端点开过。</div>`;
  return wc.msgs.map(m => {
    const me = m.dir === 'seller' || m.from === 'me' || m.role === 'me' || m.self;
    return `<div class="wc-msg ${me ? 'me' : 'them'}">
      <div class="wc-bubble">${esc(m.text || m.content || '')}</div>
      ${m.time && !m.label ? `<div class="wc-mt">${esc(m.time)}</div>` : ''}
    </div>`;
  }).join('');
}

function webChatSlotHtml(acc) {
  if (wc.accId !== state.inboxAcc) { stopWCPoll(); wc.accId = state.inboxAcc; wc.nick = ''; wc.key = ''; wc.msgs = []; wc.err = ''; }
  return `
  <div class="webchat${wc.nick ? ' conv-open' : ''}" id="webchat">
    <aside class="wc-list">
      <div class="wc-lh">
        <div class="wc-lh-t"><strong>${acc ? esc(acc.nick || acc.name || '') : '未选账号'}</strong>
          <span class="wc-muted">${wcConvs().length} 个会话</span></div>
        <button class="wc-mini" id="wc-list-refresh">刷新</button>
      </div>
      <div class="wc-convs" id="wc-convs">${wcConvListHtml()}</div>
    </aside>
    <section class="wc-main">
      <div class="wc-head">
        <button class="wc-mini wc-back" id="wc-back">‹ 会话</button>
        <div class="wc-head-l">
          <b id="wc-title">${wc.nick ? esc(wc.nick) : '选一个会话'}</b>
          <span class="wc-muted" id="wc-sub">${wc.nick ? esc(accName(state.inboxAcc)) : ''}</span>
        </div>
        <div class="wc-head-btns">
          <button class="wc-mini" id="wc-mode" ${wc.nick ? '' : 'disabled'}>${wc.mirror ? '简洁模式' : '原生窗口'}</button>
          <button class="wc-mini" id="wc-resync" ${wc.nick ? '' : 'disabled'}>重新读取</button>
        </div>
      </div>
      <div class="wc-item" id="wc-item">${wcItemHtml()}</div>
      <div class="wc-thread" id="wc-thread" ${wc.mirror ? 'hidden' : ''}>${wcThreadHtml()}</div>
      <div class="wc-mirror" id="wc-mirror" ${wc.mirror ? '' : 'hidden'}>
        <img id="wc-mirror-img" alt="桌面端原生窗口" tabindex="0">
        <div class="wc-mirror-tip" id="wc-mirror-tip">正在连接桌面端画面…</div>
      </div>
      <div class="wc-composer">
        <textarea id="wc-text" class="wc-ta" ${wc.nick ? '' : 'disabled'}
          placeholder="${wc.nick ? '输入回复…Enter 发送，Shift+Enter 换行' : '先点左边一个会话'}">${esc(wc.draft || '')}</textarea>
        <div class="wc-actions">
          <button class="wc-mini" id="wc-ai" ${wc.nick ? '' : 'disabled'}>AI 拟稿</button>
          <span class="wc-hint" id="wc-hint"></span>
          <button class="btn primary sm" id="wc-send" ${wc.nick ? '' : 'disabled'}>发送</button>
        </div>
      </div>
    </section>
  </div>`;
}

function wcPaintThread() {
  const t = document.getElementById('wc-thread');
  if (!t) return;
  const near = t.scrollHeight - t.scrollTop - t.clientHeight < 90;
  t.innerHTML = wcThreadHtml();
  if (near || wc.loading) t.scrollTop = 1e6;
}

function wcPaintHead() {
  const a = document.getElementById('wc-title');
  const b = document.getElementById('wc-sub');
  if (a) a.textContent = wc.nick || '选一个会话';
  if (b) b.textContent = wc.nick ? accName(state.inboxAcc) : '';
  const root = document.getElementById('webchat');
  if (root) root.classList.toggle('conv-open', !!wc.nick);
  const ta = document.getElementById('wc-text');
  const sb = document.getElementById('wc-send');
  const ai = document.getElementById('wc-ai');
  const rs = document.getElementById('wc-resync');
  const md = document.getElementById('wc-mode');
  const on = !!wc.nick;
  [ta, sb, ai, rs, md].forEach(el => { if (el) el.disabled = !on; });
  if (ta) ta.placeholder = on ? '输入回复…Enter 发送，Shift+Enter 换行' : '先点左边一个会话';
  wcPaintMirror();
}

function wcPaintList() {
  const l = document.getElementById('wc-convs');
  if (l) l.innerHTML = wcConvListHtml();
  wcPaintHead();
}

/* ── 原生窗口镜像：把桌面端那块闲鱼视图按帧投过来 ── */
function wcPaintMirror() {
  const th = document.getElementById('wc-thread');
  const mi = document.getElementById('wc-mirror');
  const btn = document.getElementById('wc-mode');
  const tip = document.getElementById('wc-mirror-tip');
  const root = document.getElementById('webchat');
  if (root) root.classList.toggle('mirror-on', !!wc.mirror);
  if (th) th.hidden = !!wc.mirror;
  if (mi) mi.hidden = !wc.mirror;
  if (btn) btn.textContent = wc.mirror ? '简洁模式' : '原生窗口';
  if (tip) tip.style.display = wc.mirror && !wc.gotFrame ? '' : 'none';
}

// 上次记住的模式优先；没选过一律简洁模式（原生投屏会触发风控验证，只留给主动尝鲜的）
function wantNative() {
  if (innerWidth < 900) return false;
  try { return localStorage.getItem('xdesk.wcMode') === 'native'; } catch (e) { return false; }
}

function wcOnFrame(f) {
  if (!f || !f.acc || f.acc !== wc.accId || !wc.mirror) return;
  const img = document.getElementById('wc-mirror-img');
  if (!img) return;
  wc.lastImg = f.img;
  wc.frameW = f.w || wc.frameW;
  wc.frameH = f.h || wc.frameH;
  wc.gotFrame = true;
  img.src = 'data:image/jpeg;base64,' + f.img;
  const tip = document.getElementById('wc-mirror-tip');
  if (tip) tip.style.display = 'none';
}

async function wcMirrorOn() {
  if (!wc.nick) return;
  wc.mirror = true;
  wc.gotFrame = false;
  try { localStorage.setItem('xdesk.wcMode', 'native'); } catch (e) {}
  wcPaintMirror();
  wcBindMirrorInput();
  // 看原生画面时把右边话术栏收起来，画面能大一圈（只动网页这边的布局，
  // 不会去改桌面端那个原生视图的尺寸，免得两边抢着摆窗口）
  if (window.innerWidth >= 900 && !cdFold.right) {
    mirrorFoldedRight = true;
    cdFold.right = true;
    applyFold();
  }
  stopWCPoll();
  const acc = wc.accId;
  wcHint('正在接桌面端画面…');
  const r = await D.mirrorStart(acc).catch(() => null);
  if (!wc.mirror || acc !== wc.accId) return;
  if (!r || !r.ok) {
    const why = {
      window_not_open: '桌面端起不来这个号的窗口（账号被删了？）',
      debugger_busy: '桌面端正开着这个窗口的开发者工具，先关掉',
      attach_failed: '桌面端拒绝投屏',
    }[r && r.reason] || (r && r.reason) || '连不上';
    wc.mirror = false;
    wcPaintMirror();
    startWCPoll();
    wcHint('原生画面打不开：' + why, 'warn');
    return;
  }
  wcHint('画面已连上，点图里的地方可以直接操作', 'ok');
  setTimeout(() => { if (wc.mirror) wcHint(''); }, 5000);
  clearInterval(wc.pingTimer);
  wc.pingTimer = setInterval(() => {
    if (!wc.mirror || !wc.accId) return;
    D.mirrorPing(wc.accId).then((p) => {
      // 桌面端 90 秒没动静会自己停；这边发现停了就把按钮交还给用户重连
      if (wc.mirror && p && p.on === false) {
        wc.mirror = false;
        wcPaintMirror();
        startWCPoll();
        wcHint('画面停了（桌面端闲置自动关），点「原生窗口」重连', 'warn');
      }
    }).catch(() => {});
  }, 10000);
}

function wcMirrorOff() {
  const acc = wc.accId;
  const was = wc.mirror;
  wc.mirror = false;
  wc.gotFrame = false;
  wc.lastImg = '';
  clearInterval(wc.pingTimer);
  wc.pingTimer = 0;
  if (mirrorFoldedRight) { mirrorFoldedRight = false; cdFold.right = false; applyFold(); }
  wcPaintMirror();
  if (was && acc) D.mirrorStop(acc).catch(() => {});
  startWCPoll();
}

function wcBindMirrorInput() {
  const img = document.getElementById('wc-mirror-img');
  if (!img || img.dataset.bound) return;
  img.dataset.bound = '1';
  if (wc.mirror && wc.lastImg) { img.src = 'data:image/jpeg;base64,' + wc.lastImg; }
  const pos = (e) => {
    const r = img.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, dw: r.width, dh: r.height };
  };
  img.addEventListener('click', (e) => {
    if (!wc.mirror) return;
    img.focus();
    D.mirrorInput({ accountId: wc.accId, kind: 'click', ...pos(e) }).catch(() => {});
  });
  img.addEventListener('wheel', (e) => {
    if (!wc.mirror) return;
    e.preventDefault();
    D.mirrorInput({ accountId: wc.accId, kind: 'wheel', ...pos(e), dy: e.deltaY, dx: e.deltaX }).catch(() => {});
  }, { passive: false });
  img.addEventListener('keydown', (e) => {
    if (!wc.mirror) return;
    const printable = e.key.length === 1 && /^[\x20-\x7e]$/.test(e.key);
    const special = ['Enter', 'Backspace', 'Tab', 'Escape'].includes(e.key);
    if (!printable && !special) {
      if (e.key.length === 1) wcHint('原生画面里只能打英文数字，中文请用下面的输入框', 'warn');
      return;
    }
    e.preventDefault();
    D.mirrorInput({
      accountId: wc.accId, kind: 'key', key: e.key,
      shift: e.shiftKey, ctrl: e.metaKey || e.ctrlKey, alt: e.altKey,
    }).catch(() => {});
  });
}

/* 网页端只有列表和角标需要跟着推送刷新，绝对不能整页重绘（会清掉正在打的字） */function paintLiveBadges() {
  const unreadOf = id => (state.inbox || []).filter(i => i.accId === id).reduce((n, i) => n + (i.unread || 0), 0);
  $$('.cd-acc').forEach(el => {
    const n = unreadOf(el.dataset.acc);
    let tag = el.querySelector('.tag.red');
    if (n) {
      if (tag) tag.textContent = n;
      else {
        tag = document.createElement('span');
        tag.className = 'tag red';
        tag.textContent = n;
        const x = el.querySelector('.cd-acc-x');
        el.insertBefore(tag, x || null);
      }
    } else if (tag) tag.remove();
  });
}

function wcHint(msg, kind) {
  const el = document.getElementById('wc-hint');
  if (!el) return;
  el.textContent = msg || '';
  el.className = 'wc-hint' + (kind ? ' ' + kind : '');
}

function stopWCPoll() {
  if (wc.timer) { clearInterval(wc.timer); wc.timer = 0; }
}

function startWCPoll() {
  stopWCPoll();
  if (!wc.nick) return;
  wc.timer = setInterval(async () => {
    if (state.route !== 'inbox' || !wc.nick) return stopWCPoll();
    if (document.visibilityState === 'hidden') return;
    if (wc.sending) return;
    const acc = wc.accId, nick = wc.nick;
    const r = await D.peek(acc).catch(() => null);
    // 桌面端当前屏上的不是这个会话（客服在桌面上切走了），就别用别人的消息覆盖
    if (!r || !r.ok || !r.peek) return;
    if (acc !== wc.accId || nick !== wc.nick) return;
    if (r.nick && r.nick !== nick) return;
    const arr = r.thread || [];
    // 商品卡也可能在轮询里第一次读到（比如客服刚在桌面端点开这个会话）
    if (r.item && r.item.itemId && (!wc.item || wc.item.itemId !== r.item.itemId || !wc.item.img)) {
      const merged = { ...(wc.item || {}), ...r.item };
      if (JSON.stringify(merged) !== JSON.stringify(wc.item)) { wc.item = merged; wcPaintItem(); }
    }
    if (JSON.stringify(arr.map(x => x.text)) === JSON.stringify(wc.msgs.map(x => x.text))) return;
    wc.msgs = arr;
    wc.err = '';
    wcPaintThread();
  }, 6000);
}

async function openWebConv(nick, key, hint, attempt = 0) {
  if (!nick) return;
  if (wc.mirror) wcMirrorOff();
  wc.accId = state.inboxAcc;
  wc.nick = nick;
  wc.key = key || `${wc.accId}|${nick}`;
  wc.msgs = [];
  wc.err = '';
  wc.item = null;
  wc.loading = true;
  if (!attempt) {
    wc.draft = '';
    const oldTa = document.getElementById('wc-text');
    if (oldTa) oldTa.value = '';
    const wcr = document.getElementById('webchat');
    if (wcr) wcr.classList.add('conv-open');
    wcPaintList();
  }
  wcPaintThread();
  wcHint('正在读取会话…');

  if (!attempt) {
    // 点开就清这个会话的未读（只清这一条，不殃及同号其它会话）
    try { await D.readOne(wc.key, wc.accId); } catch (e) {}
  }
  let r = null;
  // 会话排得很靠后时，桌面端要一屏一屏往下翻才能挂载到目标行，可能要好几秒：
  // 2.5 秒还没回来就换个说法，别让人以为卡死了
  const slowTimer = setTimeout(() => {
    if (wc.loading && nick === wc.nick) wcHint('这个会话排在列表比较靠后，正在桌面端往下翻…');
  }, 2500);
  try { r = await D.thread(wc.accId, nick, hint); } catch (e) { r = { ok: false, reason: 'error' }; }
  clearTimeout(slowTimer);
  if (nick !== wc.nick) return;
  // 这个号还没在桌面端开过：主进程在后台拉它（约 10 秒），隔几秒自己再来问一次，
  // 别让客服对着转圈等 20 秒
  if (r && r.reason === 'booting') {
    if (attempt < 6) {
      wcHint('这个号还没在桌面端打开，正在后台拉起来（约 10 秒）…');
      wc.err = '';
      wcPaintThread();
      setTimeout(() => { if (wc.nick === nick) openWebConv(nick, key, hint, attempt + 1); }, 3500);
      return;
    }
    wc.loading = false;
    wc.err = '这个号一直没打开成功，去桌面端看看是不是掉登录了';
    wcPaintThread(); wcHint('');
    return;
  }
  wc.loading = false;
  if (nick !== wc.nick) return;
  if (r && r.ok && r.opened !== false) {
    wc.msgs = r.thread || [];
    wc.err = '';
  } else if (r && r.ok && r.opened === false) {
    if (r.why === 'list_empty') {
      wc.err = '这个号的会话列表还没加载出来（网页端刚把它在后台拉起来）\n过几秒点右上「重新读取」再试一次';
    } else {
      wc.err = '桌面端列表里没找到「' + nick + '」\n这个会话排在很后面（列表要往下滚才加载），或者早就不在桌面端列表里了';
    }
  } else if (r && r.reason === 'window_not_open') {
    wc.err = '这个号在桌面端还没打开（可能没登录），先去桌面端点开它一次';
  } else {
    wc.err = '读取超时，桌面端可能正忙';
  }
  wcPaintThread();
  wcHint('');
  startWCPoll();
  const ta = document.getElementById('wc-text');
  if (ta) ta.focus();
  // 这个客人问的是哪个链接 —— 右上「商品卡」就靠它
  if (r && r.ok) { wc.item = r.item || null; wcPaintItem(); }
  // 上次选的是「原生窗口」就接着用原生窗口（窄屏自动退回简洁模式）
  if (wantNative()) setTimeout(() => { if (wc.nick === nick && !wc.mirror) wcMirrorOn(); }, 260);
}

async function wcSend() {
  if (!wc.nick || wc.sending) return;
  const ta = document.getElementById('wc-text');
  if (!ta) return;
  const text = String(ta.value || '').replace(/\r\n?/g, '\n').trim();
  if (!text) return;
  wc.sending = true;
  wcHint('发送中…');
  const acc = wc.accId, nick = wc.nick;
  const key = wc.key || `${acc}|${nick}`;
  let r = null;
  try { r = await D.send(acc, nick, text, key, false); } catch (e) { r = { ok: false, reason: 'network' }; }
  wc.sending = false;
  if (nick !== wc.nick) return;
  if (r && r.ok) {
    ta.value = '';
    wc.draft = '';
    // 回执里带的是最近 6 条；比手上少就只追加，别把翻过的历史抹掉
    if (Array.isArray(r.thread) && r.thread.length > wc.msgs.length) wc.msgs = r.thread;
    else wc.msgs = wc.msgs.concat([{ dir: 'seller', text }]);
    wc.err = '';
    wcPaintThread();
    wcHint('已发送', 'ok');
  } else {
    const why = {
      window_not_open: '这个号的窗口没在桌面端打开',
      timeout: '桌面端 15 秒没回应，去桌面端看一眼',
      conv_not_found: '桌面端会话列表里没找到这个人',
      no_input: '没找到闲鱼的输入框',
      input_still_has_text: '发出去后输入框里还有残留文字，去桌面端确认下',
      network: '和桌面端断开了',
    }[r && r.reason] || (r && r.reason) || '发送失败';
    wcHint('没发出去：' + why, 'warn');
  }
  setTimeout(() => { if (!wc.sending) wcHint(''); }, 5000);
  const t2 = document.getElementById('wc-text');
  if (t2) t2.focus();
}

/* 手机窄屏：会话列表和聊天不能同时占着一屏，点开会话就把列表收起来，
   左上角留个「‹ 会话」退回去 */
function wcBack() {
  stopWCPoll();
  if (wc.mirror) wcMirrorOff();
  wc.nick = '';
  wc.key = '';
  wc.msgs = [];
  wc.err = '';
  wc.draft = '';
  wc.loading = false;
  const ta = document.getElementById('wc-text');
  if (ta) ta.value = '';
  const root = document.getElementById('webchat');
  if (root) root.classList.remove('conv-open');
  wcPaintList();
  wcPaintThread();
  wcHint('');
}

async function wcAi() {
  if (!wc.nick) return;
  const ta = document.getElementById('wc-text');
  const it = (state.inbox || []).find(x => x.accId === wc.accId && x.nick === wc.nick);
  const last = [...wc.msgs].reverse().find(m => !(m.dir === 'seller' || m.from === 'me' || m.self));
  const seed = (ta && ta.value.trim()) || (last && last.text) || (it && it.preview) || '';
  if (!seed) { wcHint('先有客户的消息才能拟稿', 'warn'); return; }
  wcHint('AI 正在拟稿…');
  let r = null;
  try { r = await D.aiSuggest(wc.key, seed, wc.accId, []); } catch (e) { r = null; }
  if (!r || !r.reply) {
    wcHint((r && (r.reason || r.note)) || 'AI 没给出可用文案', 'warn');
    setTimeout(() => wcHint(''), 5000);
    return;
  }
  if (ta) { ta.value = r.reply; wc.draft = r.reply; ta.focus(); }
  const tagMap = { auto: '可自动发', draft: '建议人工确认', handoff: '建议转人工' };
  wcHint('AI 拟稿：' + (tagMap[r.decision] || r.decision || '已填入'), 'ok');
}

function bindWebChat() {
  stopWCPoll();
  const root = document.getElementById('webchat');
  if (!root) return;
  /* 用事件委托：会话列表会被推送定时重绘，直接绑在节点上的 onclick 会被 innerHTML 冲掉 */
  root.onclick = (e) => {
    const conv = e.target.closest('.wc-conv');
    if (conv && conv.dataset.nick) {
      openWebConv(conv.dataset.nick, conv.dataset.key, conv.dataset.hint || '');
      return;
    }
    const btn = e.target.closest('button');
    if (!btn || btn.disabled) return;
    if (btn.id === 'wc-send') wcSend();
    else if (btn.id === 'wc-ai') wcAi();
    else if (btn.id === 'wc-back') wcBack();
    else if (btn.id === 'wc-mode') {
      if (wc.mirror) { wcMirrorOff(); try { localStorage.setItem('xdesk.wcMode', 'chat'); } catch (e) {} }
      else { try { localStorage.setItem('xdesk.wcMode', 'native'); } catch (e) {} wcMirrorOn().catch(() => {}); }
    }
    else if (btn.id === 'wc-resync') openWebConv(wc.nick, wc.key);
    else if (btn.id === 'wc-list-refresh') wcRefreshList(btn);
    else if (btn.id === 'wc-item-copy') {
      const it = wc.item || {};
      const link = it.href || (it.itemId ? `https://www.goofish.com/item?id=${it.itemId}` : '');
      if (!link) return;
      navigator.clipboard?.writeText(link).then(() => wcHint('商品链接已复制：' + link, 'ok'))
        .catch(() => wcHint('复制失败，手动选中吧：' + link, 'warn'));
    }
  };
  const ta = document.getElementById('wc-text');
  if (ta) {
    ta.oninput = () => { wc.draft = ta.value; };
    ta.onkeydown = e => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        wcSend();
      }
    };
  }
  if (wc.nick && wc.accId === state.inboxAcc) { wcPaintThread(); startWCPoll(); }
  wcPaintMirror();
  wcBindMirrorInput();
  if (wc.mirror && wc.nick && !wc.gotFrame && wc.lastImg) {
    // 整块 DOM 被重绘过，先用上一帧顶住，别闪一下变白
    const img = document.getElementById('wc-mirror-img');
    if (img) img.src = 'data:image/jpeg;base64,' + wc.lastImg;
  }
}

async function wcRefreshList(btn) {
  if (btn) btn.disabled = true;
  try {
    const d = await D.accounts();
    if (d) {
      state.accounts = d.accounts || state.accounts;
      state.runtime = d.runtime || state.runtime;
      state.inbox = d.inbox || state.inbox;
    }
    wcPaintList();
    paintLiveBadges();
  } catch (e) {}
  if (btn) btn.disabled = false;
}

/** 待回复抽屉：AI 已经写好草稿的那几条，点一条看上下文、改完发出去 */
function openPendingDrawer() {
  const drawer = $('#cd-drawer');
  if (!drawer) return;
  const list = state.inbox.filter(i => i.unread > 0);
  setDrawer(true);
  drawer.innerHTML = `
    <div class="cd-drawer-head">
      <strong>待回复 ${list.length}</strong>
      <button class="btn tiny ghost" id="cd-drawer-x">收起</button>
    </div>
    <div class="cd-drawer-body">
      ${list.length ? list.map(it => `
        <div class="list-item" data-key="${esc(it.key)}">
          <div class="l1"><strong>${esc(it.nick)}</strong>
            <span style="font-size:10.5px;color:var(--text-3)">${esc(accName(it.accId))} · ${esc(it.timeLabel || timeAgo(it.ts))}</span></div>
          <div class="l3">${esc((it.preview || '').slice(0, 80))}</div>
          ${it.unread ? `<div class="l2"><span class="tag red">${it.unread} 未读</span></div>` : ''}
        </div>`).join('') : '<div class="cd-empty-inline">没有待回复</div>'}
    </div>`;
  $('#cd-drawer-x').onclick = () => setDrawer(false);
  $$('#cd-drawer [data-key]').forEach(el => {
    el.onclick = () => {
      const it = state.inbox.find(x => x.key === el.dataset.key);
      if (!it) return;
      state.inboxPick = it;
      state.inboxAcc = it.accId;
      drawer.innerHTML = `
        <div class="cd-drawer-head">
          <button class="btn tiny ghost" id="cd-drawer-back">‹ 返回</button>
          <strong>${esc(it.nick)}</strong>
          <button class="btn tiny ghost" id="cd-drawer-x2">收起</button>
        </div>
        <div class="cd-drawer-body">${chatPanelHtml(it)}</div>`;
      $('#cd-drawer-back').onclick = openPendingDrawer;
      $('#cd-drawer-x2').onclick = () => setDrawer(false);
      bindChat();
      D.open(it.accId).then(() => { if (state.route === 'inbox') syncChatRect(); });
    };
  });
}

function accName(id) {
  const a = state.accounts.find(x => x.id === id);
  return a ? a.nick || a.name || id : id;
}

function chatPanelHtml(it) {
  return `
    <div class="card-head">
      <h2>${esc(it.nick)}<span class="sub">${esc(accName(it.accId))}</span></h2>
      <div style="display:flex;gap:7px">
        <button class="btn tiny" id="btn-thread">载入上下文</button>
        <button class="btn tiny" id="btn-focus">切到该窗口</button>
      </div>
    </div>
    <div class="thread" id="thread">
      <div style="color:var(--text-3);font-size:12px;text-align:center;padding:20px">
        点「载入上下文」读取这个会话的最近消息
      </div>
    </div>
    <div class="composer">
      <textarea class="textarea" id="reply-box" placeholder="回复内容…（⌘↵ 发送）" style="min-height:64px"></textarea>
      <div class="hintbar">
        <button class="btn tiny" id="btn-ai">AI 出草稿</button>
        <button class="btn tiny" id="btn-fill">只填入窗口</button>
        <span id="ai-hint"></span>
        <button class="btn primary tiny" id="btn-send" style="margin-left:auto">发送</button>
      </div>
    </div>`;
}

function bindChat() {
  const it = state.inboxPick;
  const box = $('#reply-box');

  $('#btn-focus').onclick = async () => { await D.focus(it.accId); toast('已切到该账号窗口', 'ok'); };

  $('#btn-thread').onclick = async () => {
    const r = await D.thread(it.accId, it.nick);
    const msgs = (r && (r.messages || r.thread || r)) || [];
    const arr = Array.isArray(msgs) ? msgs : [];
    $('#thread').innerHTML = arr.length
      ? arr.map(m => {
          const out = m.from === 'me' || m.role === 'me' || m.self || m.dir === 'seller';
          return `<div class="bubble ${out ? 'out' : 'in'}">${esc(m.text || m.content || '')}
            ${m.time || m.ts ? `<span class="meta">${esc(m.time || timeAgo(m.ts))}</span>` : ''}</div>`;
        }).join('')
      : `<div style="color:var(--text-3);font-size:12px;text-align:center;padding:20px">没读到历史消息</div>`;
    $('#thread').scrollTop = 1e6;
  };

  $('#btn-ai').onclick = async () => {
    const text = box.value.trim() || it.preview || '';
    if (!text) return toast('先写点客户的话，或让预览作为问题', 'err');
    $('#ai-hint').textContent = '生成中…';
    const r = await D.aiSuggest(it.key, text, it.accId, []);
    $('#ai-hint').textContent = '';
    if (!r || !r.reply) {
      toast(r?.note || 'AI 没有给出可用文案', 'err');
      return;
    }
    box.value = r.reply;
    const tagMap = { auto: '可自动发', draft: '建议人工确认', handoff: '建议转人工' };
    $('#ai-hint').innerHTML = `<span class="tag ${r.decision === 'auto' ? 'green' : r.decision === 'handoff' ? 'red' : 'amber'}">
      ${esc(tagMap[r.decision] || r.decision)}</span>
      ${r.session ? `<span class="tag">${esc(r.session.label)}</span>` : ''}
      ${r.quote ? `<span class="tag blue">${esc(r.quote.tier)} · ${money(r.quote.price)}</span>` : ''}`;
  };

  $('#btn-fill').onclick = async () => {
    if (!box.value.trim()) return;
    await D.fill(it.accId, box.value);
    toast('已填入输入框，请到窗口确认后发送', 'ok');
  };

  const send = async () => {
    const text = box.value.trim();
    if (!text) return;
    const btn = $('#btn-send');
    btn.disabled = true;
    const r = await D.send(it.accId, it.nick, text, it.key, false);
    btn.disabled = false;
    if (r && r.ok !== false) {
      toast('已发送', 'ok');
      box.value = '';
      const arr = Array.isArray(r.thread) ? r.thread : null;
      if (arr && arr.length) {
        $('#thread').innerHTML = arr.map(m => {
          const out = m.dir === 'seller' || m.from === 'me' || m.self;
          return `<div class="bubble ${out ? 'out' : 'in'}">${esc(m.text || '')}</div>`;
        }).join('');
        $('#thread').scrollTop = 1e6;
      } else {
        $('#thread')?.insertAdjacentHTML('beforeend', `<div class="bubble out">${esc(text)}</div>`);
      }
    } else {
      const why = {
        window_not_open: '这个号的窗口没在桌面端打开',
        timeout: '桌面端 15 秒没回应',
        conv_not_found: '桌面端会话列表里没找到这个人',
        no_input: '没找到闲鱼的输入框',
        input_still_has_text: '发出去后输入框里还有残留文字',
      }[r && r.reason] || (r && r.reason) || '发送失败';
      toast(why, 'err');
    }
  };
  $('#btn-send').onclick = send;
  box.onkeydown = e => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') send(); };

  if (window.__DESK_WEB__) {
    // 网页端没有原生窗口，这两个按钮点了也是白点
    $('#btn-focus')?.remove();
    $('#btn-fill')?.remove();
    box.placeholder = '输入回复…点「发送」直接发出去';
  }
}

/* ══════════════════ 2.5 账号管理 ══════════════════ */

async function pageAccounts() {
  const data = await D.accounts();
  state.accounts = data.accounts || [];
  state.runtime = data.runtime || {};
  state.openAccs = data.open || [];
  state.inbox = data.inbox || [];

  const rows = state.accounts;
  const onCount = rows.filter(a => (state.runtime[a.id] || {}).online).length;

  $('#topbar-actions').innerHTML = `<button class="btn primary" id="btn-add-acc">新增账号</button>`;
  $('#btn-add-acc').onclick = addAccountForm;

  $('#view').innerHTML = `
    <div class="card">
      <div class="card-head">
        <h2>账号库<span class="sub">${rows.length} 个 · 在线 ${onCount}</span></h2>
        <span class="muted" style="font-size:11.5px">
          扫码在「聊天台」里扫：点「扫码登录」，聊天区会打开闲鱼登录页，扫完就能收消息
        </span>
      </div>
      <div class="tbl-wrap">
        <table class="tbl">
          <thead><tr>
            <th>#</th><th>昵称</th><th>主体</th><th>备注</th><th>在线</th>
            <th class="num">未读</th><th>启用</th><th style="width:290px"></th>
          </tr></thead>
          <tbody>
            ${rows.map((a, i) => {
              const rt = state.runtime[a.id] || {};
              const un = state.inbox.filter(x => x.accId === a.id).reduce((n, x) => n + (x.unread || 0), 0);
              const off = a.enabled === false;
              const cell = (field, val) => `<td class="ecell" data-edit="${esc(a.id)}" data-field="${field}"
                title="点一下直接改"><span>${esc(val || '—')}</span></td>`;
              return `<tr>
                <td class="muted">${String(i + 1).padStart(2, '0')}</td>
                <td><strong>${esc(a.nick || a.name || a.id)}</strong></td>
                ${cell('owner', a.owner)}
                ${cell('note', a.note)}
                <td>${rt.online ? '<span class="tag green dot">在线</span>' : '<span class="tag dot">未在线</span>'}</td>
                <td class="num">${un || '—'}</td>
                <td><span class="tag ${off ? '' : 'green'}">${off ? '停用' : '启用'}</span></td>
                <td style="text-align:right;white-space:nowrap">
                  <button class="btn tiny ${off ? '' : 'primary'}" data-login="${esc(a.id)}">${rt.online ? '打开' : '扫码登录'}</button>
                  <button class="btn tiny" data-ren="${esc(a.id)}">改名</button>
                  <button class="btn tiny" data-tog="${esc(a.id)}">${off ? '启用' : '停用'}</button>
                  <button class="btn tiny danger" data-del="${esc(a.id)}">删除</button>
                </td>
              </tr>`;
            }).join('') || '<tr><td colspan="8" class="muted" style="padding:28px;text-align:center">还没有账号，点右上角「新增账号」</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>`;

  // 主体 / 备注：点一下就变成输入框，回车或失焦即保存，Esc 放弃
  $$('.ecell').forEach(td => {
    td.onclick = () => {
      if (td.querySelector('input')) return;
      const id = td.dataset.edit;
      const field = td.dataset.field;
      const a = rows.find(x => x.id === id);
      if (!a) return;
      const old = String(a[field] || '');
      const input = document.createElement('input');
      input.className = 'input inline-edit';
      input.value = old;
      td.innerHTML = '';
      td.appendChild(input);
      input.focus();
      input.select();
      let done = false;
      const commit = async (save) => {
        if (done) return;
        done = true;
        const val = input.value.trim();
        if (save && val !== old) {
          await D.saveAccount(id, { [field]: val });
          a[field] = val;
          toast(field === 'owner' ? '主体已更新' : '备注已更新', 'ok');
        }
        td.innerHTML = `<span>${esc(a[field] || '—')}</span>`;
      };
      input.onkeydown = e => {
        if (e.key === 'Enter') { e.preventDefault(); commit(true); }
        if (e.key === 'Escape') { e.preventDefault(); commit(false); }
      };
      input.onblur = () => commit(true);
    };
  });

  $$('[data-login]').forEach(el => {
    el.onclick = async () => {
      const id = el.dataset.login;
      state.inboxAcc = id;
      await D.open(id);
      toast('在聊天区扫码登录，扫完自动生效', 'ok');
      location.hash = 'inbox';
    };
  });

  $$('[data-ren]').forEach(el => {
    el.onclick = () => {
      const a = rows.find(x => x.id === el.dataset.ren);
      if (!a) return;
      modal('改账号信息', `
        <div class="field"><label>昵称</label>
          <input class="input" id="a-nick" value="${esc(a.nick || a.name || '')}" /></div>
        <div class="field"><label>主体 / 备注</label>
          <input class="input" id="a-owner" value="${esc(a.owner || '')}" /></div>`, `
        <button class="btn" id="a-cancel">取消</button>
        <button class="btn primary" id="a-save">保存</button>`);
      $('#a-cancel').onclick = closeModal;
      $('#a-save').onclick = async () => {
        await D.saveAccount(a.id, { nick: $('#a-nick').value.trim(), owner: $('#a-owner').value.trim() });
        closeModal();
        toast('已保存', 'ok');
        pageAccounts();
      };
    };
  });

  $$('[data-tog]').forEach(el => {
    el.onclick = async () => {
      const a = rows.find(x => x.id === el.dataset.tog);
      if (!a) return;
      const off = a.enabled === false;
      await D.saveAccount(a.id, { enabled: off });
      if (!off) await D.close(a.id);
      toast(off ? '已启用，下次启动会带上' : '已停用，登录态保留', 'ok');
      pageAccounts();
    };
  });

  $$('[data-del]').forEach(el => {
    el.onclick = async () => {
      const a = rows.find(x => x.id === el.dataset.del);
      if (!a) return;
      if (!confirm(`删除「${a.nick || a.name || a.id}」？
只删本地档案，闲鱼上的号不受影响；登录态也一起清掉。`)) return;
      await D.deleteAccount(a.id);
      toast('已删除', 'ok');
      pageAccounts();
    };
  });
}

function addAccountForm() {
  modal('新增账号', `
    <div class="field"><label>昵称</label>
      <input class="input" id="a-nick" placeholder="比如：闲鱼号05 / 老王05" />
      <span class="hint">给自己看的名字，随便填</span></div>
    <div class="field"><label>主体 / 备注</label>
      <input class="input" id="a-owner" placeholder="比如：二姐 / 公司资产" /></div>
    <div class="note">
      保存后点这一行的「扫码登录」，聊天区会打开闲鱼登录页，用手机闲鱼扫码就行。
      一个浏览器分区一个号，互不串。
    </div>`, `
    <button class="btn" id="a-cancel">取消</button>
    <button class="btn primary" id="a-save">保存并去扫码</button>`);
  $('#a-cancel').onclick = closeModal;
  $('#a-save').onclick = async () => {
    const nick = $('#a-nick').value.trim();
    if (!nick) return toast('昵称得有', 'err');
    const acc = await D.addAccount({ name: nick, nick, owner: $('#a-owner').value.trim() });
    closeModal();
    toast('已创建，正在打开登录页', 'ok');
    state.inboxAcc = acc.id;
    await D.open(acc.id);
    location.hash = 'inbox';
  };
}

/* ══════════════════ 2.6 话术库 ══════════════════ */

const SCOPE_LABEL = { shared: '通用', group: '分组', account: '单账号' };

async function pageScripts() {
  const [list, accData] = await Promise.all([D.scripts(), D.accounts()]);
  state.accounts = accData.accounts || [];
  state.scripts = list || [];
  if (!state.scriptFilter) state.scriptFilter = 'all';

  const rows = state.scriptFilter === 'all'
    ? state.scripts
    : state.scripts.filter(s => s.scope === state.scriptFilter);

  $('#topbar-actions').innerHTML = `
    <div class="seg" id="scope-seg">
      ${[['all', '全部'], ['shared', '通用'], ['group', '分组'], ['account', '单账号']]
        .map(([v, l]) => `<button data-scope="${v}" class="${state.scriptFilter === v ? 'on' : ''}">${l}</button>`).join('')}
    </div>
    <button class="btn primary" id="btn-new-script">新建话术</button>`;

  $$('#scope-seg button').forEach(b => (b.onclick = () => { state.scriptFilter = b.dataset.scope; pageScripts(); }));
  $('#btn-new-script').onclick = () => scriptForm();

  const enabledCount = state.scripts.filter(s => s.enabled !== false).length;
  const topUsed = [...state.scripts].sort((a, b) => (b.usageCount || 0) - (a.usageCount || 0)).slice(0, 3);

  $('#view').innerHTML = `
    <div class="grid g3" style="margin-bottom:14px">
      ${stat('话术条数', state.scripts.length, '条', `启用 ${enabledCount} 条`)}
      ${stat('覆盖范围', new Set(state.scripts.map(s => s.scope)).size, '级', '通用 → 分组 → 单账号')}
      ${stat('累计命中', state.scripts.reduce((n, s) => n + (s.usageCount || 0), 0), '次',
        topUsed.length && topUsed[0].usageCount ? `最常用：${topUsed[0].title || '—'}` : '还没有命中记录')}
    </div>

    <div class="card">
      <div class="card-head">
        <h2>话术<span class="sub">${rows.length} 条</span></h2>
        <span class="muted" style="font-size:11px">范围越具体优先级越高：单账号 &gt; 分组 &gt; 通用</span>
      </div>
      <div class="card-body flush">
        ${rows.length ? `<div class="tbl-wrap"><table class="tbl">
          <thead><tr>
            <th>标题 / 内容</th><th>触发词</th><th>范围</th>
            <th class="num">优先级</th><th class="num">命中</th><th>状态</th><th style="width:88px"></th>
          </tr></thead>
          <tbody>
            ${rows.map(s => `<tr>
              <td style="max-width:340px">
                <strong>${esc(s.title || '（无标题）')}</strong>
                ${s.forbidAuto ? ' <span class="tag amber">禁自动发</span>' : ''}
                <div class="muted" style="font-size:11px;white-space:pre-wrap;line-height:1.5">${esc((s.content || '').slice(0, 90))}</div>
              </td>
              <td>${(s.keywords || []).slice(0, 4).map(k => `<span class="tag">${esc(k)}</span>`).join(' ') || '<span class="muted">—</span>'}</td>
              <td><span class="tag ${s.scope === 'account' ? 'blue' : s.scope === 'group' ? 'amber' : ''}">${esc(SCOPE_LABEL[s.scope] || s.scope)}</span></td>
              <td class="num">${s.priority ?? 50}</td>
              <td class="num muted">${s.usageCount || 0}</td>
              <td>${s.enabled === false ? '<span class="tag dot">停用</span>' : '<span class="tag green dot">启用</span>'}</td>
              <td style="text-align:right">
                <button class="btn tiny" data-edsc="${esc(s.id)}">改</button>
                <button class="btn tiny danger" data-delsc="${esc(s.id)}">删</button>
              </td>
            </tr>`).join('')}
          </tbody>
        </table></div>` : emptyBox('还没有话术', '把常回的那几句话存进来，AI 会优先用你的说法，而不是自己编。', '新建话术', 'btn-new-script2')}
      </div>
    </div>

    <div class="card mt14">
      <div class="card-head"><h2>命中测试</h2>
        <span class="muted" style="font-size:11px">输入客户的话，看会命中哪几条</span></div>
      <div class="card-body">
        <div class="row">
          <input class="input" id="sc-test" placeholder="比如：这个能便宜点吗，什么时候发货" />
          <button class="btn primary" id="sc-test-go" style="flex:none;width:88px">测试</button>
        </div>
        <div id="sc-test-out" style="margin-top:12px"></div>
      </div>
    </div>`;

  $('#btn-new-script2')?.addEventListener('click', () => scriptForm());
  $$('[data-edsc]').forEach(el => el.onclick = () => scriptForm(state.scripts.find(s => s.id === el.dataset.edsc)));
  $$('[data-delsc]').forEach(el => el.onclick = async () => {
    if (!confirm('删除这条话术？')) return;
    await D.deleteScript(el.dataset.delsc);
    toast('已删除', 'ok');
    pageScripts();
  });

  const runTest = async () => {
    const text = $('#sc-test').value.trim();
    if (!text) return;
    const hits = await D.matchScripts({ text, accountId: state.accounts[0]?.id || '', group: state.accounts[0]?.group || '' });
    const arr = Array.isArray(hits) ? hits : [];
    $('#sc-test-out').innerHTML = arr.length
      ? arr.map(h => `<div style="padding:9px 12px;border:1px solid var(--line-soft);border-radius:8px;margin-bottom:7px">
          <div style="display:flex;gap:6px;align-items:center;margin-bottom:4px">
            <strong style="font-size:12.5px">${esc(h.title || '—')}</strong>
            <span class="tag">${esc(SCOPE_LABEL[h.scope] || h.scope)}</span>
            <span class="tag">优先级 ${h.priority}</span>
            ${(h.keywords || []).filter(k => text.includes(k)).map(k => `<span class="tag blue">${esc(k)}</span>`).join('')}
          </div>
          <div style="font-size:12px;color:var(--text-2);white-space:pre-wrap">${esc(h.content || '')}</div>
        </div>`).join('')
      : '<div class="note"><div>没有命中任何话术，AI 会自己组织语言。</div></div>';
  };
  $('#sc-test-go').onclick = runTest;
  $('#sc-test').onkeydown = e => { if (e.key === 'Enter') runTest(); };
}

function scriptForm(s = null) {
  const accs = state.accounts || [];
  modal(s ? '编辑话术' : '新建话术', `
    <div class="field"><label>标题（自己认得的短名）</label>
      <input class="input" id="sc-title" value="${esc(s?.title || '')}" placeholder="发货时间" /></div>
    <div class="field"><label>内容 <span class="hint" id="sc-lines" style="display:inline;margin-left:6px"></span></label>
      <textarea class="textarea" id="sc-content" style="min-height:160px;white-space:pre-wrap">${esc(s?.content || '')}</textarea>
      <span class="hint">按回车换行，换行会原样保留：预览区显示多行，填进闲鱼输入框也是多行。可用占位：{商品标题} {价格} {场次} {票档}</span></div>
    <div class="field"><label>触发词</label>
      <input class="input" id="sc-kw" value="${esc((s?.keywords || []).join(' / '))}" placeholder="发货 / 几天到 / 什么时候发" />
      <span class="hint">客户消息里出现任意一个词就命中，用 / 或逗号分隔。</span></div>
    <div class="row">
      <div class="field"><label>范围</label>
        <select class="select" id="sc-scope">
          ${['shared', 'group', 'account'].map(v =>
            `<option value="${v}" ${s?.scope === v ? 'selected' : ''}>${SCOPE_LABEL[v]}</option>`).join('')}
        </select>
      </div>
      <div class="field"><label>优先级（大优先）</label>
        <input class="input" id="sc-pri" type="number" value="${esc(s?.priority ?? 50)}" /></div>
    </div>
    <div class="field" id="sc-acc-wrap"><label>绑定账号</label>
      <select class="select" id="sc-acc">
        <option value="">— 不绑定 —</option>
        ${accs.map(a => `<option value="${esc(a.id)}" ${s?.accountId === a.id ? 'selected' : ''}>${esc(a.nick || a.id)}</option>`).join('')}
      </select>
      <span class="hint">选「单账号」时才生效。</span>
    </div>
    <label class="switch" style="margin-bottom:10px">
      <input type="checkbox" id="sc-forbid" ${s?.forbidAuto ? 'checked' : ''} />
      <span class="track"></span><span>禁止自动发送（只作 AI 参考）</span>
    </label>
    <label class="switch">
      <input type="checkbox" id="sc-enabled" ${s?.enabled !== false ? 'checked' : ''} />
      <span class="track"></span><span>启用</span>
    </label>`, `
    <button class="btn" data-close>取消</button>
    <button class="btn primary" id="sc-save">保存</button>`);

  const ta = $('#sc-content');
  const syncLines = () => {
    const n = ta.value.split(/\r?\n/).length;
    $('#sc-lines').textContent = `${n} 行 · ${ta.value.length} 字`;
  };
  ta.oninput = syncLines;
  syncLines();

  $('#sc-save').onclick = async () => {
    const content = ta.value.trim();
    if (!content) return toast('内容不能为空', 'err');
    const scope = $('#sc-scope').value;
    await D.saveScript({
      id: s?.id,
      title: $('#sc-title').value.trim(),
      content,
      keywords: $('#sc-kw').value.split(/[\/,，\s]+/).filter(Boolean),
      scope,
      accountId: scope === 'account' ? ($('#sc-acc').value || null) : null,
      priority: Number($('#sc-pri').value) || 50,
      forbidAuto: $('#sc-forbid').checked,
      enabled: $('#sc-enabled').checked,
    });
    closeModal();
    toast('已保存', 'ok');
    pageScripts();
  };
}

/* ══════════════════ 3. 票源 ══════════════════ */

async function pageCatalog() {
  const events = await T.events();
  state.events = events || [];

  $('#topbar-actions').innerHTML = `
    <button class="btn" id="btn-import">批量导入</button>
    <button class="btn primary" id="btn-new-ev">新建演出</button>`;
  $('#btn-new-ev').onclick = () => eventForm();
  $('#btn-import').onclick = importForm;

  if (!state.activeEventId && state.events.length) state.activeEventId = state.events[0].id;

  $('#view').innerHTML = `
    <div class="split">
      <div class="card">
        <div class="card-head"><h2>演出<span class="sub">${state.events.length}</span></h2></div>
        <div class="card-body flush" style="max-height:calc(100vh - 250px);overflow:auto">
          ${state.events.length ? `<div class="list">
            ${state.events.map(e => `
              <div class="list-item ${e.id === state.activeEventId ? 'active' : ''}" data-ev="${esc(e.id)}">
                <div class="l1"><strong>${esc(e.name)}</strong>
                  <span style="font-size:10.5px;color:var(--text-3)">${e.stat?.sessions || 0} 场</span></div>
                <div class="l2">
                  <span>${esc(e.artist || '—')}</span>
                  <span>库存 ${e.stat?.stock || 0}</span>
                </div>
                ${e.aliases?.length ? `<div class="l3" style="font-size:10.5px;color:var(--text-3)">别名：${esc(e.aliases.join(' / '))}</div>` : ''}
              </div>`).join('')}
          </div>` : emptyBox('还没有演出', '建一场演出，然后往里加场次和票档。', '', '')}
        </div>
      </div>

      <div id="session-area"><div class="loading">载入中…</div></div>
    </div>`;

  $$('[data-ev]').forEach(el => {
    el.onclick = () => { state.activeEventId = el.dataset.ev; state.activeSessionId = ''; pageCatalog(); };
  });

  await renderSessions();
}

async function renderSessions() {
  const area = $('#session-area');
  if (!area) return;
  if (!state.activeEventId) {
    area.innerHTML = `<div class="card"><div class="empty"><strong>选一场演出</strong><p>左边选中演出后，这里显示它的场次与票档。</p></div></div>`;
    return;
  }
  const ev = state.events.find(e => e.id === state.activeEventId);
  const sessions = await T.sessions({ eventId: state.activeEventId, withTiers: true });
  if (!state.activeSessionId && sessions.length) state.activeSessionId = sessions[0].id;

  area.innerHTML = `
    <div class="card">
      <div class="card-head">
        <h2>${esc(ev?.name || '')}<span class="sub">${sessions.length} 个场次</span></h2>
        <div style="display:flex;gap:7px">
          <button class="btn tiny" id="btn-edit-ev">编辑演出</button>
          <button class="btn tiny danger" id="btn-del-ev">删演出</button>
          <button class="btn tiny primary" id="btn-new-ss">加场次</button>
        </div>
      </div>
      <div class="card-body flush">
        ${sessions.length ? sessions.map(ss => `
          <div style="border-bottom:1px solid var(--line-soft)">
            <div style="display:flex;align-items:center;gap:10px;padding:11px 16px;background:var(--hover)">
              <strong style="font-size:12.5px">${esc(ss.city)} · ${esc(ss.date)} ${esc(ss.time || '')}</strong>
              <span class="muted" style="font-size:11px">${esc(ss.venue || '')}</span>
              <span class="tag ${ss.status === 'on_sale' ? 'green' : ''} dot">${ss.status === 'on_sale' ? '在售' : ss.status}</span>
              <div style="margin-left:auto;display:flex;gap:6px">
                <button class="btn tiny" data-editsess="${esc(ss.id)}">编辑</button>
                <button class="btn tiny" data-delsess="${esc(ss.id)}">删</button>
                <button class="btn tiny primary" data-addtier="${esc(ss.id)}">加票档</button>
              </div>
            </div>
            ${ss.tiers?.length ? `<table class="tbl">
              <thead><tr>
                <th>票档</th><th>区域</th><th class="num">面值</th><th class="num">底价</th>
                <th class="num">库存</th><th>报价</th><th style="width:110px"></th>
              </tr></thead>
              <tbody>
                ${ss.tiers.map(t => `<tr>
                  <td><strong>${esc(t.name)}</strong>
                    ${t.price_note ? `<div class="muted" style="font-size:10.5px">${esc(t.price_note)}</div>` : ''}</td>
                  <td class="muted">${esc(t.area || '—')}${t.seat_type ? ' / ' + esc(t.seat_type) : ''}</td>
                  <td class="num muted">${money(t.face)}</td>
                  <td class="num price">${money(t.price_low)}</td>
                  <td class="num">${t.stock_left}
                    <span class="muted" style="font-size:10.5px">/${t.stock_total}</span></td>
                  <td>${t.quote_gate === 'manual'
                    ? '<span class="tag amber dot">人工报</span>'
                    : '<span class="tag green dot">AI 报</span>'}</td>
                  <td style="text-align:right">
                    <button class="btn tiny" data-edittier="${esc(t.id)}">改</button>
                    <button class="btn tiny danger" data-deltier="${esc(t.id)}">删</button>
                  </td>
                </tr>`).join('')}
              </tbody>
            </table>` : `<div style="padding:14px 16px;font-size:12px;color:var(--text-3)">这个场次还没有票档，AI 无法报价。</div>`}
          </div>`).join('') : emptyBox('这个演出还没有场次', '一场演出可以有多个城市/日期的场次。', '加场次', 'btn-new-ss2')}
      </div>
    </div>`;

  $('#btn-new-ss').onclick = () => sessionForm(state.activeEventId);
  $('#btn-new-ss2')?.addEventListener('click', () => sessionForm(state.activeEventId));
  $('#btn-edit-ev').onclick = () => eventForm(ev);
  $$('[data-editsess]').forEach(el => (el.onclick = () => {
    const ss = sessions.find(s => s.id === el.dataset.editsess);
    sessionForm(state.activeEventId, ss);
  }));
  $$('[data-addtier]').forEach(el => (el.onclick = () => tierForm(el.dataset.addtier)));
  $$('[data-edittier]').forEach(el => {
    el.onclick = () => {
      for (const ss of sessions) {
        const t = ss.tiers?.find(x => x.id === el.dataset.edittier);
        if (t) return tierForm(ss.id, t);
      }
    };
  });
  $$('[data-deltier]').forEach(el => (el.onclick = async () => {
    if (!confirm('删除这个票档？挂单会一起删除。')) return;
    const r = await T.deleteTier(el.dataset.deltier);
    if (!r || r.ok === false) return toast((r && r.reason) || '删不掉', 'err');
    await T.events(); // 刷新缓存
    toast('已删除', 'ok');
    renderSessions();
  }));

  // 删场次：场次下面的票档和挂单是级联删的，说清楚再删
  $$('[data-delsess]').forEach(el => (el.onclick = async () => {
    const ss = sessions.find(s => s.id === el.dataset.delsess);
    const label = ss ? `${ss.city} · ${ss.date} ${ss.time || ''}` : '这个场次';
    if (!confirm(`删除场次「${label}」？\n它下面的票档和挂单会一起删掉，不能恢复。`)) return;
    const r = await T.deleteSession(el.dataset.delsess);
    if (!r || r.ok === false) return toast((r && r.reason) || '删不掉', 'err');
    await T.events();
    toast(`已删除场次${r.listings ? `，连带 ${r.tiers} 个票档 / ${r.listings} 条挂单` : ''}`, 'ok');
    renderSessions();
  }));

  // 删演出：整场连根拔，场次/票档/挂单都没了
  const delEv = $('#btn-del-ev');
  if (delEv) delEv.onclick = async () => {
    if (!ev) return;
    const tiers = sessions.reduce((n, s) => n + (s.tiers?.length || 0), 0);
    const name = ev.name || '';
    if (!confirm(`删除演出「${name}」？\n它的 ${sessions.length} 个场次、${tiers} 个票档会一起删掉，里面的挂单也没了，不能恢复。`)) return;
    const r = await T.deleteEvent(ev.id);
    if (!r || r.ok === false) return toast((r && r.reason) || '删不掉', 'err');
    state.activeEventId = '';
    state.activeSessionId = '';
    await T.events();
    await pageCatalog();
    toast(`已删除「${r.name || name}」${r.listings ? `（含 ${r.sessions} 场 / ${r.tiers} 档 / ${r.listings} 条挂单）` : ''}`, 'ok');
  };
}

/* ── 表单 ── */

function field(label, id, value = '', hint = '', type = 'text') {
  return `<div class="field">
    <label for="${id}">${esc(label)}</label>
    <input class="input" id="${id}" type="${type}" value="${esc(value ?? '')}" />
    ${hint ? `<span class="hint">${esc(hint)}</span>` : ''}
  </div>`;
}

function eventForm(ev = null) {
  modal(ev ? '编辑演出' : '新建演出', `
    ${field('演出名称', 'f-name', ev?.name || '', '例：周杰伦嘉年华世界巡回演唱会')}
    <div class="row">
      <div class="field"><label>艺人</label>
        <input class="input" id="f-artist" value="${esc(ev?.artist || '')}" /></div>
      <div class="field"><label>巡演名</label>
        <input class="input" id="f-tour" value="${esc(ev?.tour || '')}" /></div>
    </div>
    <div class="field">
      <label>别名（客户会怎么叫它）</label>
      <input class="input" id="f-alias" value="${esc((ev?.aliases || []).join(' / '))}" placeholder="周董 / 杰伦 / Jay" />
      <span class="hint">AI 靠这个认场次，越全越准。用 / 或逗号分隔。</span>
    </div>`, `
    <button class="btn" data-close>取消</button>
    <button class="btn primary" id="f-save">保存</button>`);

  $('#f-save').onclick = async () => {
    const name = $('#f-name').value.trim();
    if (!name) return toast('演出名称必填', 'err');
    await T.saveEvent({
      id: ev?.id,
      name,
      artist: $('#f-artist').value.trim(),
      tour: $('#f-tour').value.trim(),
      aliases: $('#f-alias').value.split(/[\/,，\s]+/).filter(Boolean),
    });
    closeModal();
    toast('已保存', 'ok');
    state.activeEventId = ev?.id || state.activeEventId;
    pageCatalog();
  };
}

/* 记一笔成交：下单在闲鱼，这里只记账，今日盘面靠它出数 */
async function saleForm(row = null) {
  const [sessions, accounts] = await Promise.all([
    T.sessions({ withTiers: true }).catch(() => []),
    T.accounts().catch(() => state.accounts || []),
  ]);
  const sess = Array.isArray(sessions) ? sessions : [];
  const accs = Array.isArray(accounts) ? accounts : (accounts?.accounts || []);
  const pickId = row?.session_id || sess[0]?.id || '';

  const tierOpts = (ss) => (ss?.tiers || []).map(t => {
    const price = t.price_low || t.face || 0;
    return `<option value="${esc(t.id)}" data-price="${price}" ${row?.tier_id === t.id ? 'selected' : ''}>${esc(t.name)} · 结算价 ${money(price)}</option>`;
  }).join('');

  modal(row ? '编辑成交' : '记一笔成交', `
    <div class="field"><label>卖的是哪一场</label>
      <select class="select" id="sale-session">
        ${sess.length
          ? sess.map(ss => `<option value="${esc(ss.id)}" ${ss.id === pickId ? 'selected' : ''}>${esc(ss.event_name || '')} · ${esc(ss.city)} ${esc(ss.date)}</option>`).join('')
          : '<option value="">还没有场次</option>'}
      </select>
    </div>
    <div class="row">
      <div class="field"><label>票档</label>
        <select class="select" id="sale-tier">${tierOpts(sess.find(s => s.id === pickId))}</select>
      </div>
      <div class="field" style="max-width:110px"><label>张数</label>
        <input class="input" id="sale-qty" type="number" min="1" value="${row?.qty || 1}" /></div>
    </div>
    <div class="row">
      <div class="field"><label>成交总额（买家付的）</label>
        <input class="input" id="sale-amount" type="number" value="${row?.amount || ''}" placeholder="0" /></div>
      <div class="field"><label>拿票成本</label>
        <input class="input" id="sale-cost" type="number" value="${row?.cost || ''}" placeholder="0" />
        <span class="hint">留空就按票档结算价 × 张数算</span></div>
    </div>
    <div class="row">
      <div class="field"><label>成交账号</label>
        <select class="select" id="sale-acc">
          <option value="">不指定</option>
          ${accs.map(a => `<option value="${esc(a.id)}" ${row?.account_id === a.id ? 'selected' : ''}>${esc(a.nick || a.name || a.id)}</option>`).join('')}
        </select>
      </div>
      <div class="field"><label>买家</label>
        <input class="input" id="sale-buyer" value="${esc(row?.buyer || '')}" placeholder="闲鱼昵称" /></div>
    </div>
    <div class="field"><label>备注</label>
      <input class="input" id="sale-note" value="${esc(row?.note || '')}" placeholder="出票方式 / 连座 / 特殊要求" /></div>`, `
    <button class="btn" data-close>取消</button>
    <button class="btn primary" id="sale-save">保存</button>`);

  const $sess = $('#sale-session');
  $sess.onchange = () => {
    const ss = sess.find(s => s.id === $sess.value);
    $('#sale-tier').innerHTML = tierOpts(ss);
  };

  $('#sale-save').onclick = async () => {
    const sid = $sess.value;
    if (!sid) return toast('先建一个场次再记账', 'err');
    const ss = sess.find(s => s.id === sid) || {};
    const tid = $('#sale-tier').value || '';
    const tier = (ss.tiers || []).find(t => t.id === tid) || null;
    const qty = Math.max(1, Number($('#sale-qty').value) || 1);
    const amount = Number($('#sale-amount').value) || 0;
    const costRaw = $('#sale-cost').value.trim();
    const cost = costRaw === '' ? (tier ? (tier.price_low || tier.face || 0) * qty : 0) : Number(costRaw) || 0;
    if (!amount) return toast('成交额填一下，不然今日盘面统计不到钱', 'err');
    await T.saveSale({
      id: row?.id,
      session_id: sid,
      event_id: ss.event_id || '',
      tier_id: tid,
      title: [ss.event_name, ss.city, ss.date, tier?.name].filter(Boolean).join(' · '),
      qty,
      amount,
      cost,
      account_id: $('#sale-acc').value || '',
      buyer: $('#sale-buyer').value.trim(),
      note: $('#sale-note').value.trim(),
    });
    closeModal();
    toast('记好了', 'ok');
    const cur = location.hash.replace(/^#\/?/, '') || 'overview';
    if (cur === 'todo') pageTodo(); else if (cur === 'overview') pageOverview();
  };
}

function sessionForm(eventId, ss = null) {
  modal(ss ? '编辑场次' : '新增场次', `
    <div class="row">
      <div class="field"><label>城市</label><input class="input" id="s-city" value="${esc(ss?.city || '')}" placeholder="上海" /></div>
      <div class="field"><label>日期</label><input class="input" id="s-date" type="date" value="${esc(ss?.date || '')}" /></div>
      <div class="field" style="max-width:118px"><label>开演</label><input class="input" id="s-time" value="${esc(ss?.time || '19:30')}" /></div>
    </div>
    <div class="field"><label>场馆</label><input class="input" id="s-venue" value="${esc(ss?.venue || '')}" placeholder="梅赛德斯奔驰文化中心" /></div>
    <div class="field">
      <label>别名</label>
      <input class="input" id="s-alias" value="${esc((ss?.aliases || []).join(' / '))}" placeholder="上海站 / 上海场" />
    </div>
    <div class="field"><label>状态</label>
      <select class="select" id="s-status">
        ${['on_sale', 'sold_out', 'draft', 'finished'].map(v => `<option value="${v}" ${ss?.status === v ? 'selected' : ''}>${
          { on_sale: '在售', sold_out: '售罄', draft: '草稿', finished: '已结束' }[v]}</option>`).join('')}
      </select>
    </div>`, `
    <button class="btn" data-close>取消</button>
    <button class="btn primary" id="s-save">保存</button>`);

  $('#s-save').onclick = async () => {
    if (!$('#s-date').value) return toast('日期必填', 'err');
    await T.saveSession({
      id: ss?.id, event_id: eventId,
      city: $('#s-city').value.trim(),
      date: $('#s-date').value,
      time: $('#s-time').value.trim(),
      venue: $('#s-venue').value.trim(),
      aliases: $('#s-alias').value.split(/[\/,，\s]+/).filter(Boolean),
      status: $('#s-status').value,
    });
    closeModal();
    toast('已保存', 'ok');
    pageCatalog();
  };
}

function tierForm(sessionId, t = null) {
  modal(t ? '编辑票档' : '新增票档', `
    <div class="note" style="margin-bottom:16px">
      <div><strong>底价 = 客户问价时直接报的数字。</strong><br/>
      链接上是引流价，客户来了就按这个价报，不议价。</div>
    </div>
    <div class="row">
      <div class="field"><label>票档名称</label>
        <input class="input" id="t-name" value="${esc(t?.name || '')}" placeholder="内场1280 / 看台A区780" /></div>
      <div class="field" style="max-width:130px"><label>面值</label>
        <input class="input" id="t-face" type="number" value="${esc(t?.face || '')}" placeholder="1280" /></div>
    </div>
    <div class="row">
      <div class="field"><label>底价（报给客户）</label>
        <input class="input" id="t-low" type="number" value="${esc(t?.price_low || '')}" placeholder="1180" /></div>
      <div class="field"><label>可售张数</label>
        <input class="input" id="t-stock" type="number" value="${esc(t?.stock_total || '')}" placeholder="8" /></div>
    </div>
    <div class="row">
      <div class="field"><label>区域</label>
        <input class="input" id="t-area" value="${esc(t?.area || '')}" placeholder="内场 / 看台 / 前区" /></div>
      <div class="field"><label>座位类型</label>
        <input class="input" id="t-seat" value="${esc(t?.seat_type || '')}" placeholder="连座 / 单座 / 站票" /></div>
    </div>
    <div class="field"><label>报价备注</label>
      <input class="input" id="t-note" value="${esc(t?.price_note || '')}" placeholder="连座 +50 / 单张不单出" />
      <span class="hint">会附在报价后面，用括号括起来。</span>
    </div>
    <div class="field"><label>别名</label>
      <input class="input" id="t-alias" value="${esc((t?.aliases || []).join(' / '))}" placeholder="内场 / 1280 / 前区" /></div>
    <div class="field"><label>报价方式</label>
      <select class="select" id="t-gate">
        <option value="auto" ${t?.quote_gate !== 'manual' ? 'selected' : ''}>AI 自动报价</option>
        <option value="manual" ${t?.quote_gate === 'manual' ? 'selected' : ''}>只出草稿，人工确认</option>
      </select>
    </div>`, `
    <button class="btn" data-close>取消</button>
    <button class="btn primary" id="t-save">保存</button>`);

  $('#t-save').onclick = async () => {
    const name = $('#t-name').value.trim();
    const low = Number($('#t-low').value);
    if (!name) return toast('票档名称必填', 'err');
    if (!low) return toast('底价必须填（客户问价就报这个数）', 'err');
    await T.saveTier({
      id: t?.id, session_id: t?.session_id || sessionId,
      name, face: Number($('#t-face').value) || 0,
      price_low: low,
      stock_total: Number($('#t-stock').value) || 0,
      stock_sold: t?.stock_sold || 0,
      area: $('#t-area').value.trim(),
      seat_type: $('#t-seat').value.trim(),
      price_note: $('#t-note').value.trim(),
      aliases: $('#t-alias').value.split(/[\/,，\s]+/).filter(Boolean),
      quote_gate: $('#t-gate').value,
    });
    closeModal();
    toast('已保存', 'ok');
    pageCatalog();
  };
}

function importForm() {
  modal('批量导入票源', `
    <div class="note" style="margin-bottom:14px">
      <div>一行一个票档，用逗号或 Tab 分隔。<strong>演出,城市,日期,场馆,票档,面值,底价,张数</strong><br/>
      已存在的演出和场次会自动复用。</div>
    </div>
    <textarea class="textarea" id="imp" style="min-height:190px;font-family:var(--mono);font-size:12px"
placeholder="周杰伦嘉年华,上海,2026-12-20,梅赛德斯奔驰,内场1280,1280,1180,8
周杰伦嘉年华,上海,2026-12-20,梅赛德斯奔驰,看台780,780,720,15"></textarea>`, `
    <button class="btn" data-close>取消</button>
    <button class="btn primary" id="imp-go">导入</button>`, true);

  $('#imp-go').onclick = async () => {
    const lines = $('#imp').value.split('\n').map(l => l.trim()).filter(Boolean);
    if (!lines.length) return toast('没有内容', 'err');
    let ok = 0, fail = 0;
    const evCache = new Map();
    for (const line of lines) {
      const c = line.split(/[,\t]/).map(x => x.trim());
      if (c.length < 7) { fail++; continue; }
      const [evName, city, date, venue, tierName, face, low, stock] = c;
      try {
        let evId = evCache.get(evName);
        if (!evId) {
          const ev = await T.saveEvent({ name: evName, aliases: [evName] });
          evId = ev.id;
          evCache.set(evName, evId);
        }
        const ss = await T.saveSession({ event_id: evId, city, date, venue });
        await T.saveTier({
          session_id: ss.id, name: tierName,
          face: Number(face) || 0, price_low: Number(low) || 0,
          stock_total: Number(stock) || 0,
        });
        ok++;
      } catch (e) { fail++; }
    }
    closeModal();
    toast(`导入完成：成功 ${ok} 行${fail ? `，失败 ${fail} 行` : ''}`, fail ? 'err' : 'ok');
    pageCatalog();
  };
}

/* ══════════════════ 4. 挂单矩阵 ══════════════════ */

async function pageListings() {
  const [rows, accData] = await Promise.all([T.listings({}), T.accounts()]);
  state.accounts = accData.accounts || [];
  const accs = state.accounts;

  const filtered = state.listingTab === 'all' ? rows : rows.filter(r => r.account_id === state.listingTab);

  $('#topbar-actions').innerHTML = `
    <select class="select" id="lst-filter" style="width:150px">
      <option value="all">全部账号</option>
      ${accs.map(a => `<option value="${esc(a.id)}" ${state.listingTab === a.id ? 'selected' : ''}>${esc(a.nick || a.id)}</option>`).join('')}
    </select>
    <button class="btn primary" id="btn-new-listing">新增挂单</button>`;

  $('#lst-filter').onchange = e => { state.listingTab = e.target.value; pageListings(); };
  $('#btn-new-listing').onclick = () => listingForm();

  // 同场同号重复挂单检测
  const dupMap = new Map();
  for (const r of rows) {
    if (r.status !== 'active') continue;
    const k = `${r.session_id}|${r.account_id}`;
    if (!dupMap.has(k)) dupMap.set(k, []);
    dupMap.get(k).push(r);
  }
  const dups = [...dupMap.values()].filter(v => v.length > 1);

  $('#view').innerHTML = `
    <div class="note" style="margin-bottom:14px">
      <div><strong>这一页是「哪个号挂了哪一场的闲鱼链接」的台账。</strong>
      闲鱼一条链接只能挂一个商品，所以每个号每场开一条低价链接引流（链接价只做曝光，客户进来问哪档就报哪档底价）。
      这里就是防止两个号挂同一场被判重复铺货，也方便哪天要改价、下架时知道去哪条链接上改。</div>
    </div>

    ${dups.length ? `<div class="note warn" style="margin-bottom:14px">
      <div><strong>有 ${dups.length} 组「同场同号」重复挂单。</strong>
      按你的口径，一个号一场只挂 1 条可以降低重复铺货判定，建议合并或下架多余的。</div>
    </div>` : ''}

    <div class="card">
      <div class="card-head">
        <h2>挂单<span class="sub">${filtered.length} 条</span></h2>
        <span class="muted" style="font-size:11px">链接价是引流价，报价用票档底价</span>
      </div>
      <div class="card-body flush">
        ${filtered.length ? `<div class="tbl-wrap"><table class="tbl">
          <thead><tr>
            <th>演出 / 场次</th><th class="num">票档</th><th>账号</th>
            <th class="num">链接价</th><th class="num">底价区间</th><th class="num">可售</th>
            <th>商品 ID</th><th>状态</th><th style="width:96px"></th>
          </tr></thead>
          <tbody>
            ${filtered.map(r => {
              const dup = (dupMap.get(`${r.session_id}|${r.account_id}`) || []).length > 1;
              const range = r.price_min != null && r.price_max != null
                ? (r.price_min === r.price_max ? money(r.price_min) : `${money(r.price_min)}–${money(r.price_max)}`)
                : '—';
              return `<tr>
                <td><strong>${esc(r.event_name)}</strong>
                  <div class="muted" style="font-size:11px">${esc(r.date)}${r.time ? ' ' + esc(r.time) : ''} · ${esc(r.city)}${r.venue ? ' · ' + esc(r.venue) : ''}</div></td>
                <td class="num muted">${r.tier_count || 0} 档</td>
                <td>${esc(accName(r.account_id))}</td>
                <td class="num muted">${money(r.list_price)}</td>
                <td class="num price">${range}</td>
                <td class="num muted">${r.stock != null ? r.stock : '—'}</td>
                <td class="muted" style="font-family:var(--mono);font-size:11px">${esc(r.item_id || '—')}</td>
                <td>${dup
                  ? '<span class="tag amber dot">重复</span>'
                  : r.status === 'active' ? '<span class="tag green dot">在挂</span>' : '<span class="tag dot">停用</span>'}</td>
                <td style="text-align:right">
                  <button class="btn tiny" data-editlst="${esc(r.id)}">改</button>
                  <button class="btn tiny danger" data-dellst="${esc(r.id)}">删</button>
                </td>
              </tr>`;
            }).join('')}
          </tbody>
        </table></div>` : emptyBox('还没有挂单', '挂单把「演出场次」和「账号 + 闲鱼商品」连起来，AI 才能从链接认出是哪场。', '新增挂单', 'btn-new-listing2')}
      </div>
    </div>`;

  $('#btn-new-listing2')?.addEventListener('click', () => listingForm());
  $$('[data-editlst]').forEach(el => el.onclick = () => listingForm(rows.find(r => r.id === el.dataset.editlst)));
  $$('[data-dellst]').forEach(el => el.onclick = async () => {
    if (!confirm('删除这条挂单？')) return;
    await T.deleteListing(el.dataset.dellst);
    toast('已删除', 'ok');
    pageListings();
  });
}

async function listingForm(row = null) {
  const sessions = await T.sessions({ withTiers: true });
  const accs = state.accounts;

  // 链接挂场次：一个号一场一条，客户从链接进来问哪档就报哪档
  const sessionOpts = sessions
    .filter(ss => (ss.tiers || []).some(t => t.enabled !== 0))
    .map(ss => {
      const lows = (ss.tiers || []).filter(t => t.price_low > 0).map(t => t.price_low);
      const range = lows.length ? ` · 底价 ${Math.min(...lows)}–${Math.max(...lows)}` : '';
      return { id: ss.id, label: `${ss.event_name} · ${ss.city} ${ss.date}${range}` };
    });

  modal(row ? '编辑挂单' : '新增挂单', `
    <div class="field"><label>演出场次</label>
      <select class="select" id="l-session">
        ${sessionOpts.map(o => `<option value="${esc(o.id)}" ${row?.session_id === o.id ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
      </select>
      <span class="hint">一条链接覆盖整场所有票档，不用一档一条。</span>
      ${sessionOpts.length ? '' : '<span class="hint">还没有场次，先去「票源」建。</span>'}
    </div>
    <div class="row">
      <div class="field"><label>账号</label>
        <select class="select" id="l-acc">
          ${accs.map(a => `<option value="${esc(a.id)}" ${row?.account_id === a.id ? 'selected' : ''}>${esc(a.nick || a.id)}</option>`).join('')}
        </select>
      </div>
      <div class="field"><label>闲鱼商品 ID</label>
        <input class="input" id="l-item" value="${esc(row?.item_id || '')}" placeholder="点击商品后地址栏的 id" />
      </div>
    </div>
    <div class="row">
      <div class="field"><label>链接价（引流）</label>
        <input class="input" id="l-price" type="number" value="${esc(row?.list_price || '')}" placeholder="99" /></div>
      <div class="field"><label>状态</label>
        <select class="select" id="l-status">
          ${[['active', '在挂'], ['paused', '暂停'], ['closed', '已下架']].map(([v, l]) =>
            `<option value="${v}" ${row?.status === v ? 'selected' : ''}>${l}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="field"><label>备注</label>
      <input class="input" id="l-note" value="${esc(row?.note || '')}" placeholder="素材变体编号等" /></div>`, `
    <button class="btn" data-close>取消</button>
    <button class="btn primary" id="l-save">保存</button>`);

  $('#l-save').onclick = async () => {
    const sessionId = $('#l-session').value;
    if (!sessionId) return toast('先建一个演出场次', 'err');
    const accId = $('#l-acc').value;
    if (!accId) return toast('没有可用账号', 'err');
    try {
      await T.saveListing({
        id: row?.id,
        session_id: sessionId,
        account_id: accId,
        item_id: $('#l-item').value.trim(),
        list_price: Number($('#l-price').value) || 0,
        status: $('#l-status').value,
        note: $('#l-note').value.trim(),
      });
    } catch (e) {
      return toast(String(e.message || e).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, ''), 'err');
    }
    closeModal();
    toast('已保存', 'ok');
    pageListings();
  };
}

/* ══════════════════ 5. 大盘 ══════════════════ */

async function pageMarket() {
  const [kws, rot] = await Promise.all([T.marketKeywords(), T.rotatorStatus()]);
  state.marketKwList = kws || [];
  state.rotator = rot || {};
  if (!state.marketKeyword && state.marketKwList.length) {
    state.marketKeyword = state.marketKwList[0].keyword;
  }

  $('#topbar-actions').innerHTML = `
    <button class="btn" id="btn-add-kw">加关键词</button>
    <button class="btn primary" id="btn-scan">立即采集</button>`;

  $('#btn-add-kw').onclick = () => {
    modal('添加采集关键词', `
      <div class="field"><label>关键词</label>
        <input class="input" id="kw" placeholder="周杰伦 上海 内场" />
        <span class="hint">建议按「艺人 + 城市 + 票档」拆成多个关键词，切片采样比翻页安全。</span></div>`, `
      <button class="btn" data-close>取消</button>
      <button class="btn primary" id="kw-save">添加</button>`);
    $('#kw-save').onclick = async () => {
      const v = $('#kw').value.trim();
      if (!v) return;
      // 关键词要落库：只记在内存里的话，采样前它就"消失"了，重启更是什么都不剩
      const r = await T.marketKeywordAdd(v);
      if (!r || !r.ok) return toast((r && r.reason) || '加不进去', 'err');
      state.marketKeyword = r.keyword || v;
      closeModal();
      pageMarket().then(() => toast('关键词已加，点「立即采集」开始', 'ok'));
    };
  };

  $('#btn-scan').onclick = async () => {
    if (!state.marketKeyword) return toast('先加一个关键词', 'err');
    toast('采集任务已下发，需要本机开着账号窗口', '');
    const r = await T.marketScan(state.marketKeyword);
    toast(r && r.ok ? '采集完成' : r?.reason || '采集未返回数据', r && r.ok ? 'ok' : 'err');
    pageMarket();
  };

  let trend = null;
  if (state.marketKeyword) {
    trend = await T.marketTrend(state.marketKeyword, state.marketDays);
  }

  $('#view').innerHTML = `
    <div class="split wide">
      <div class="card">
        <div class="card-head"><h2>关键词<span class="sub">${state.marketKwList.length}</span></h2></div>
        <div class="card-body flush" style="max-height:calc(100vh - 250px);overflow:auto">
          ${state.marketKwList.length ? `<div class="list">
            ${state.marketKwList.map(k => `
              <div class="list-item ${k.keyword === state.marketKeyword ? 'active' : ''}" data-kw="${esc(k.keyword)}">
                <div class="l1"><strong>${esc(k.keyword)}</strong>
                  <span style="font-size:10.5px;color:var(--text-3)">${k.samples} 次</span></div>
                <div class="l2">
                  <span>${k.last_ts ? `最近 ${timeAgo(k.last_ts)}` : '还没采过'}</span>
                  <span>最多 ${k.max_count || 0} 条</span>
                  <span class="kw-del" data-kwdel="${esc(k.keyword)}" title="删掉这个关键词">删</span>
                </div>
              </div>`).join('')}
          </div>` : emptyBox('还没有采集', '加一个关键词，比如「周杰伦 上海」。', '加关键词', 'kw-empty')}
        </div>
      </div>

      <div id="market-detail">${marketDetailHtml(trend)}</div>
    </div>

    ${rotatorCardHtml()}`;

  $('#btn-rot-toggle')?.addEventListener('click', async () => {
    const next = !state.rotator.enabled;
    await T.rotatorToggle(next);
    toast(next ? '自动采集已开启' : '自动采集已暂停', 'ok');
    pageMarket();
  });
  $('#btn-rot-run')?.addEventListener('click', async () => {
    toast('正在跑一片…');
    const r = await T.rotatorRunNow();
    toast(r && r.ok ? `采到 ${r.count} 条（${r.keyword} · ${r.slice}）` : r?.reason || '没采到', r && r.ok ? 'ok' : 'err');
    pageMarket();
  });

  $('#kw-empty')?.addEventListener('click', () => $('#btn-add-kw').click());
  $$('[data-kw]').forEach(el => el.onclick = () => { state.marketKeyword = el.dataset.kw; pageMarket(); });

  // 同行在售的标题 → 系统浏览器打开原帖（渲染进程里直接 <a href> 会把整个窗口导航走）
  $$('[data-open]').forEach(el => el.onclick = async () => {
    const r = await T.openExternal(el.dataset.open);
    if (!r || !r.ok) toast((r && r.reason) || '打不开这条链接', 'err');
  });

  // 删关键词：连它的历史采样一起删（不然采样表里还有，列表里那条又冒出来）
  $$('[data-kwdel]').forEach(el => el.onclick = async (ev) => {
    ev.stopPropagation();
    const kw = el.dataset.kwdel;
    const n = (state.marketKwList.find(k => k.keyword === kw) || {}).samples || 0;
    if (!confirm(`删除关键词「${kw}」？\n它名下 ${n} 次采样记录也会一起清掉，删了不能恢复。`)) return;
    const r = await T.marketKeywordDelete(kw, true);
    if (!r || !r.ok) return toast((r && r.reason) || '删不掉', 'err');
    if (state.marketKeyword === kw) state.marketKeyword = '';
    toast(`已删除「${kw}」${r.samples ? `（连带 ${r.samples} 次采样）` : ''}`, 'ok');
    pageMarket();
  });
}

function marketDetailHtml(trend) {
  if (!state.marketKeyword) {
    return `<div class="card"><div class="empty"><strong>选一个关键词</strong><p>这里显示价格分布和趋势。</p></div></div>`;
  }
  if (!trend || !trend.sampleCount) {
    return `<div class="card"><div class="empty">
      <strong>「${esc(state.marketKeyword)}」还没采到数据</strong>
      <p>点右上「立即采集」。需要本机有一个闲鱼账号窗口开着。</p>
    </div></div>`;
  }
  const t = trend.trend || [];
  const maxPrice = Math.max(...t.map(x => x.p90 || 0), 1);
  const last = trend.last;

  return `
    <div class="grid" style="gap:14px">
      <div class="grid g4" style="gap:12px">
        ${stat('样本', last.raw_count, '条', `已剔除自己 ${last.self_cnt} 条`)}
        ${stat('中位价', money(last.p50), '', '同场同行报价中位', 'accent')}
        ${stat('低价区', money(last.p10), '', 'P10 分位')}
        ${stat('高价区', money(last.p90), '', 'P90 分位')}
      </div>

      <div class="card">
        <div class="card-head">
          <h2>中位价走势<span class="sub">近 ${t.length} 天</span></h2>
          <div class="seg" id="day-seg">
            ${[7, 14, 30].map(d => `<button data-d="${d}" class="${state.marketDays === d ? 'on' : ''}">${d}天</button>`).join('')}
          </div>
        </div>
        <div class="card-body">
          <div class="trend">
            ${t.map(x => `
              <div class="bar-wrap" title="${x.date}：中位 ${x.p50}，样本 ${x.count}">
                <div class="bar" style="height:${Math.max(3, (x.p50 / maxPrice) * 100)}%"></div>
                <span class="cap">${x.date.slice(5)}</span>
              </div>`).join('')}
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head"><h2>同行在售<span class="sub">${(last.items || []).length} 条（已剔除自己）</span></h2></div>
        <div class="card-body flush">
          <div class="tbl-wrap" style="max-height:340px">
            <table class="tbl">
              <thead><tr><th>标题</th><th class="num">价格</th><th class="num">想要</th></tr></thead>
              <tbody>
                ${(last.items || []).slice(0, 80).map(it => `<tr>
                  <td style="max-width:420px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${it.id
                    ? `<button class="lnk" data-open="https://www.goofish.com/item?id=${encodeURIComponent(it.id)}" title="在浏览器里打开这条宝贝">${esc(it.title || '')}</button>`
                    : esc(it.title || '')}</td>
                  <td class="num price">${money(it.price)}</td>
                  <td class="num muted">${it.want || 0}</td>
                </tr>`).join('') || '<tr><td colspan="3" class="muted" style="text-align:center;padding:20px">无数据</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>`;
}

function rotatorCardHtml() {
  const r = state.rotator || {};
  const kws = r.keywords || [];
  const on = !!r.enabled;
  return `
    <div class="card mt14">
      <div class="card-head">
        <h2>自动采集<span class="sub">${on ? '运行中' : '已暂停'}</span></h2>
        <div style="display:flex;gap:7px;align-items:center">
          <span class="tag ${on ? 'green' : ''} dot">${on ? '开启' : '关闭'}</span>
          <button class="btn tiny" id="btn-rot-run">立即跑一片</button>
          <button class="btn tiny ${on ? 'danger' : 'primary'}" id="btn-rot-toggle">${on ? '暂停' : '开启'}</button>
        </div>
      </div>
      <div class="card-body">
        <div class="note" style="margin-bottom:14px">
          <div><strong>不翻页，切片。</strong>
          每个关键词切成 ${r.slicesPerKeyword || 6} 片（默认/低价/高价/价格带），
          每片只抓首屏，合并去重后能覆盖 150–300 条，风险只有翻页的几分之一。</div>
        </div>
        <div class="grid g4" style="gap:12px;margin-bottom:14px">
          ${stat('本小时已采', `${r.usedThisHour || 0}/${r.hourlyCap || 6}`, '片', '达到上限自动停')}
          ${stat('今日总片数', r.todaySlices || 0, '片', `关键词 ${kws.length} 个`)}
          ${stat('采集时段', r.dailyHours || '—', '点', r.hoursAllowed ? '当前时段内' : '当前不在时段')}
          ${stat('间隔', Math.round((r.gapMs || 12000) / 1000), '秒', '带 ±40% 随机抖动')}
        </div>
        ${r.lastError ? `<div class="note bad" style="margin-bottom:12px"><div>上次失败：${esc(r.lastError)}</div></div>` : ''}
        ${kws.length ? `<table class="tbl">
          <thead><tr><th>关键词</th><th class="num">今日</th><th class="num">上次条数</th>
            <th class="num">中位价</th><th>切片进度</th><th class="num">上次采集</th></tr></thead>
          <tbody>
            ${kws.map(k => `<tr>
              <td><strong>${esc(k.keyword)}</strong></td>
              <td class="num">${k.todayCount}</td>
              <td class="num">${k.lastCount || '—'}</td>
              <td class="num price">${k.p50 ? money(k.p50) : '—'}</td>
              <td><span class="tag">${k.inCycle + 1}/${r.slicesPerKeyword || 6}</span></td>
              <td class="num muted">${k.lastAt ? timeAgo(k.lastAt) : '未采'}</td>
            </tr>`).join('')}
          </tbody>
        </table>` : '<p style="color:var(--text-3);font-size:12px;margin:0">先加一个关键词，调度器才有活干。</p>'}
      </div>
    </div>`;
}

/* ══════════════════ 6. 待办 ══════════════════ */

async function pageTodo() {
  const [list, sales, sum] = await Promise.all([
    T.todo({ status: 'pending' }),
    T.sales({ limit: 60 }),
    T.saleSummary(),
  ]);
  const today = sum?.today || {};
  const total = sum?.total || {};
  const kinds = {
    reprice: ['改价', 'amber'],
    confirm: ['确认草稿', 'blue'],
    relogin: ['重新登录', 'red'],
    stock: ['补库存', 'amber'],
    market: ['采集失败', 'red'],
  };

  $('#topbar-actions').innerHTML = `
    <button class="btn" id="btn-todo-refresh">刷新</button>
    <button class="btn primary" id="btn-new-sale">记一笔成交</button>`;
  $('#btn-todo-refresh').onclick = () => pageTodo();
  $('#btn-new-sale').onclick = () => saleForm();

  $('#view').innerHTML = `
    <div class="note" style="margin-bottom:14px">
      <div><strong>改价只能在闲鱼 App 里手动做。</strong>
      待办里列出该改什么、改到多少；你在手机上改完，回来点「完成」。成交也在这里记一笔，今日盘面才有数。</div>
    </div>

    <div class="grid g3" style="margin-bottom:14px">
      ${stat('今日成交', today.orders ?? 0, '单', `${today.qty ?? 0} 张`)}
      ${stat('今日成交额', money0(today.amount ?? 0), '', `毛利 ${money0(today.profit ?? 0)}`, 'accent')}
      ${stat('累计成交', total.orders ?? 0, '单', `累计 ${money0(total.amount ?? 0)}`)}
    </div>

    <div class="grid g-2-1">
      <div class="card">
        <div class="card-head"><h2>成交记录<span class="sub">${(sales || []).length} 笔</span></h2></div>
        <div class="card-body flush">
          ${(sales || []).length ? `<table class="tbl">
            <thead><tr><th>票</th><th class="num">张</th><th class="num">成交</th>
              <th class="num">毛利</th><th>时间</th><th style="width:80px"></th></tr></thead>
            <tbody>
            ${sales.map(x => `<tr>
              <td><strong>${esc(x.title || '未命名')}</strong>
                <div class="muted" style="font-size:10.5px">${[x.buyer, x.note].filter(Boolean).map(esc).join(' · ') || '&nbsp;'}</div></td>
              <td class="num">${x.qty}</td>
              <td class="num price">${money0(x.amount)}</td>
              <td class="num">${money0(x.amount - x.cost)}</td>
              <td class="muted" style="font-size:11px">${timeAgo(x.sold_at)}</td>
              <td><div style="display:flex;gap:4px">
                <button class="btn tiny" data-edsale="${esc(x.id)}">改</button>
                <button class="btn tiny" data-delsale="${esc(x.id)}">删</button>
              </div></td>
            </tr>`).join('')}
            </tbody></table>` : emptyBox('还没有成交记录', '卖出一单就在这里记一笔，今日盘面会自动统计单数和金额。', '记一笔成交', 'sale-empty-btn')}
        </div>
      </div>

      <div class="card">
        <div class="card-head"><h2>待处理<span class="sub">${list.length} 件</span></h2></div>
        <div class="card-body flush">
          ${list.length ? `<div class="list">
            ${list.map(t => {
              const [label, color] = kinds[t.kind] || [t.kind, ''];
              return `<div class="list-item" style="cursor:default">
                <div class="l1">
                  <strong>${esc(t.title)}</strong>
                  <span class="tag ${color} dot">${esc(label)}</span>
                </div>
                ${t.body ? `<div class="l3" style="white-space:normal">${esc(t.body)}</div>` : ''}
                <div class="l2" style="align-items:center">
                  <span>${timeAgo(t.created_at)}</span>
                  <div style="margin-left:auto;display:flex;gap:6px">
                    <button class="btn tiny" data-dismiss="${esc(t.id)}">忽略</button>
                    <button class="btn tiny primary" data-done="${esc(t.id)}">完成</button>
                  </div>
                </div>
              </div>`;
            }).join('')}
          </div>` : emptyBox('没有待办', 'AI 判断需要你动手时，会在这里出现。', '', '')}
        </div>
      </div>
    </div>`;

  $('#sale-empty-btn')?.addEventListener('click', () => saleForm());
  $$('[data-edsale]').forEach(el => (el.onclick = () => {
    const x = (sales || []).find(v => v.id === el.dataset.edsale);
    if (x) saleForm(x);
  }));
  $$('[data-delsale]').forEach(el => (el.onclick = async () => {
    await T.deleteSale(el.dataset.delsale);
    toast('删了', 'ok');
    pageTodo();
  }));
  $$('[data-done]').forEach(el => el.onclick = async () => { await T.closeTodo(el.dataset.done, 'done'); pageTodo(); });
  $$('[data-dismiss]').forEach(el => el.onclick = async () => { await T.closeTodo(el.dataset.dismiss, 'dismissed'); pageTodo(); });
}

/* ══════════════════ 7. AI 设置 ══════════════════ */

async function pageAI() {
  const s = await T.settings();
  const hooks = (s['ai.chatHooks'] || []).join('\n');
  const clarify = (s['ai.clarifyHooks'] || []).join('\n');
  const redline = (s['ai.redline'] || []).join('\n');
  const tierMap = s['ai.tiers'] || {};

  $('#topbar-actions').innerHTML = `<button class="btn primary" id="btn-save-ai">保存</button>`;

  $('#view').innerHTML = `
    <div class="grid g-2-1">
      <div class="grid" style="gap:14px;align-content:start">

        <div class="card">
          <div class="card-head"><h2>模型</h2>
            <span class="muted" style="font-size:11px">不填 key 也能跑，走规则文案</span></div>
          <div class="card-body">
            <div class="row">
              <div class="field"><label>接口地址</label>
                <input class="input" id="ai-base" value="${esc(s['ai.baseUrl'] || '')}" placeholder="https://api.deepseek.com" /></div>
              <div class="field"><label>模型</label>
                <input class="input" id="ai-model" value="${esc(s['ai.model'] || '')}" placeholder="deepseek-chat" /></div>
            </div>
            <div class="field"><label>API Key</label>
              <input class="input" id="ai-key" type="password" value="${esc(s['ai.apiKey'] || '')}" placeholder="sk-..." />
              <span class="hint">模型只负责把话说明白，价格永远来自票档表。</span></div>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><h2>人设</h2></div>
          <div class="card-body">
            <textarea class="textarea" id="ai-persona" style="min-height:96px">${esc(s['ai.persona'] || '')}</textarea>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><h2>报价模板</h2>
            <span class="muted" style="font-size:11px">{session} {tier} {price} {qtyHint}</span></div>
          <div class="card-body">
            <textarea class="textarea" id="ai-tpl" style="min-height:88px">${esc(s['ai.quoteTemplate'] || '')}</textarea>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><h2>家常钩子</h2>
            <span class="muted" style="font-size:11px">报完价挑一句问，不催单</span></div>
          <div class="card-body">
            <textarea class="textarea" id="ai-hooks" style="min-height:120px">${esc(hooks)}</textarea>
            <span class="hint">一行一句。系统按买家 + 票档做散列挑选，不同客户看到的不同。</span>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><h2>追问钩子</h2>
            <span class="muted" style="font-size:11px">客户没说清场次时用</span></div>
          <div class="card-body">
            <textarea class="textarea" id="ai-clarify" style="min-height:80px">${esc(clarify)}</textarea>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><h2>红线词</h2>
            <span class="muted" style="font-size:11px">命中即转人工，绝不发出</span></div>
          <div class="card-body">
            <textarea class="textarea" id="ai-redline" style="min-height:104px">${esc(redline)}</textarea>
          </div>
        </div>
      </div>

      <div class="grid" style="gap:14px;align-content:start">
        <div class="card">
          <div class="card-head"><h2>三档决策</h2></div>
          <div class="card-body">
            <p style="margin:0 0 12px;font-size:11.5px;color:var(--text-3);line-height:1.6">
              自动发：直接回客户<br/>出草稿：生成后等你确认<br/>转人工：只提示，不发
            </p>
            ${Object.entries({
              greet: '打招呼', stock: '问有没有票', quote: '问价', chat: '闲聊',
              bargain: '压价', ship: '问发货', how_to_buy: '问怎么买',
              aftersale: '售后', complaint: '投诉', unknown: '看不懂',
            }).map(([k, label]) => `
              <div style="display:flex;align-items:center;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--line-soft)">
                <span style="font-size:12.5px">${label}</span>
                <select class="select tier-sel" data-intent="${k}" style="width:104px;padding:4px 8px;font-size:11.5px">
                  ${[['auto', '自动发'], ['draft', '出草稿'], ['handoff', '转人工']].map(([v, l]) =>
                    `<option value="${v}" ${tierMap[k] === v ? 'selected' : ''}>${l}</option>`).join('')}
                </select>
              </div>`).join('')}
          </div>
        </div>

        <div class="card">
          <div class="card-head"><h2>试一下</h2></div>
          <div class="card-body">
            <textarea class="textarea" id="try-in" style="min-height:60px" placeholder="输入客户会说的话，比如：内场1280还有吗，能便宜点不"></textarea>
            <button class="btn primary" id="btn-try" style="margin-top:9px;width:100%">生成回复</button>
            <div id="try-out" style="margin-top:10px"></div>
          </div>
        </div>
      </div>
    </div>`;

  $('#btn-save-ai').onclick = async () => {
    const tiers = {};
    $$('.tier-sel').forEach(el => (tiers[el.dataset.intent] = el.value));
    await T.saveSettings({
      'ai.baseUrl': $('#ai-base').value.trim(),
      'ai.model': $('#ai-model').value.trim(),
      'ai.apiKey': $('#ai-key').value.trim(),
      'ai.persona': $('#ai-persona').value,
      'ai.quoteTemplate': $('#ai-tpl').value,
      'ai.chatHooks': $('#ai-hooks').value.split('\n').map(x => x.trim()).filter(Boolean),
      'ai.clarifyHooks': $('#ai-clarify').value.split('\n').map(x => x.trim()).filter(Boolean),
      'ai.redline': $('#ai-redline').value.split('\n').map(x => x.trim()).filter(Boolean),
      'ai.tiers': tiers,
    });
    toast('AI 设置已保存，立即生效', 'ok');
  };

  $('#btn-try').onclick = async () => {
    const text = $('#try-in').value.trim();
    if (!text) return;
    $('#try-out').innerHTML = '<div class="loading" style="padding:14px">生成中…</div>';
    const r = await T.preview(text, '');
    if (!r) return;
    $('#try-out').innerHTML = r.reply
      ? `<div class="bubble out" style="max-width:100%;background:var(--accent)">${esc(r.reply)}</div>
         <div style="margin-top:8px;display:flex;gap:5px;flex-wrap:wrap">
           <span class="tag">${esc(r.intent)}</span>
           <span class="tag ${r.decision === 'auto' ? 'green' : r.decision === 'handoff' ? 'red' : 'amber'}">${esc(r.decision)}</span>
           <span class="tag blue">${esc(r.source)}</span>
           ${r.session ? `<span class="tag">${esc(r.session.label)}</span>` : ''}
           ${r.quote ? `<span class="tag amber">${esc(r.quote.tier)} · ${money(r.quote.price)}</span>` : ''}
         </div>
         ${r.priceIssue ? `<div class="note bad" style="margin-top:8px"><div>${esc(r.priceIssue.reason)}</div></div>` : ''}`
      : `<div class="note bad"><div>${esc(r.note || '无可发内容（可能命中红线）')}</div></div>`;
  };
}

/* ══════════════════ 8. 系统 ══════════════════ */

async function pageSettings() {
  const [p, s, data, upd, relaySt, wst] = await Promise.all([
    T.pulse(), T.settings(), D.accounts().catch(() => ({ accounts: [] })),
    T.updateState().catch(() => ({})), T.relayStatus().catch(() => ({})),
    T.webStatus ? T.webStatus().catch(() => ({})) : Promise.resolve({}),
  ]);
  state.accounts = data.accounts || [];
  const accs = state.accounts;
  state.update = upd || {};
  state.relay = relaySt || {};
  state.web = wst || {};

  $('#topbar-actions').innerHTML = `
    ${state.web.running ? '<button class="btn" id="btn-web-open">打开网页</button>' : ''}
    ${window.__DESK_WEB__ ? '' : '<button class="btn" id="btn-open-root">打开数据目录</button>'}`;
  $('#btn-open-root')?.addEventListener('click', () => D.openRoot());
  $('#btn-web-open')?.addEventListener('click', () => {
    if (window.__DESK_WEB__) window.open('/', '_blank');
    else T.webOpen();
  });

  $('#view').innerHTML = `
    <div class="grid g2">
      <div class="card">
        <div class="card-head"><h2>数据库</h2></div>
        <div class="card-body">
          <dl class="kv">
            <dt>文件</dt><dd style="font-family:var(--mono);font-size:11px;word-break:break-all">${esc(p.dbPath || '')}</dd>
            <dt>结构版本</dt><dd>v${esc(p.stats?.schemaVersion ?? '?')}</dd>
            <dt>大小</dt><dd>${((p.stats?.size || 0) / 1024).toFixed(0)} KB</dd>
            <dt>演出</dt><dd>${p.stats?.events ?? 0}</dd>
            <dt>场次</dt><dd>${p.stats?.sessions ?? 0}</dd>
            <dt>票档</dt><dd>${p.stats?.tiers ?? 0}</dd>
            <dt>挂单</dt><dd>${p.stats?.listings ?? 0}</dd>
          </dl>
        </div>
      </div>

      <div class="card">
        <div class="card-head"><h2>已登录账号<span class="sub">${accs.length}</span></h2></div>
        <div class="card-body flush" style="max-height:280px;overflow:auto">
          ${accs.length ? `<div class="list">
            ${accs.map(a => `<div class="list-item" style="cursor:default">
              <div class="l1"><strong>${esc(a.nick || a.name || a.id)}</strong>
                <span class="tag ${a.enabled === false ? '' : 'green'} dot">${a.enabled === false ? '停用' : '启用'}</span></div>
              <div class="l2"><span style="font-family:var(--mono);font-size:10.5px">${esc(a.id)}</span></div>
            </div>`).join('')}
          </div>` : '<div class="empty"><p>还没有账号。用原有的账号管理添加。</p></div>'}
        </div>
      </div>
    </div>

    <div class="card mt14">
      <div class="card-head"><h2>网页访问<span class="sub">在手机 / 笔记本浏览器里打开这个工作台</span></h2>
        <span class="tag ${state.web.running ? 'green dot' : 'dot'}">${state.web.running ? '运行中' : '未启动'}</span>
      </div>
      <div class="card-body">
        <label class="switch" style="margin-bottom:10px">
          <input type="checkbox" id="web-on" ${state.web.config?.enabled ? 'checked' : ''} />
          <span class="track"></span>
          <span>开启网页访问（客服台要一直开着，网页才有数据）</span>
        </label>
        <div class="row">
          <div class="field" style="max-width:140px"><label>端口</label>
            <input class="input" id="web-port" type="number" min="1024" max="65535"
                   value="${esc(state.web.config?.port || 7788)}" /></div>
          <div class="field"><label>访问范围</label>
            <select class="select" id="web-bind">
              <option value="lan" ${state.web.config?.bind !== 'local' ? 'selected' : ''}>局域网（同一 WiFi 下都能开）</option>
              <option value="local" ${state.web.config?.bind === 'local' ? 'selected' : ''}>仅本机（只在电脑上开）</option>
            </select></div>
          <div class="field"><label>访问口令</label>
            <input class="input" id="web-token" style="font-family:var(--mono)" value="${esc(state.web.config?.token || '')}" />
            <span class="hint">别人拿到地址也要输这个才能进</span></div>
        </div>

        ${state.web.running ? `<dl class="kv" style="margin-top:4px">
          <dt>本机</dt><dd><code style="cursor:pointer" data-copy="${esc(state.web.local || '')}">${esc(state.web.local || '')}</code></dd>
          ${(state.web.urls || []).map(u => `<dt>局域网</dt><dd><code style="cursor:pointer" data-copy="${esc(u)}">${esc(u)}</code></dd>`).join('')}
        </dl>
        ${(state.web.urls || []).length ? '' : '<p class="hint" style="margin:6px 0 0">没检测到局域网地址，检查一下 WiFi / 网线。</p>'}` : ''}

        <div style="display:flex;gap:8px;margin-top:14px">
          <button class="btn primary" id="web-save">保存并重启</button>
          <button class="btn" id="web-regen">换一个口令</button>
          ${state.web.running ? '<button class="btn" id="web-open2">打开网页</button>' : ''}
        </div>
        <p class="hint" style="margin-top:10px">聊天区的闲鱼页面是原生窗口，网页端只做只读会话列表；改价、发消息仍在桌面端或手机上操作。</p>
      </div>
    </div>

    <div class="card mt14">
      <div class="card-head"><h2>采集节奏</h2>
        <span class="muted" style="font-size:11px">建议一个号每小时不超过 6 片</span></div>
      <div class="card-body">
        <div class="row">
          <div class="field"><label>切片间隔（毫秒）</label>
            <input class="input" id="mk-gap" type="number" value="${esc(s['market.sliceGapMs'] || 12000)}" /></div>
          <div class="field"><label>每小时最多切片</label>
            <input class="input" id="mk-max" type="number" value="${esc(s['market.maxSlicesPerHour'] || 6)}" /></div>
          <div class="field"><label>每日采集时段</label>
            <input class="input" id="mk-hours" value="${esc(s['market.dailyHours'] || '9,13,19')}" /></div>
        </div>
        <label class="switch">
          <input type="checkbox" id="mk-self" ${s['market.excludeSelf'] !== false ? 'checked' : ''} />
          <span class="track"></span>
          <span>采集时剔除自己的链接（否则中位价会失真）</span>
        </label>
        <button class="btn primary" id="mk-save" style="margin-top:14px">保存采集设置</button>
      </div>
    </div>

    ${relayCardHtml(s)}
    ${updateCardHtml(s)}

    <div class="card mt14">
      <div class="card-head"><h2>关于</h2></div>
      <div class="card-body">
        <p style="margin:0 0 10px;font-size:12.5px;line-height:1.75;color:var(--text-2)">
          票务中台版：票源分层 → AI 报底价 → 大盘定价。<br/>
          出票在大麦票夹，发货在手机人工完成，本系统不碰凭证、不碰交付。
        </p>
        <div class="note">
          <div><strong>一个人管多个号的关键</strong>只有两条：AI 把该自动的自动掉，待办把该人做的攒成一屏。</div>
        </div>
      </div>
    </div>`;

  /* ── 网页访问 ── */
  $('#web-save')?.addEventListener('click', async () => {
    const r = await T.webApply({
      enabled: $('#web-on').checked,
      port: Number($('#web-port').value) || 7788,
      bind: $('#web-bind').value,
      token: $('#web-token').value.trim(),
    });
    if (!r || r.ok === false) { toast((r && r.error) || '没启动起来', 'err'); return; }
    toast($('#web-on').checked ? '网页版已开启' : '网页版已关闭', 'ok');
    pageSettings();
  });
  $('#web-regen')?.addEventListener('click', async () => {
    const r = await T.webApply({ regen: true });
    toast(r && r.ok ? '口令已换，旧口令立刻失效' : '换口令失败', r && r.ok ? 'ok' : 'err');
    pageSettings();
  });
  $('#web-open2')?.addEventListener('click', () => {
    if (window.__DESK_WEB__) window.open('/', '_blank');
    else T.webOpen();
  });
  $$('[data-copy]').forEach(el => {
    el.onclick = async () => {
      try {
        await navigator.clipboard.writeText(el.dataset.copy);
        toast('地址已复制', 'ok');
      } catch (e) { toast(el.dataset.copy, ''); }
    };
  });

  $('#mk-save').onclick = async () => {
    await T.saveSettings({
      'market.sliceGapMs': Number($('#mk-gap').value) || 12000,
      'market.maxSlicesPerHour': Number($('#mk-max').value) || 6,
      'market.dailyHours': $('#mk-hours').value.trim(),
      'market.excludeSelf': $('#mk-self').checked,
    });
    toast('已保存', 'ok');
  };

  /* ── 中继 ── */
  $('#relay-save')?.addEventListener('click', async () => {
    await T.saveSettings({
      'relay.url': $('#relay-url').value.trim(),
      'relay.token': $('#relay-token').value.trim(),
      'relay.pushWecom': $('#relay-wecom').value.trim(),
      'relay.enabled': $('#relay-on').checked,
    });
    if ($('#relay-on').checked) await T.relayStart();
    else await T.relayStop();
    toast('已保存并重连', 'ok');
    pageSettings();
  });
  $('#relay-test')?.addEventListener('click', async () => {
    const r = await T.pushTest($('#relay-wecom').value.trim());
    toast(r && r.ok ? '测试消息已发出，看群' : r?.reason || '推送失败', r && r.ok ? 'ok' : 'err');
  });
  $('#relay-push')?.addEventListener('click', async () => {
    await T.relayPush();
    toast('已推一次快照', 'ok');
  });

  /* ── 更新 ── */
  $('#up-save')?.addEventListener('click', async () => {
    await T.saveSettings({
      'update.feedUrl': $('#up-feed').value.trim().replace(/\/+$/, ''),
      'update.channel': $('#up-channel').value,
      'update.autoCheck': $('#up-autocheck').checked,
    });
    toast('更新设置已保存', 'ok');
    pageSettings();
  });
  $('#up-check')?.addEventListener('click', async () => {
    toast('检查中…');
    const st = await T.updateCheck();
    toast(st.phase === 'available' ? `发现新版本 ${st.latest}` : st.message || '已是最新', st.phase === 'available' ? 'ok' : '');
    pageSettings();
  });
  $('#up-download')?.addEventListener('click', async () => {
    toast('开始下载…');
    const st = await T.updateDownload();
    toast(st.phase === 'ready' ? '下载完成' : st.message || '下载失败', st.phase === 'ready' ? 'ok' : 'err');
    pageSettings();
  });
  $('#up-apply')?.addEventListener('click', async () => {
    const r = await T.updateApply();
    if (r && r.hint) modal('安装', `<pre class="code">${esc(r.hint)}</pre>`);
  });
}

function relayCardHtml(s) {
  const st = state.relay || {};
  const on = !!s['relay.enabled'];
  return `
    <div class="card mt14">
      <div class="card-head">
        <h2>手机中继</h2>
        <span class="tag ${st.connected ? 'green' : on ? 'amber' : ''} dot">
          ${st.connected ? '桌面已连上云端' : on ? (st.lastError || '连接中') : '未启用'}</span>
      </div>
      <div class="card-body">
        <div class="note" style="margin-bottom:14px">
          <div><strong>方向是反的：桌面主动连云端。</strong>
          家里宽带没有公网 IP、不用开端口、不买内网穿透。
          登录态永远留在本机，云端一行 cookie 都不存；电脑一关，手机端显示"离线"，不装在线。</div>
        </div>
        <div class="row">
          <div class="field" style="flex:2"><label>中继地址（wss）</label>
            <input class="input" id="relay-url" value="${esc(s['relay.url'] || '')}" placeholder="wss://your-domain.com/agent" /></div>
          <div class="field"><label>Token</label>
            <input class="input" id="relay-token" type="password" value="${esc(s['relay.token'] || '')}" placeholder="relay token" /></div>
        </div>
        <div class="field"><label>企业微信机器人 key（推送用）</label>
          <input class="input" id="relay-wecom" value="${esc(s['relay.pushWecom'] || '')}" placeholder="693a91f6-...-xxxx" />
          <span class="hint">群设置 → 添加机器人 → 复制 webhook 里 key= 后面那串。iOS 的 Web Push 靠不住，推送只能走这里。</span></div>
        <div style="display:flex;gap:9px;align-items:center;flex-wrap:wrap">
          <label class="switch" style="margin-right:auto">
            <input type="checkbox" id="relay-on" ${on ? 'checked' : ''} />
            <span class="track"></span><span>启用中继</span>
          </label>
          <button class="btn" id="relay-test">测试推送</button>
          <button class="btn" id="relay-push">立刻同步</button>
          <button class="btn primary" id="relay-save">保存并重连</button>
        </div>
        ${st.url ? `<p style="margin:12px 0 0;font-size:11px;color:var(--text-3);font-family:var(--mono)">
          已连 ${st.reconnects || 0} 次重连 · 上次连通 ${st.lastConnectedAt ? timeAgo(st.lastConnectedAt) : '—'}</p>` : ''}
      </div>
    </div>`;
}

function updateCardHtml(s) {
  const st = state.update || {};
  const phase = st.phase || 'idle';
  const badge = {
    idle: ['未检查', ''],
    checking: ['检查中', 'amber'],
    uptodate: ['已是最新', 'green'],
    available: [`可更新到 ${st.latest}`, 'amber'],
    downloading: [`下载中 ${Math.round((st.progress || 0) * 100)}%`, 'amber'],
    ready: ['已下载，可安装', 'green'],
    error: ['出错', 'red'],
  }[phase] || ['—', ''];

  return `
    <div class="card mt14">
      <div class="card-head">
        <h2>自动更新</h2>
        <span class="tag ${badge[1]} dot">${esc(badge[0])}</span>
      </div>
      <div class="card-body">
        <div class="note warn" style="margin-bottom:14px">
          <div><strong>不买签名也有办法，但两个平台不一样。</strong>
          Windows 打 NSIS 安装包可以静默升级；macOS 没签名只能"提示 → 下载 → 手动拖进应用程序"，
          覆盖后若提示损坏，执行 <code>xattr -cr /Applications/闲鱼票务台.app</code>。</div>
        </div>
        <div class="row">
          <div class="field" style="flex:2"><label>更新来源</label>
            <input class="input" id="up-feed" value="${esc(s['update.feedUrl'] || '')}" placeholder="https://github.com/用户名/仓库名" />
            <span class="hint">填 GitHub 仓库地址就直接读它的 Releases（推荐）；也可填静态目录根地址，下面放 latest.json。</span></div>
          <div class="field" style="max-width:150px"><label>通道</label>
            <select class="select" id="up-channel">
              ${[['stable', '稳定版'], ['beta', '测试版']].map(([v, l]) =>
                `<option value="${v}" ${s['update.channel'] === v ? 'selected' : ''}>${l}</option>`).join('')}
            </select>
          </div>
        </div>
        <label class="switch" style="margin-bottom:12px">
          <input type="checkbox" id="up-autocheck" ${s['update.autoCheck'] !== false ? 'checked' : ''} />
          <span class="track"></span><span>启动时自动检查</span>
        </label>
        <div style="display:flex;gap:9px;flex-wrap:wrap;align-items:center">
          <span class="muted" style="font-size:11.5px;margin-right:auto">当前 v${esc(st.current || '')}${st.message ? ` · ${esc(st.message)}` : ''}</span>
          <button class="btn" id="up-save">保存设置</button>
          <button class="btn" id="up-check">检查更新</button>
          ${phase === 'available' ? '<button class="btn primary" id="up-download">下载</button>' : ''}
          ${phase === 'downloading' ? `<button class="btn" disabled>下载中 ${Math.round((st.progress || 0) * 100)}%</button>` : ''}
          ${phase === 'ready' ? '<button class="btn primary" id="up-apply">立即安装</button>' : ''}
        </div>
        ${st.notes ? `<pre class="code" style="margin-top:12px">${esc(st.notes)}</pre>` : ''}
      </div>
    </div>`;
}

/* ══════════════════ 启动 ══════════════════ */

async function refreshBadges() {
  try {
    const p = await T.pulse();
    const tb = p.todoPending || 0;
    const el = $('#nav-todo-badge');
    el.hidden = !tb;
    el.textContent = tb > 99 ? '99+' : tb;
    $('#db-line').textContent = `${p.stats?.sessions ?? 0} 场 · ${p.stats?.listings ?? 0} 挂单`;
  } catch (_) { $('#db-line').textContent = '库未就绪'; }
}

/* ── 明亮 / 黑夜主题 ──────────────────────────────
   界面配色在 style.css 的 html[data-theme=dark] 里，这里只负责：
   切 class、记住选择、告诉主进程把标题栏那些原生控件也换过去。
   首屏那一帧由 index.html 里的内联脚本先定，不会闪白。 */
function themeNow() {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}
function applyTheme(t, persist) {
  const dark = t === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  // 首屏内联脚本压在 <html> 上的背景色到这里就交给 CSS 变量了
  document.documentElement.style.background = '';
  if (persist) { try { localStorage.setItem('desk.theme', dark ? 'dark' : 'light'); } catch (e) {} }
  const btn = document.getElementById('theme-btn');
  if (btn) btn.title = (dark ? '切到明亮模式' : '切到黑夜模式') + '（Ctrl+Shift+L）';
  try { D.themeSave?.(dark ? 'dark' : 'light'); } catch (e) {}
}
function toggleTheme() { applyTheme(themeNow() === 'dark' ? 'light' : 'dark', true); }
function bindTheme() {
  const btn = document.getElementById('theme-btn');
  if (btn) btn.onclick = toggleTheme;
  document.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.key.toLowerCase() !== 'l') return;
    e.preventDefault();
    toggleTheme();
  });
  applyTheme(themeNow(), false);
}

function boot() {
  // 三块栏的宽度、主菜单折叠状态都是用户自己拖出来的，先在启动时还原
  panesStored();
  zoomStored();
  bindRail();
  bindTheme();
  // Ctrl+Shift+B 折叠/展开主菜单（按钮的 tooltip 这么写的，得真有）
  document.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.key.toLowerCase() !== 'b') return;
    e.preventDefault();
    const btn = document.getElementById('rail-fold');
    if (btn) btn.click();
  });

  $('#btn-root').onclick = () => D.openRoot?.();
  $$('.nav-item').forEach(el => (el.onclick = () => go(el.dataset.route)));

  window.addEventListener('hashchange', () => {
    const r = location.hash.replace('#', '');
    if (r && r !== state.route) go(r);
  });

  const route = location.hash.replace('#', '') ||
    new URLSearchParams(location.search).get('tab') || 'overview';
  go(route);
  // 主窗口点某个入口时，直接切过去，不用重开窗口
  window.desk.onGoto?.(tab => go(tab));

  /* 桌面端一直在轮询各账号的会话，主进程 700ms 合并一次推过来。
     这里只做"就地刷新"：绝不整页重绘，否则客服正在打的字会被清掉。 */
  D.onState?.((payload) => {
    if (!payload) return;
    if (payload.inbox) state.inbox = payload.inbox;
    if (payload.runtime) state.runtime = payload.runtime;
    if (payload.open) state.openAccs = payload.open;
    if (state.route !== 'inbox') return;
    paintLiveBadges();
    if (window.__DESK_WEB__) wcPaintList();
  });
  // 原生窗口镜像的帧
  D.onFrame?.(wcOnFrame);
  // 桌面端那个号出滑块验证了：停投屏，让人去桌面过验证，别继续点
  D.onBlocked?.((b) => {
    if (!b || !b.accId) return;
    if (wc.accId === b.accId) {
      if (wc.mirror) wcMirrorOff();
      wcHint(`${accName(b.accId)} 弹出验证（${b.text}），请到桌面端人工过一下验证`, 'warn');
    } else {
      wcHint(`${accName(b.accId)} 弹出验证，桌面端需要人工处理`, 'warn');
    }
  });
  // 标签页被压到后台时主进程会把镜像停掉，切回来自己接上
  document.addEventListener('visibilitychange', () => {
    if (!window.__DESK_WEB__ || document.visibilityState !== 'visible') return;
    if (wc.mirror && wc.accId) D.mirrorStart?.(wc.accId).catch(() => {});
  });
  refreshBadges();
  setInterval(refreshBadges, 30000);
}

document.addEventListener('DOMContentLoaded', boot);
