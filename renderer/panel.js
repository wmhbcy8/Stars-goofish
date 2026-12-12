'use strict';

const api = window.desk;

let state = { accounts: [], runtime: {}, inbox: [], ai: {}, open: [], root: '' };
let scripts = [];
let pricing = [];
const drafts = new Map();
let accSig = '';
let inboxSig = '';
let currentTab = 'work';
let lastActiveId = null;
let qrScripts = [];
let qrFilter = '';

/* ---------------- 工具 ---------------- */

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

function toast(msg, kind) {
  const el = document.createElement('div');
  el.textContent = msg;
  el.style.cssText = `position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:200;
    padding:9px 16px;border-radius:9px;color:#fff;font-size:13px;box-shadow:0 6px 20px rgba(0,0,0,.15);
    background:${kind === 'err' ? '#dc2626' : kind === 'warn' ? '#d97706' : '#111827'}`;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2200);
}

function ago(ts) {
  if (!ts) return '—';
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return `${s} 秒前`;
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  return `${Math.floor(s / 86400)} 天前`;
}

function cookieInfo(acc, rt) {
  if (!acc.cookieSince) return { label: '—', cls: '' };
  const days = (Date.now() - acc.cookieSince) / 86400000;
  const left = 7 - days;
  if (left <= 1) return { label: `${days.toFixed(1)} 天 · 该重扫`, cls: 'off' };
  if (left <= 2) return { label: `${days.toFixed(1)} 天 · 将到期`, cls: 'warn' };
  return { label: `${days.toFixed(1)} 天`, cls: 'ok' };
}

function accName(id) {
  const a = state.accounts.find(x => x.id === id);
  return a ? a.name : id;
}

/* ---------------- 工作台 ---------------- */

function accUnread(accId) {
  return state.inbox.reduce((n, it) => n + (it.accId === accId ? (it.unread || 0) : 0), 0);
}

function renderWork() {
  const list = state.accounts.filter(a => a.enabled !== false);
  const openSet = new Set(state.open || []);
  $('#workList').innerHTML = list.map((a, i) => {
    const rt = state.runtime[a.id] || {};
    const un = accUnread(a.id);
    const active = a.id === state.active;
    return `<div class="acc-row ${active ? 'active' : ''}" data-id="${esc(a.id)}">
      <div class="avatar">${String(i + 1).padStart(2, '0')}</div>
      <div class="acc-main">
        <div class="acc-name">${esc(a.name)}${rt.online ? '<i class="dot on"></i>' : '<i class="dot"></i>'}</div>
        <div class="acc-sub">${esc(a.owner || '未绑定主体')}${openSet.has(a.id) ? ' · 已打开' : ''}</div>
      </div>
      ${un ? `<span class="badge">${un}</span>` : ''}
      <button class="row-x" data-close="${esc(a.id)}" title="关闭这个号">×</button>
    </div>`;
  }).join('') || '<div class="muted pad">没有启用的账号</div>';

  const onCount = Object.values(state.runtime).filter(r => r.online).length;
  $('#workOnline').textContent = `在线 ${onCount}/${list.length}`;
  $('#chatEmpty').style.display = state.active ? 'none' : 'block';
}

function renderQR() {
  const list = $('#qrList');
  const kw = qrFilter.trim();
  const items = qrScripts.filter(s => !kw || String(s.content).includes(kw) || (s.keywords || []).some(k => String(k).includes(kw)));
  if (!state.active) { list.innerHTML = '<div class="qr-empty">先选左边一个号</div>'; return; }
  if (!items.length) { list.innerHTML = '<div class="qr-empty">这个号没有可用话术<br/>去「话术库」加几条</div>'; return; }
  const labels = { account: '本号专用', group: '分组', shared: '共享' };
  let html = '', last = '';
  for (const s of items) {
    if (s.scope !== last) { html += `<div class="qr-group">${labels[s.scope] || s.scope}</div>`; last = s.scope; }
    html += `<div class="qr-item" data-id="${esc(s.id)}" title="双击填入输入框">
      <div class="qr-text">${esc(s.content)}</div>
      ${(s.keywords || []).length ? `<div class="qr-kw">${esc((s.keywords || []).join(' · '))}</div>` : ''}
    </div>`;
  }
  list.innerHTML = html;
}

async function loadQR() {
  if (!state.active) { qrScripts = []; renderQR(); return; }
  try { qrScripts = await api.scriptsForAccount(state.active); } catch (e) { qrScripts = []; }
  renderQR();
}

$('#qrRefresh').addEventListener('click', async () => { await loadQR(); toast('话术已刷新'); });

$('#qrSearch').addEventListener('input', (e) => { qrFilter = e.target.value; renderQR(); });

$('#qrList').addEventListener('dblclick', async (e) => {
  const item = e.target.closest('.qr-item');
  if (!item) return;
  const s = qrScripts.find(x => x.id === item.dataset.id);
  if (!s) return;
  const r = await api.fill(state.active, s.content);
  if (!r.ok) toast('没找到输入框，先点开一个会话', 'warn');
});

api.onFilled((d) => {
  if (d && d.ok) toast('已填入输入框，确认后点发送');
  else toast('没找到输入框，先点开一个会话', 'warn');
});

$('#workList').addEventListener('click', async (e) => {
  const closeBtn = e.target.closest('button[data-close]');
  if (closeBtn) {
    e.stopPropagation();
    await api.close(closeBtn.dataset.close);
    return;
  }
  const row = e.target.closest('.acc-row');
  if (!row) return;
  const id = row.dataset.id;
  lastActiveId = id;
  if (!(state.open || []).includes(id)) await api.open(id);
  else await api.activate(id);
  state.active = id;
  renderWork();
});

/* 把聊天区的位置告诉主进程，网页视图贴在这个矩形里 */
function reportChatRect() {
  if (currentTab !== 'work') return;
  const r = $('#chatArea').getBoundingClientRect();
  api.layout({ x: r.left, y: r.top, width: r.width, height: r.height });
}

let rectRaf = 0;
function scheduleChatRect() {
  if (rectRaf) return;
  rectRaf = requestAnimationFrame(() => { rectRaf = 0; reportChatRect(); });
}
new ResizeObserver(scheduleChatRect).observe(document.body);
new ResizeObserver(scheduleChatRect).observe($('#chatArea'));
window.addEventListener('resize', scheduleChatRect);

/* ---------------- 两侧折叠 ---------------- */

const SIDE_KEY = 'desk.sideCollapsed';
function loadSideState() {
  try { return JSON.parse(localStorage.getItem(SIDE_KEY) || '{}') || {}; } catch (e) { return {}; }
}
function saveSideState(o) {
  try { localStorage.setItem(SIDE_KEY, JSON.stringify(o)); } catch (e) {}
}

function applyCollapsed() {
  const st = loadSideState();
  const left = !!st.left;
  const right = !!st.right;
  $('.acc-side').classList.toggle('collapsed', left);
  $('#qrPanel').classList.toggle('collapsed', right);
  $('#sideLeftToggle').textContent = left ? '▶' : '◀';
  $('#sideRightToggle').textContent = right ? '◀' : '▶';
  $('#sideLeftToggle').title = left ? '展开账号列表' : '收起账号列表';
  $('#sideRightToggle').title = right ? '展开话术栏' : '收起话术栏';
  scheduleChatRect();
  setTimeout(scheduleChatRect, 200);
}

function toggleSide(which) {
  const st = loadSideState();
  st[which] = !st[which];
  saveSideState(st);
  applyCollapsed();
}

$('#sideLeftToggle').addEventListener('click', (e) => { e.stopPropagation(); toggleSide('left'); });
$('#sideRightToggle').addEventListener('click', (e) => { e.stopPropagation(); toggleSide('right'); });
/* 收起状态点右栏任意处直接展开 */
$('#qrPanel').addEventListener('click', (e) => {
  if (!$('#qrPanel').classList.contains('collapsed')) return;
  if (e.target.closest('#sideRightToggle')) return;
  toggleSide('right');
});

applyCollapsed();

api.onActive((id) => {
  state.active = id;
  if (id) lastActiveId = id;
  renderWork();
  loadQR();
});

/* ---------------- 账号矩阵 ---------------- */

function renderAccounts() {
  const rows = state.accounts.map(acc => {
    const rt = state.runtime[acc.id] || {};
    const ck = cookieInfo(acc, rt);
    const online = rt.online === true;
    const isOpen = state.open.includes(acc.id);
    return `<tr data-acc="${acc.id}">
      <td><b>${esc(acc.name)}</b><div class="muted mini">${esc(acc.id)}</div></td>
      <td><span class="pill ${isOpen ? (online ? 'ok' : 'off') : ''}" data-role="status">
        ${isOpen ? (online ? '在线' : '未登录') : '未启动'}
      </span></td>
      <td data-role="unread">${rt.unread || 0}</td>
      <td><span class="pill ${ck.cls}" data-role="ck">${ck.label}</span></td>
      <td class="mini"><input data-field="owner" value="${esc(acc.owner)}" placeholder="哪位家人" /></td>
      <td class="mini"><input data-field="group" value="${esc(acc.group)}" placeholder="分组" /></td>
      <td class="mini"><input data-field="proxy" class="wide" value="${esc(acc.proxy)}" placeholder="http=127.0.0.1:7890" /></td>
      <td>
        <div class="row-actions">
          <button data-act="open">打开</button>
          <button data-act="focus">切到前台</button>
          <button data-act="reload">重载</button>
          <button data-act="close">关闭</button>
          <button data-act="debug">采集调试</button>
        </div>
      </td>
    </tr>`;
  }).join('');
  $('#accRows').innerHTML = rows;
}

function patchAccountRows() {
  for (const acc of state.accounts) {
    const tr = document.querySelector(`tr[data-acc="${acc.id}"]`);
    if (!tr) continue;
    const rt = state.runtime[acc.id] || {};
    const isOpen = state.open.includes(acc.id);
    const status = tr.querySelector('[data-role="status"]');
    status.textContent = isOpen ? (rt.online ? '在线' : '未登录') : '未启动';
    status.className = `pill ${isOpen ? (rt.online ? 'ok' : 'off') : ''}`;
    tr.querySelector('[data-role="unread"]').textContent = rt.unread || 0;
    const ck = cookieInfo(acc, rt);
    const ckEl = tr.querySelector('[data-role="ck"]');
    ckEl.textContent = ck.label;
    ckEl.className = `pill ${ck.cls}`;
  }
}

$('#accRows').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const tr = btn.closest('tr');
  const id = tr.dataset.acc;
  const act = btn.dataset.act;
  if (act === 'open') await api.open(id, true);
  if (act === 'focus') await api.focus(id);
  if (act === 'reload') await api.reload(id);
  if (act === 'close') await api.close(id);
  if (act === 'debug') {
    const r = await api.debug(id);
    if (!r.ok) toast('先打开这个账号窗口', 'warn');
  }
});

$('#accRows').addEventListener('change', async (e) => {
  const input = e.target.closest('input[data-field]');
  if (!input) return;
  const id = input.closest('tr').dataset.acc;
  await api.saveAccount(id, { [input.dataset.field]: input.value.trim() });
  toast('已保存');
});

$('#btnOpenAll').addEventListener('click', async () => {
  const r = await api.openAll(null, 3500);
  toast(`开始启动 ${r.count} 个账号，每 ${r.staggerMs / 1000} 秒一个（后台静默）`);
});

$('#btnRoot').addEventListener('click', () => api.openRoot());

// 票源 / 大盘 / 待办 / AI 这些管理页住在独立的「运营台」窗口，不占聊天台
$('#btnConsole').addEventListener('click', () => api.console());

/* ---------------- 收件箱 ---------------- */

function msgRiskClass(item) {
  const r = item.suggestion && item.suggestion.risk;
  return r === 'high' ? 'high' : r === 'medium' ? 'medium' : r === 'low' ? 'low' : '';
}

function renderInbox() {
  const unreadSum = state.inbox.reduce((n, x) => n + (x.unread || 0), 0);
  const sumEl = $('#inboxSummary');
  if (sumEl) sumEl.textContent = `共 ${state.inbox.filter(x => x.preview).length} 条会话 · 未读 ${unreadSum}`;

  const list = state.inbox
    .filter(x => x.preview)
    .sort((a, b) => ((b.unread > 0) - (a.unread > 0)) || ((b.ts || 0) - (a.ts || 0)))
    .slice(0, 80);

  if (!list.length) {
    $('#inboxList').innerHTML = '<div class="card muted">还没有消息。先在「账号矩阵」打开账号，点「采集调试」校准一次选择器，收到新消息后这里会自动出现。</div>';
    return;
  }

  $('#inboxList').innerHTML = list.map(item => {
    const s = item.suggestion || {};
    const dec = item.decision || {};
    const draft = drafts.has(item.key) ? drafts.get(item.key) : (s.reply || '');
    const tags = [];
    if (s.intent) tags.push(`<span class="tag info">意图 ${esc(s.intent)}</span>`);
    if (s.confidence != null) tags.push(`<span class="tag">置信 ${(s.confidence * 100).toFixed(0)}%</span>`);
    if (s.risk) tags.push(`<span class="tag ${esc(s.risk)}">风险 ${esc(s.risk)}</span>`);
    if (dec.action) tags.push(`<span class="tag info">${dec.action === 'auto' ? '可自动发' : dec.action === 'confirm' ? '需确认' : '转人工'}</span>`);
    if (s.quote) tags.push(`<span class="tag info">报价 ${esc(s.quote.price)}${s.floor != null ? `（底价 ${esc(s.floor)}）` : ''}</span>`);
    if (s.guard) tags.push(`<span class="tag high">${esc(s.guard.reason)}</span>`);
    if (s.source) tags.push(`<span class="tag">${s.source === 'llm' ? 'AI' : '话术'}</span>`);
    if (item.sent) tags.push(`<span class="tag">${item.auto ? '自动已发' : '已发送'}</span>`);
    return `<div class="msg ${msgRiskClass(item)}" data-key="${esc(item.key)}">
      <div class="head">
        <b>${esc(item.nick || '未知买家')}</b>
        <span>${esc(accName(item.accId))}</span>
        <span>${item.unread ? `未读 ${item.unread}` : ''}</span>
        <span>${esc(item.timeLabel || ago(item.ts))}</span>
      </div>
      <div class="preview">${esc(item.preview)}</div>
      <div class="tags">${tags.join('')}</div>
      <textarea data-role="draft" placeholder="AI 建议或手写回复">${esc(draft)}</textarea>
      <div class="row-actions" style="margin-top:8px">
        <button data-act="ai">AI 建议</button>
        <button data-act="send" class="primary">发送</button>
        <button data-act="copy">复制</button>
        <button data-act="ignore">忽略</button>
      </div>
    </div>`;
  }).join('');
}

$('#inboxRefresh').addEventListener('click', async () => {
  await api.inboxRefresh();
  toast('已刷新，正在重新采集各号会话');
});

$('#inboxMarkRead').addEventListener('click', async () => {
  await api.markAllRead(null);
  toast('已全部标为已读');
});

$('#inboxClear').addEventListener('click', async () => {
  if (!confirm('清空收件箱？只清本地记录，不影响闲鱼里的聊天。')) return;
  await api.clearInbox(null);
  toast('收件箱已清空');
});

$('#inboxList').addEventListener('input', (e) => {
  const ta = e.target.closest('textarea[data-role="draft"]');
  if (!ta) return;
  drafts.set(ta.closest('.msg').dataset.key, ta.value);
});

$('#inboxList').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const box = btn.closest('.msg');
  const key = box.dataset.key;
  const item = state.inbox.find(x => x.key === key);
  if (!item) return;
  const ta = box.querySelector('textarea');
  const act = btn.dataset.act;

  if (act === 'ai') {
    btn.disabled = true;
    btn.textContent = '生成中…';
    try {
      const th = await api.thread(item.accId, item.nick);
      const history = (th.thread || []).filter(t => t.text).slice(-6)
        .map(t => ({ role: t.dir === 'buyer' ? 'buyer' : 'seller', text: t.text }));
      const { result, decision } = await api.aiSuggest(key, ta.value || item.preview, item.accId, history);
      item.suggestion = result;
      item.decision = decision;
      drafts.set(key, result.reply || ta.value);
      ta.value = result.reply || ta.value;
      renderInbox();
      if (result.error) toast('模型调用失败，已回退话术：' + result.error, 'warn');
    } catch (err) {
      toast('AI 失败：' + err.message, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = 'AI 建议';
    }
    return;
  }

  if (act === 'send') {
    const text = (ta.value || '').trim();
    if (!text) return toast('先写点内容', 'warn');

    // 报价低于底价：只提示不拦截，需要再点一次确认
    const guard = (item.suggestion && item.suggestion.guard) || null;
    if (guard && btn.dataset.armed !== '1') {
      btn.dataset.armed = '1';
      btn.textContent = '低于底价，仍要发送';
      btn.classList.add('danger');
      toast(guard.reason + '，确认要发请再点一次', 'warn');
      return;
    }
    const r = await api.send(item.accId, item.nick, text, key, false);
    if (!r.ok) toast(r.reason === 'window_not_open' ? '这个账号窗口没打开' : '发送未执行', 'warn');
    else toast('已下发到窗口，等待回显校验');
    return;
  }

  if (act === 'copy') {
    await navigator.clipboard.writeText(ta.value || '');
    toast('已复制');
    return;
  }

  if (act === 'ignore') {
    state.inbox = state.inbox.filter(x => x.key !== key);
    renderInbox();
  }
});

/* ---------------- 话术库 ---------------- */

function renderScripts() {
  const accOptions = state.accounts.map(a => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('');
  if ($('#sAccount').children.length !== state.accounts.length) $('#sAccount').innerHTML = accOptions;

  $('#scriptRows').innerHTML = scripts.map(s => {
    const scopeLabel = { shared: '共享', group: '分组', account: '单账号' }[s.scope] || s.scope;
    const owner = s.scope === 'account' ? accName(s.accountId) : (s.scope === 'group' ? (s.group || '') : '全部');
    return `<tr>
      <td><span class="pill">${scopeLabel}</span></td>
      <td class="mini">${esc(owner)}</td>
      <td class="mini">${esc((s.keywords || []).join(' | '))}</td>
      <td style="max-width:420px">${esc(s.content)}</td>
      <td>${s.priority}</td>
      <td>${s.forbidAuto ? '<span class="pill warn">仅人工</span>' : '<span class="pill ok">可自动</span>'}</td>
      <td><button class="ghost" data-del="${esc(s.id)}">删除</button></td>
    </tr>`;
  }).join('') || '<tr><td colspan="7" class="muted">还没有话术</td></tr>';
}

$('#scriptRows').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-del]');
  if (!btn) return;
  await api.deleteScript(btn.dataset.del);
  scripts = await api.scripts();
  renderScripts();
  toast('已删除');
});

$('#sAdd').addEventListener('click', async () => {
  const scope = $('#sScope').value;
  const content = $('#sContent').value.trim();
  const keywords = $('#sKeywords').value.trim();
  if (!content || !keywords) return toast('关键词和内容都要填', 'warn');
  const payload = {
    scope,
    group: $('#sGroup').value.trim() || null,
    accountId: scope === 'account' ? $('#sAccount').value : null,
    keywords,
    content,
    priority: Number($('#sPriority').value) || 50,
    forbidAuto: $('#sForbid').checked
  };
  await api.saveScript(payload);
  scripts = await api.scripts();
  renderScripts();
  $('#sContent').value = '';
  $('#sKeywords').value = '';
  toast('已新增');
});

/* ---------------- 价目表 ---------------- */

function renderPricing() {
  $('#priceRows').innerHTML = pricing.map(r => `<tr>
    <td class="mini">${esc(r.date)}</td>
    <td>${esc(r.event)}</td>
    <td class="mini">${esc(r.city)}</td>
    <td>${esc(r.name)}</td>
    <td class="mini">${esc(r.face)}</td>
    <td><input class="mini-num" type="number" data-id="${esc(r.id)}" data-field="price_low" value="${esc(r.price_low)}" /></td>
    <td class="mini">${esc(r.stock)}</td>
    <td><button class="ghost" data-delp="${esc(r.id)}">删除</button></td>
  </tr>`).join('') || '<tr><td colspan="8" class="muted">还没有票档，去运营台的「票源」按场次录入</td></tr>';
}

$('#priceRows').addEventListener('change', async (e) => {
  const inp = e.target.closest('input[data-field]');
  if (!inp) return;
  const row = pricing.find(x => x.id === inp.dataset.id);
  if (!row) return;
  row[inp.dataset.field] = Number(inp.value) || 0;
  await api.savePricing({ id: row.id, price_low: row.price_low });
  pricing = await api.pricing();
  renderPricing();
  toast('底价已改，AI 下一次报价就用新价');
});

$('#priceRows').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-delp]');
  if (!btn) return;
  await api.deletePricing(btn.dataset.delp);
  pricing = await api.pricing();
  renderPricing();
  toast('已删除');
});

$('#pToCatalog')?.addEventListener('click', () => api.console('catalog'));

/* ---------------- 自动回复开关 ---------------- */

function renderAutoToggle() {
  const on = !!(state.ai && state.ai.autoSend);
  const btn = $('#autoToggle');
  if (!btn) return;
  btn.textContent = on ? '自动回复：开' : '自动回复：关';
  btn.classList.toggle('on', on);
}

$('#autoToggle').addEventListener('click', async () => {
  const on = !!(state.ai && state.ai.autoSend);
  const patch = { autoSend: !on };
  state.ai = Object.assign({}, state.ai, await api.aiSet(patch));
  renderAutoToggle();
  renderSettings();
  toast(state.ai.autoSend ? '自动回复已开启（仅白名单意图，会延迟几秒再发）' : '自动回复已关闭，新消息只出草稿');
});

/* ---------------- 设置 ---------------- */

function renderSettings() {
  const ai = state.ai || {};
  $('#aiEnabled').checked = !!ai.enabled;
  $('#aiAutoSend').checked = !!ai.autoSend;
  $('#aiAutoBargain').checked = ai.autoBargain !== false;
  $('#aiBaseURL').value = ai.baseURL || '';
  $('#aiModel').value = ai.model || '';
  $('#aiKey').value = ai.apiKey || '';
  $('#aiMinConf').value = ai.minConfidence != null ? ai.minConfidence : 0.55;
  $('#aiIntents').value = (ai.autoSendIntents || []).join(',');
  $('#rootPath').textContent = state.root || '';
  $('#codePath').textContent = state.codeRoot || '';
  loadStyle();
  $('#aiStatus').textContent = ai.enabled ? (ai.apiKey ? '已启用' : '已启用但缺少 API Key（会回退话术）') : '未启用（仅用话术草稿）';
}

$('#aiSave').addEventListener('click', async () => {
  await api.aiSet({
    enabled: $('#aiEnabled').checked,
    autoSend: $('#aiAutoSend').checked,
    baseURL: $('#aiBaseURL').value.trim(),
    model: $('#aiModel').value.trim(),
    apiKey: $('#aiKey').value.trim(),
    minConfidence: Number($('#aiMinConf').value) || 0.55,
    autoSendIntents: $('#aiIntents').value.split(',').map(s => s.trim()).filter(Boolean),
    autoBargain: $('#aiAutoBargain').checked
  });
  state.ai = await api.aiGet();
  renderSettings();
  toast('已保存 AI 配置');
});

/* ---------------- 调试弹层 ---------------- */

api.onDebug((data) => {
  $('#debugJson').textContent = JSON.stringify(data, null, 2);
  $('#debugModal').classList.add('show');
});
$('#debugClose').addEventListener('click', () => $('#debugModal').classList.remove('show'));
$('#debugCopy').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('#debugJson').textContent);
  toast('已复制，粘给开发即可校准');
});

/* ---------------- 状态同步 ---------------- */

function applyState(next) {
  state = next;
  const openIds = (next.open || []).join(',');
  if (openIds !== accSig) { accSig = openIds; renderAccounts(); } else { patchAccountRows(); }

  const sig = next.inbox.map(x => `${x.key}:${x.unread}:${x.preview}:${x.sent ? 1 : 0}`).join('|');
  if (sig !== inboxSig) {
    inboxSig = sig;
    if (currentTab === 'inbox') renderInbox();
    else $('#unreadTotal').textContent = next.inbox.reduce((n, x) => n + (x.unread || 0), 0);
  } else {
    $('#unreadTotal').textContent = next.inbox.reduce((n, x) => n + (x.unread || 0), 0);
  }

  if (currentTab === 'settings') renderSettings();
  if (currentTab === 'work') renderWork();
  renderAutoToggle();
}

api.onState((data) => {
  const keep = state;
  applyState(Object.assign({}, data, {
    root: keep.root || data.root,
    codeRoot: keep.codeRoot || data.codeRoot
  }));
  if (currentTab === 'accounts') patchAccountRows();
});

api.onSent(({ result, request }) => {
  if (result && result.ok) toast('已发送');
  else toast('发送失败：' + ((result && result.reason) || '未知'), 'err');
  const key = request && request.key;
  const item = state.inbox.find(x => x.key === key);
  if (item) { item.sent = !!(result && result.ok); renderInbox(); }
});


/* ---------------- 行情 ---------------- */

let mkState = { list: [], active: null, detail: null, busy: false };

const money = (n) => (n == null ? '—' : `¥${Math.round(Number(n))}`);
const bandCls = (b) => (b === '爆' ? 'fired' : b === '热' ? 'hot' : b === '温' ? 'warm' : 'cold');

async function loadMarket(preferQ) {
  const r = await api.marketList();
  if (!r || !r.ok) { toast('行情数据读取失败', 'err'); return; }
  mkState.list = r.list || [];
  if (preferQ) mkState.active = preferQ;
  if (!mkState.active && mkState.list.length) mkState.active = mkState.list[0].q;
  renderMarket();
  if (mkState.active) await loadMarketDetail(mkState.active);
}

async function loadMarketDetail(q) {
  mkState.active = q;
  const d = await api.marketDetail(q);
  mkState.detail = d;
  renderMarket();
}

function renderMarket() {
  const list = $('#mkList');
  if (!mkState.list.length) {
    list.innerHTML = '<div class="muted">还没有监控词，输入一个演出名加进来</div>';
  } else {
    list.innerHTML = mkState.list.map(k => {
      const s = k.latest && k.latest.stats;
      const on = k.q === mkState.active ? 'on' : '';
      const tr = k.trend && k.trend.pct != null ? `${k.trend.pct > 0 ? '↑' : '↓'}${Math.abs(k.trend.pct)}%` : '';
      return `<div class="mk-chip ${on}" data-q="${esc(k.q)}">
        <b>${esc(k.q)}</b>
        ${s ? `<span class="score ${bandCls(s.band)}">${s.score}<small> ${esc(s.band)}</small></span>` : '<span class="meta">未采样</span>'}
        ${tr ? `<span class="meta">想要 ${tr}</span>` : ''}
        <span class="meta">${k.lastScanAt ? ago(k.lastScanAt) : ''}</span>
        <button class="row-x" data-del="${esc(k.q)}" title="移出监控">×</button>
      </div>`;
    }).join('');
  }
  renderMarketDetail();
}

function renderMarketDetail() {
  const box = $('#mkDetail');
  const d = mkState.detail;
  if (!mkState.active) { box.innerHTML = '<div class="muted pad">先选一个关键词</div>'; return; }
  if (!d || !d.ok || !d.latest) {
    box.innerHTML = `<div class="mk-head"><h3>${esc(mkState.active)}</h3>
      <button class="primary" data-mk="scan">立即采样</button>
      <span class="muted">还没有数据，采一次就能出热度分</span></div>`;
    return;
  }
  const s = d.latest.stats;
  const items = (d.latest.items || []).slice().sort((a, b) => (b.want || 0) - (a.want || 0)).slice(0, 15);
  const maxBand = Math.max(1, ...s.bands.map(b => b.count));
  const rep = d.report && d.report.text;

  box.innerHTML = `
    <div class="mk-head">
      <h3>${esc(mkState.active)}</h3>
      <span class="score ${bandCls(s.band)}" style="font-size:18px">${s.score}<small> ${esc(s.band)}</small></span>
      <span class="muted">采样 ${new Date(d.latest.ts).toLocaleString('zh-CN')} · 共 ${s.supply} 件在售</span>
      <div style="margin-left:auto;display:flex;gap:8px">
        <button class="ghost" data-mk="scan">重新采样</button>
        <button class="primary" data-mk="report">生成热度报告</button>
      </div>
    </div>
    <div class="mk-stats">
      <div class="mk-stat"><label>在售数量</label><b>${s.supply}</b></div>
      <div class="mk-stat"><label>想要合计</label><b>${s.sumWant}</b><div class="muted mini">平均 ${s.avgWant}/件</div></div>
      <div class="mk-stat"><label>价格中位</label><b>${money(s.median)}</b><div class="muted mini">${s.min != null ? money(s.min) + ' ~ ' + money(s.max) : ''}</div></div>
      <div class="mk-stat"><label>面值中位 / 中位比</label><b>${s.refFace ? money(s.refFace) : '—'}</b><div class="muted mini">${s.ratio ? (s.ratio * 100).toFixed(0) + '% 面值' : '无匹配票档'}</div></div>
    </div>
    <div class="mk-bars">
      ${[['需求', s.parts.D], ['价格溢价', s.parts.P], ['供给紧张', s.parts.S], ['新鲜度', s.parts.F]].map(([n, v]) => `
        <div class="mk-bar"><span>${n}</span><div class="track"><div class="fill" style="width:${Math.max(2, v)}%"></div></div><em>${v}</em></div>`).join('')}
    </div>
    <div class="mk-bars">
      ${s.bands.map(b => `<div class="mk-bar"><span>${b.label}</span><div class="track"><div class="fill" style="width:${Math.max(2, Math.round(b.count / maxBand * 100))}%"></div></div><em>${b.count}</em></div>`).join('')}
    </div>
    <table class="mk-table">
      <thead><tr><th>商品</th><th>价格</th><th>想要</th><th>地区</th><th>标签</th></tr></thead>
      <tbody>${items.map(i => `<tr>
        <td><a href="${esc(i.url)}" target="_blank">${esc(i.title || '（无标题）')}</a></td>
        <td class="num">${money(i.price)}</td>
        <td class="num">${i.want || 0}</td>
        <td>${esc(i.area || '')}</td>
        <td>${(i.tags || []).map(t => `<span class="tag">${esc(t)}</span>`).join('')}</td>
      </tr>`).join('')}</tbody>
    </table>
    <div class="mk-report">
      <b>热度报告</b>
      <pre>${rep ? esc(rep) : '还没生成，点右上角「生成热度报告」，会用 DeepSeek 结合你的底价给出挂牌建议。'}</pre>
    </div>`;
}

async function mkScan(q) {
  if (mkState.busy) return;
  mkState.busy = true;
  $('#mkStatus').textContent = `正在采样「${q}」…约 20 秒`;
  try {
    const r = await api.marketScan(q);
    if (!r.ok) { toast(r.error || '采样失败', 'err'); return; }
    toast(`采到 ${r.count} 件，热度 ${r.stats.score}（${r.stats.band}）`);
    await loadMarket(q);
  } catch (e) {
    toast('采样出错：' + e.message, 'err');
  } finally {
    mkState.busy = false;
    $('#mkStatus').textContent = '';
  }
}

$('#mkAdd').addEventListener('click', async () => {
  const q = $('#mkInput').value.trim();
  if (!q) return;
  const r = await api.marketAdd(q);
  if (!r.ok) { toast(r.error || '添加失败', 'err'); return; }
  $('#mkInput').value = '';
  await loadMarket(q);
});

$('#mkScanAll').addEventListener('click', async () => {
  for (const k of mkState.list) await mkScan(k.q);
  toast('全部扫描完成');
});

$('#mkList').addEventListener('click', async (e) => {
  const del = e.target.closest('button[data-del]');
  if (del) {
    e.stopPropagation();
    const q = del.dataset.del;
    await api.marketRemove(q);
    if (mkState.active === q) { mkState.active = null; mkState.detail = null; }
    await loadMarket();
    return;
  }
  const chip = e.target.closest('.mk-chip');
  if (!chip) return;
  await loadMarketDetail(chip.dataset.q);
});

$('#mkDetail').addEventListener('click', async (e) => {
  const act = e.target.closest('button[data-mk]');
  if (!act) return;
  if (act.dataset.mk === 'scan') await mkScan(mkState.active);
  if (act.dataset.mk === 'report') {
    act.disabled = true;
    const old = act.textContent;
    act.textContent = '生成中…';
    try {
      const r = await api.marketReport(mkState.active);
      if (!r.ok) toast(r.error || '生成失败', 'err');
      else toast('报告已生成');
      await loadMarketDetail(mkState.active);
    } catch (err) { toast(err.message, 'err'); }
    finally { act.disabled = false; act.textContent = old; }
  }
});


/* ---------------- 标签切换 ---------------- */

document.querySelectorAll('.tab').forEach(t => {
  t.addEventListener('click', async () => {
    document.querySelectorAll('.tab').forEach(x => x.classList.remove('active'));
    document.querySelectorAll('.panel').forEach(x => x.classList.remove('active'));
    t.classList.add('active');
    currentTab = t.dataset.tab;
    $('#tab-' + currentTab).classList.add('active');
    if (currentTab === 'work') {
      renderWork();
      await api.activate(lastActiveId || state.active || null);
      await loadQR();
      setTimeout(reportChatRect, 50);
    } else {
      await api.activate(null);
    }
    if (currentTab === 'inbox') renderInbox();
    if (currentTab === 'market') await loadMarket();
    if (currentTab === 'scripts') { scripts = await api.scripts(); renderScripts(); }
    if (currentTab === 'pricing') { pricing = await api.pricing(); renderPricing(); }
    if (currentTab === 'settings') renderSettings();
  });
});

/* ---------------- 启动 ---------------- */

(async function boot() {
  const data = await api.accounts();
  state = Object.assign({}, data);
  accSig = (data.open || []).join(',');
  renderAccounts();
  renderSettings();
  renderAutoToggle();
  renderWork();
  if (data.active) lastActiveId = data.active;
  setTimeout(reportChatRect, 300);
  $('#unreadTotal').textContent = data.inbox.reduce((n, x) => n + (x.unread || 0), 0);
  scripts = await api.scripts();
  pricing = await api.pricing();
  renderPricing();

  // 支持 ?tab=inbox 直接打开指定页签（调试 / 截图用）
  const wantTab = new URLSearchParams(location.search).get('tab');
  if (wantTab) {
    const btn = document.querySelector(`.tab[data-tab="${wantTab}"]`);
    if (btn) btn.click();
  }
})();

async function loadStyle() {
  const st = await api.styleGet();
  const s = st.style || {};
  $('#styleCount').textContent = `样本 ${st.samples || 0} 条${s.samples ? `（上次用 ${s.samples} 条学习）` : ''}`;
  $('#styleProfile').textContent = s.profile ? 'AI 学到的你：' + s.profile : '还没学过，先发几条回复再点学习。';
}

$('#styleLearn').addEventListener('click', async () => {
  const btn = $('#styleLearn');
  btn.disabled = true;
  $('#styleStatus').textContent = '学习中…';
  const r = await api.styleLearn(80);
  $('#styleStatus').textContent = r.ok ? '学习完成' : (r.error || '失败');
  if (r.ok) await loadStyle();
  btn.disabled = false;
});
