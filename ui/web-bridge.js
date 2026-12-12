'use strict';

/**
 * 网页版桥接层
 *
 * 只在浏览器里生效（Electron 里有 ui-preload.js，这个文件会立刻退出）。
 * 作用是把 window.desk / window.ticket 用同一套方法名补出来，
 * 底层全部走 POST /api/call → 主进程里那个已经注册好的 IPC handler。
 *
 * 约定：桌面端专有的能力（贴原生视图、开独立窗口、打开数据目录）在网页端要么
 * 变成 no-op，要么退化成浏览器能做的事，绝不假装成功。
 */
(function () {
  if (typeof window === 'undefined') return;

  const hasPreload = !!(window.desk && window.desk.layout) || !!(window.ticket && window.ticket.pulse);
  if (hasPreload) return; // Electron 里不接管

  window.__DESK_WEB__ = true;

  const desktopOnly = (name) => async () => {
    console.warn(`[web] ${name} 只能在桌面端用，网页端已忽略`);
    return { ok: false, web: true, reason: 'desktop_only' };
  };

  async function call(ch, args) {
    let res;
    try {
      res = await fetch('/api/call', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ch, args: args === undefined ? null : args }),
      });
    } catch (e) {
      throw new Error('连不上客服台（电脑关了或者网断了）');
    }
    if (res.status === 401) {
      location.href = '/api/login';
      throw new Error('unauthorized');
    }
    let data;
    try { data = await res.json(); } catch (e) { throw new Error('返回格式不对'); }
    if (!data || data.ok !== true) throw new Error((data && data.error) || 'call_failed');
    return data.result;
  }

  /* ── 事件通道 ── */
  const stateFns = [];
  const gotoFns = [];
  const aiFns = [];
  const frameFns = [];
  const blockedFns = [];
  let es = null;

  function connect() {
    if (es) return;
    es = new EventSource('/api/events');
    es.addEventListener('state', (ev) => {
      let data = null;
      try { data = JSON.parse(ev.data); } catch (e) { return; }
      stateFns.forEach((fn) => { try { fn(data); } catch (e) {} });
    });
    es.addEventListener('goto', (ev) => {
      let tab = '';
      try { tab = JSON.parse(ev.data); } catch (e) { return; }
      gotoFns.forEach((fn) => { try { fn(tab); } catch (e) {} });
    });
    es.addEventListener('ai-auto', (ev) => {
      let data = {};
      try { data = JSON.parse(ev.data); } catch (e) { return; }
      aiFns.forEach((fn) => { try { fn(data); } catch (e) {} });
    });
    // 原生窗口镜像：一帧一张 JPEG（base64），只在画面变过时才来
    es.addEventListener('frame', (ev) => {
      let data = null;
      try { data = JSON.parse(ev.data); } catch (e) { return; }
      frameFns.forEach((fn) => { try { fn(data); } catch (e) {} });
    });
    // 桌面端那个号弹了滑块/验证：停投屏，提示人工去过验证
    es.addEventListener('blocked', (ev) => {
      let data = null;
      try { data = JSON.parse(ev.data); } catch (e) { return; }
      blockedFns.forEach((fn) => { try { fn(data); } catch (e) {} });
    });
    es.onerror = () => {
      // EventSource 自己会重连；连不上就让浏览器退避，不要打爆主进程
      if (es && es.readyState === EventSource.CLOSED) es = null;
    };
  }

  /* ── desk.*：账号、聊天、话术 ── */
  const desk = {
    // 账号
    accounts: () => call('app:accounts'),
    open: (id) => call('acc:open', { id }),
    activate: (id) => call('acc:activate', { id }),
    openAll: (ids, staggerMs) => call('acc:openAll', { ids, staggerMs }),
    close: (id) => call('acc:close', { id }),
    reload: (id) => call('acc:reload', { id }),
    focus: (id) => call('acc:focus', { id }),
    detach: desktopOnly('独立窗口'),
    saveAccount: (id, patch) => call('acc:save', { id, patch }),
    addAccount: (input) => call('acc:add', input),
    deleteAccount: (id) => call('acc:delete', { id }),
    openRoot: desktopOnly('打开数据目录'),
    // 网页端没有原生标题栏要切，主题纯前端
    themeSave: async () => ({ ok: true, web: true }),

    // 聊天：网页端没有原生视图，layout 是空操作
    layout: async () => ({ ok: true, web: true }),
    // 缩放/让位都是操作原生视图的，网页端不需要（也没得操作）
    chatZoom: async () => ({ ok: true, web: true }),
    chatGhost: async () => ({ ok: true, web: true }),
    debugViews: async () => ({ web: true, activeAccId: null, chatHidden: true, chatRect: { x: 0, y: 0, width: 0, height: 0 }, views: [] }),
    scriptsForAccount: (id) => call('scripts:forAccount', { accountId: id }),
    scripts: () => call('scripts:list'),
    saveScript: (input) => call('scripts:save', input),
    deleteScript: (id) => call('scripts:delete', id),
    matchScripts: (opt) => call('scripts:match', opt),

    // 会话
    inboxRefresh: () => call('inbox:refresh'),
    markAllRead: (accId) => call('inbox:markRead', { accId }),
    readOne: (key, accId) => call('inbox:read', { key, accId }),
    clearInbox: (accId) => call('inbox:clear', { accId }),
    ensureChat: (accountId) => call('chat:ensure', { accountId }),
    thread: (accountId, nick, hint) => call('msg:thread', { accountId, nick, hint: hint || '' }),
    peek: (accountId) => call('msg:peek', { accountId }),
    // 网页端必须等服务端回执：发没发出去要说得清
    send: (accountId, nick, text, key, auto) => call('msg:send', { accountId, nick, text, key, auto, wait: true }),
    fill: (accountId, text) => call('msg:fill', { accountId, text }),

    aiSuggest: (key, text, accountId, history) => call('ai:suggest', { key, text, accountId, history }),
    styleGet: () => call('style:get'),

    // 原生窗口镜像
    mirrorStart: (accountId) => call('mirror:start', { accountId }),
    mirrorStop: (accountId) => call('mirror:stop', { accountId }),
    mirrorPing: (accountId) => call('mirror:ping', { accountId }),
    mirrorInput: (p) => call('mirror:input', p),
    onFrame: (fn) => { frameFns.push(fn); connect(); },
    onBlocked: (fn) => { blockedFns.push(fn); connect(); },

    // 事件
    onState: (fn) => { stateFns.push(fn); connect(); },
    onGoto: (fn) => { gotoFns.push(fn); connect(); },
    onAiAuto: (fn) => { aiFns.push(fn); connect(); },
  };

  /* ── ticket.*：票务中台 ── */
  const ticket = {
    pulse: () => call('ticket:pulse'),

    events: () => call('ticket:events'),
    saveEvent: (input) => call('ticket:eventSave', input),
    deleteEvent: (id) => call('ticket:eventDelete', id),

    sessions: (opt) => call('ticket:sessions', opt),
    saveSession: (input) => call('ticket:sessionSave', input),
    deleteSession: (id) => call('ticket:sessionDelete', id),

    saveTier: (input) => call('ticket:tierSave', input),
    deleteTier: (id) => call('ticket:tierDelete', id),

    listings: (opt) => call('ticket:listings', opt),
    saveListing: (input) => call('ticket:listingSave', input),
    deleteListing: (id) => call('ticket:listingDelete', id),

    todo: (opt) => call('ticket:todo', opt),
    closeTodo: (id, status) => call('ticket:todoClose', { id, status }),

    sales: (opt) => call('ticket:sales', opt),
    saveSale: (input) => call('ticket:saleSave', input),
    deleteSale: (id) => call('ticket:saleDelete', { id }),
    saleSummary: () => call('ticket:saleSummary'),

    aiAuto: (on) => call('ai:auto', on),

    marketKeywords: () => call('ticket:marketKeywords'),
    marketKeywordAdd: (keyword) => call('ticket:marketKeywordAdd', { keyword }),
    marketKeywordDelete: (keyword, purge = true) => call('ticket:marketKeywordDelete', { keyword, purge }),
    marketTrend: (keyword, days) => call('ticket:marketTrend', { keyword, days }),
    marketScan: (keyword) => call('ticket:marketScan', { keyword }),

    openExternal: (url) => call('app:openExternal', url),

    rotatorStatus: () => call('ticket:rotatorStatus'),
    rotatorToggle: (enabled) => call('ticket:rotatorToggle', { enabled }),
    rotatorRunNow: () => call('ticket:rotatorRunNow'),

    updateState: () => call('update:state'),
    updateCheck: () => call('update:check'),
    updateDownload: (url) => call('update:download', { url }),
    updateApply: () => call('update:apply'),

    relayStatus: () => call('relay:status'),
    relayStart: () => call('relay:start'),
    relayStop: () => call('relay:stop'),
    relayPush: () => call('relay:push'),
    pushTest: (key) => call('push:test', { key }),

    preview: (text, itemId) => call('ticket:preview', { text, itemId }),
    candidates: () => call('ticket:candidates'),

    settings: () => call('ticket:settings'),
    saveSettings: (patch) => call('ticket:settingsSave', patch),

    accounts: () => call('app:accounts'),

    // 网页版自己
    webStatus: () => call('web:status'),
    webApply: (patch) => call('web:apply', patch),
    webOpen: () => call('web:open'),
  };

  window.desk = desk;
  window.ticket = ticket;
  connect();
})();
