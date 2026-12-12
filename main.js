'use strict';

const { app, BrowserWindow, WebContentsView, Menu, ipcMain, session, powerSaveBlocker, shell, Notification, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const store = require('./src/store');
const zeroStreak = new Map(); // accId -> 连续 0 条会话快照次数（判断掉登录）
const ai = require('./src/ai');
const memory = require('./src/memory');
const market = require('./src/market');
const bridge = require('./bridge');
const deskdb = require('./src/db');
const catalog = require('./src/catalog');
const setting = require('./src/setting');
const marketRotatorMod = require('./src/market-rotator');
const updater = require('./src/updater');
const relay = require('./relay/client');
const push = require('./src/push');
const web = require('./src/web');
let bridgeHandle = null;
let webServer = null;

/* 所有 IPC 通道都登记一份：
   桌面端走 ipcMain，网页版（src/web.js）用 /api/call 调同一份 handler，
   这样两边的业务逻辑和 SQLite 写者永远只有一个，不用维护第二套 API。 */
const HANDLERS = new Map();
function handle(channel, fn) {
  HANDLERS.set(channel, fn);
  ipcMain.handle(channel, (event, ...args) => fn(event, ...args));
}

/* 所有数据放在 ~/XianyuDesk，便于整目录备份 / 迁移 */
const ROOT = process.env.DESK_DATA_ROOT ? path.resolve(process.env.DESK_DATA_ROOT) : path.join(os.homedir(), 'XianyuDesk');
app.setPath('userData', path.join(ROOT, 'app-data'));

app.setName('零点星辰票务台');
if (process.platform === 'win32') app.setAppUserModelId('com.xianyu.desk');

/* Windows 下没有控制台，异常写到 data/main.log 方便排查 */
process.on('uncaughtException', (err) => {
  try {
    fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });
    fs.appendFileSync(path.join(ROOT, 'data', 'main.log'),
      `[${new Date().toISOString()}] ${err && err.stack || err}\n`);
  } catch (e) {}
});
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

let panelWin = null;
let psbId = null;
const views = new Map();         // accId -> WebContentsView（同一窗口内的隔离视图）

// 兜底巡检：页面卡住 / 掉登录时 preload 的 acc:state 会停发，
// 超过 2 分钟没有快照就主动探一次 DOM，没会话就清掉该号的幽灵未读。
setInterval(async () => {
  for (const [accId, v] of views) {
    try {
      if (!v || v.webContents.isDestroyed()) continue;
      const acc = store.getAccount(accId) || {};
      if (acc.lastOnlineAt && Date.now() - acc.lastOnlineAt < 120000) continue;
      const n = await v.webContents.executeJavaScript(
        '(() => { const h = document.querySelector(".rc-virtual-list-holder-inner"); if (h && h.children.length) return h.children.length; return document.querySelectorAll(\'[class*="conversation-item"]\').length; })()',
        true
      );
      if (n === 0) {
        store.clearInbox(accId);
        store.updateAccount(accId, { loginLostAt: Date.now() });
        broadcast();
      }
    } catch (e) {}
  }
}, 120000);
let activeAccId = null;
let chatRect = { x: 280, y: 56, width: 1000, height: 780 };
let chatHidden = true; // 还没进聊天台那一页，视图一律不显示
const runtime = new Map();       // accId -> { online, unread, convCount, ts, url, lastSeenOnline }
let broadcastTimer = null;

const OK_URL = /(^|\.)goofish\.com$|(^|\.)taobao\.com$|(^|\.)alicdn\.com$|(^|\.)alibaba\.com$/;

function broadcast(force) {
  if (force) { flush(); return; }
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => { broadcastTimer = null; flush(); }, 700);
}

function statePayload() {
  return {
    accounts: store.listAccounts(),
    runtime: Object.fromEntries(runtime),
    inbox: store.listInbox().slice(0, 200),
    ai: store.getAIConfig(),
    pricing: pricingRows(),
    open: [...views.keys()],
    active: activeAccId
  };
}

/* ---------- 明亮 / 黑夜主题 ----------
   界面那一半在 ui/style.css 里（html[data-theme=dark] 换一批变量），
   这里管原生那一半：标题栏、滚动条、右键菜单这些由 Chromium 画的，
   得让 nativeTheme 跟着变，不然黑夜模式下标题栏还是白的。
   主题值存在 setting 里一份，下次启动建窗口时就能直接用对底色，不会闪白。 */
function themeName() {
  let t = '';
  try { t = setting.get('ui.theme', '') || ''; } catch (e) {}
  return t === 'dark' ? 'dark' : (t === 'light' ? 'light' : '');
}
function themeColors() {
  const dark = themeName() === 'dark';
  return { dark, bg: dark ? '#16191e' : '#f6f5f2', rail: dark ? '#0e1013' : '#14161b' };
}
function applyNativeTheme(theme) {
  const t = theme === 'dark' || theme === 'light' ? theme : themeName();
  try { nativeTheme.themeSource = t === 'dark' ? 'dark' : (t === 'light' ? 'light' : 'system'); } catch (e) {}
  try {
    if (panelWin && !panelWin.isDestroyed()) {
      panelWin.setBackgroundColor(t === 'dark' ? '#16191e' : '#f6f5f2');
    }
  } catch (e) {}
  // 闲鱼聊天页是第三方页面，不跟我们的主题走；至少把视图底色刷成同色，
  // 加载中或页面本身留白时不会突然蹦出一块纯白
  try {
    const bg = t === 'dark' ? '#16191e' : '#ffffff';
    for (const v of views.values()) { try { v.setBackgroundColor(bg); } catch (e) {} }
  } catch (e) {}
}

function flush() {
  const payload = statePayload();
  if (panelWin && !panelWin.isDestroyed()) panelWin.webContents.send('ui:state', payload);
  if (webServer) webServer.push('state', payload);
}

function createPanel() {
  panelWin = new BrowserWindow({
    // 最窄 940：再窄就会掉进 style.css 里给手机网页版准备的 ≤900 布局（侧栏变顶栏），
    // 桌面窗口用那套并不好用；聊天区窄的问题靠折叠侧栏 + 等比缩放解决
    width: 1280, height: 860, minWidth: 940, minHeight: 600,
    title: '零点星辰票务台',
    icon: path.join(__dirname, 'assets', 'app-icon.png'),
    backgroundColor: themeColors().bg,
    webPreferences: {
      preload: path.join(__dirname, 'ui-preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  // 一个窗口搞定：运营台 9 个页面 + 收件箱那一页就是聊天台
  // （账号库 + 聊天区 + 快捷话术），不再单开窗口。
  panelWin.loadFile(path.join(__dirname, 'ui', 'index.html'));

  /* 测试：验证侧栏折叠按钮真的生效，并被还原（不污染 localStorage） */
  if (process.env.DESK_SIDES_TEST) {
    panelWin.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const after = await panelWin.webContents.executeJavaScript(
            `(()=>{const L=document.querySelector('.acc-side'),R=document.querySelector('#qrPanel');` +
            `const before=L.className+' | '+R.className;` +
            `document.querySelector('#sideLeftToggle').click();document.querySelector('#sideRightToggle').click();` +
            `const imm=L.className+' | '+R.className;` +
            `const ls=localStorage.getItem('desk.sideCollapsed');` +
            `return JSON.stringify({before,imm,ls,rw:R.getBoundingClientRect().width,lw:L.getBoundingClientRect().width});})()`);
          fs.writeFileSync(path.join(ROOT, 'data', 'sides.json'), JSON.stringify({ after, chatRect }, null, 2));
          setTimeout(async () => {
            const back = await panelWin.webContents.executeJavaScript(
              `(()=>{document.querySelector('#sideLeftToggle').click();document.querySelector('#sideRightToggle').click();localStorage.removeItem('desk.sideCollapsed');` +
              `return document.querySelector('.acc-side').className+' || '+document.querySelector('#qrPanel').className;})()`);
            fs.appendFileSync(path.join(ROOT, 'data', 'sides.json'), '\n' + JSON.stringify({ back }));
          }, 2000);
        } catch (e) { console.error('[sides]', e.message); }
      }, 6000);
    });
  }

  /* 测试：只做视觉收起，用于截图 */
  if (process.env.DESK_SIDES_COLLAPSE) {
    panelWin.webContents.once('did-finish-load', () => {
      setTimeout(() => {
        panelWin.webContents.executeJavaScript(
          "document.querySelector('.acc-side').classList.add('collapsed');document.querySelector('#qrPanel').classList.add('collapsed');"
        ).catch(() => {});
      }, 9000);
    });
  }
  devShot(panelWin, 'panel');
  panelWin.on('closed', () => { panelWin = null; });
  panelWin.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

/** 开发期截图（仅当设置 DESK_SHOT 时），用于验证界面渲染 */
function devShot(win, name) {
  if (!process.env.DESK_SHOT) return;
  devShotWC(win.webContents, name);
}

function devShotWC(wc, name) {
  if (!process.env.DESK_SHOT) return;
  wc.once('did-finish-load', () => {
    setTimeout(async () => {
      try {
        const img = await wc.capturePage();
        fs.writeFileSync(path.join(process.env.DESK_SHOT, `${name}.png`), img.toPNG());
      } catch (e) { console.error('[shot]', e.message); }
      if (name !== 'panel') wc.send('ui:debug');
    }, 12000);
  });
}

function cleanUA(ua) {
  return String(ua || '')
    .replace(/\sElectron\/[\d.]+/i, '')
    .replace(/\sxianyu-desk\/[\d.]+/i, '')
    .replace(/\sapp\/[\d.]+/i, '');
}

/**
 * 账号页的归宿：**离屏挂载**，不占主窗口。
 *
 * 主窗口是管理台（票源/大盘/待办/AI），喧宾夺主的做法是把某个号的聊天页
 * 直接贴上去——新界面没有为它预留位置，它就会盖住整个菜单栏，还没有标题栏
 * 可以拖走。所以这里只把视图挂到主窗口的 -4000 坐标上保活（心跳、轮询照跑），
 * 用户要看聊天时再 `acc:open` 开一个独立窗口。
 */
function mountToPanel(view) {
  if (!panelWin || panelWin.isDestroyed()) return;
  try { panelWin.contentView.addChildView(view); } catch (e) { /* 已在别的父节点 */ }
  try { view.setVisible(true); } catch (e) { /* 老版本没有这个方法 */ }
  view.setBounds({ x: -4000, y: -4000, width: chatRect.width, height: chatRect.height });
}

const accWins = new Map(); // accId → BrowserWindow：用户主动打开的聊天窗口

/** 把某个号的聊天页摘进独立窗口（带红叉、可拖动、可 Cmd+W） */
function openAccountWindow(accId) {
  const view = views.get(accId);
  if (!view || view.webContents.isDestroyed()) return null;

  const alive = accWins.get(accId);
  if (alive && !alive.isDestroyed()) { alive.show(); alive.focus(); return alive; }

  const acc = store.getAccount(accId) || {};
  const win = new BrowserWindow({
    width: 1180,
    height: 880,
    minWidth: 720,
    minHeight: 520,
    title: `${acc.nick || acc.remark || acc.id} · 闲鱼`,
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
  });

  try { panelWin.contentView.removeChildView(view); } catch (e) { /* ignore */ }
  win.contentView.addChildView(view);

  const fit = () => {
    if (win.isDestroyed() || view.webContents.isDestroyed()) return;
    const [w, h] = win.getContentSize();
    view.setBounds({ x: 0, y: 0, width: w, height: h });
  };
  fit();
  win.on('resize', fit);
  win.on('closed', () => {
    accWins.delete(accId);
    if (!view.webContents.isDestroyed()) mountToPanel(view); // 关窗不等于关号
  });

  accWins.set(accId, win);
  win.show();
  if (typeof win.focus === 'function') win.focus();
  return win;
}

/* 离屏视图（挪到 -4000 保心跳的号）在 Chromium 里拿不到视口：innerWidth 是 0，
   闲鱼按 0 宽做响应式 → 昵称/时间整列 display:none，抓出来的会话只剩消息正文，
   网页端点会话必然开不了，商品卡也读不到。给个虚拟视口（1280x800）就正常了。
   这个 debugger 连接和投屏共用一份，别重复 attach。 */
const VVIEW = { width: 1280, height: 800 };
async function setVirtualViewport(view, on) {
  if (!view || view.webContents.isDestroyed()) return;
  const dbg = view.webContents.debugger;
  try {
    if (on) {
      if (!dbg.isAttached()) dbg.attach('1.3');
      await dbg.sendCommand('Page.enable');
      await dbg.sendCommand('Emulation.setDeviceMetricsOverride', {
        width: VVIEW.width, height: VVIEW.height, deviceScaleFactor: 1, mobile: false
      });
    } else if (dbg.isAttached()) {
      await dbg.sendCommand('Emulation.clearDeviceMetricsOverride');
    }
  } catch (e) { /* 视图刚建好还没 ready，下次 applyVisibility 再来 */ }
}

// 投屏状态表（applyVisibility 也要查，所以要在这之前声明）
const MIRROR = new Map();

function applyVisibility(accId, view) {
  if (!view || view.webContents.isDestroyed()) return;
  const win = accWins.get(accId);
  // 摘到独立窗口里的号，位置由那个窗口管，不在这里挪
  if (win && !win.isDestroyed()) return;
  const active = accId === activeAccId && !chatHidden;
  try { if (typeof view.setVisible === 'function') view.setVisible(true); } catch (e) {}
  if (active) {
    view.setBounds(chatRect);
    // 有人正在投屏这个号就别清，投屏自己管视口
    const m = MIRROR.get(accId);
    if (!(m && m.on)) setVirtualViewport(view, false);
  } else {
    // 移出可视区但保持挂载：切走的号心跳和轮询不能停，同时补一个 1280x800 虚拟视口，
    // 否则页面是 0 宽布局，读出来的会话数据是残的
    view.setBounds({
      x: -4000, y: -4000,
      width: Math.max(chatRect.width || 0, 1180),
      height: Math.max(chatRect.height || 0, 760)
    });
    const m = MIRROR.get(accId);
    if (!(m && m.on)) setVirtualViewport(view, true);
  }
}

function activateAccount(id) {
  activeAccId = id || null;
  for (const [accId, v] of views) applyVisibility(accId, v);
  const w = accWins.get(id);
  if (w && !w.isDestroyed()) { w.show(); w.focus(); }
  if (panelWin && !panelWin.isDestroyed()) {
    panelWin.webContents.send('ui:active', activeAccId);
  }
}

function attachContextMenu(wc) {
  wc.on('context-menu', (_e, params) => {
    const tpl = [];
    if (params.isEditable) {
      tpl.push({ label: '剪切', click: () => wc.cut() });
      tpl.push({ label: '复制', click: () => wc.copy() });
      tpl.push({ label: '粘贴', click: () => wc.paste() });
      tpl.push({ type: 'separator' });
      tpl.push({ label: '全选', click: () => wc.selectAll() });
    } else if (params.selectionText && params.selectionText.trim()) {
      tpl.push({ label: `复制（${params.selectionText.trim().slice(0, 12)}…）`, click: () => wc.copy() });
      tpl.push({ label: '全选', click: () => wc.selectAll() });
    } else {
      tpl.push({ label: '刷新页面', click: () => wc.reload() });
    }
    if (!tpl.length) return;
    Menu.buildFromTemplate(tpl).popup({ window: panelWin });
  });
}

function openAccount(acc, opts = {}) {
  const existing = views.get(acc.id);
  if (existing) {
    if (!existing.webContents.isDestroyed()) {
      if (opts.activate !== false) activateAccount(acc.id);
      return existing;
    }
    views.delete(acc.id);
  }

  const partition = `persist:${acc.id}`;
  const ses = session.fromPartition(partition);
  ses.setUserAgent(cleanUA(ses.getUserAgent()));
  ses.setDownloadPath(path.join(ROOT, 'downloads', acc.id));
  // 复制/粘贴等剪贴板权限必须放行，否则网页里「复制」会报失败；其余一律拒绝
  ses.setPermissionRequestHandler((_wc, perm, cb) => {
    cb(['clipboard-read', 'clipboard-sanitized-write', 'clipboard-write'].includes(perm));
  });
  if (acc.proxy) {
    try { ses.setProxy({ proxyRules: acc.proxy }); } catch (e) { console.error('[proxy]', acc.id, e.message); }
  }

  const view = new WebContentsView({
    webPreferences: {
      partition,
      preload: path.join(__dirname, 'account-preload.js'),
      additionalArguments: [`--acc-id=${acc.id}`],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,        // 关键：非前台账号也保持心跳
      spellcheck: false
    }
  });
  view.setBackgroundColor(themeName() === 'dark' ? '#16191e' : '#ffffff');

  // 离屏挂载保活，绝不上主窗口（见 mountToPanel 注释）
  mountToPanel(view);

  view.webContents.loadURL(acc.msgUrl || 'https://www.goofish.com/im');
  attachContextMenu(view.webContents);
  devShotWC(view.webContents, acc.id);

  view.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const u = new URL(url);
      if (OK_URL.test(u.hostname)) { view.webContents.loadURL(url); return { action: 'deny' }; }
    } catch (_) { /* ignore */ }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  // 主文档加载失败（SSL 抽风、断网、代理挂了）：页面上连 preload 都没跑起来，
  // 这时候再发 ui:thread 只会白等 20 秒超时，记下来让 readThread 快速失败重试
  view.webContents.on('did-finish-load', () => { LOADFAIL.delete(acc.id); });
  view.webContents.on('did-fail-load', (_e, code, desc, _url, isMain) => {
    if (!isMain || code === -3) return; // -3 = 导航被打断（正常现象）
    console.error('[load-fail]', acc.id, code, desc);
    LOADFAIL.set(acc.id, Date.now());
  });

  // 单个视图崩溃只重载它自己，不影响其他号
  view.webContents.on('render-process-gone', (_e, details) => {
    console.error('[crash]', acc.id, details.reason);
    setTimeout(() => {
      try { if (!view.webContents.isDestroyed()) view.webContents.reload(); } catch (e) {}
    }, 5000);
  });

  views.set(acc.id, view);
  if (opts.activate !== false) activateAccount(acc.id);
  else applyVisibility(acc.id, view);
  broadcast(true);
  return view;
}

/* ---------------- IPC：账号 ---------------- */

/* 诊断：看看每个号的视图现在被摆在哪儿（排查"聊天区空白/被盖住"用） */
handle('debug:views', () => ({
  activeAccId, chatHidden, chatRect,
  views: [...views.entries()].map(([id, v]) => ({
    id,
    bounds: v.getBounds ? v.getBounds() : null,
    dead: v.webContents.isDestroyed(),
    attached: panelWin && !panelWin.isDestroyed() ? panelWin.contentView.children.includes(v) : false,
    win: accWins.has(id),
  })),
}));

handle('app:accounts', () => ({
  accounts: store.listAccounts(),
  runtime: Object.fromEntries(runtime),
  inbox: store.listInbox().slice(0, 200),
  ai: store.getAIConfig(),
  pricing: pricingRows(),
  open: [...views.keys()],
  active: activeAccId,
  root: ROOT,
  codeRoot: __dirname
}));

handle('acc:open', (_e, { id }) => {
  const acc = store.getAccount(id);
  if (!acc) return { ok: false, reason: 'not_found' };
  openAccount(acc, { activate: true });
  // 默认回到主窗口的聊天区（老习惯：一个号一个位置，随时切换）
  if (panelWin && !panelWin.isDestroyed()) { panelWin.show(); panelWin.focus(); }
  return { ok: true };
});

/** 需要并排比对两个号时，把某个号摘成独立窗口 */
handle('acc:detach', (_e, { id }) => {
  const acc = store.getAccount(id);
  if (!acc) return { ok: false, reason: 'not_found' };
  openAccount(acc, { activate: true });
  const win = openAccountWindow(id);
  return { ok: !!win };
});

handle('acc:activate', (_e, { id }) => { activateAccount(id); return { ok: true }; });

if (process.env.DESK_LAYOUT_LOG) {
  setTimeout(() => {
    try {
      const v = activeAccId ? views.get(activeAccId) : null;
      fs.writeFileSync(path.join(ROOT, 'data', 'layout.json'), JSON.stringify({
        window: panelWin && panelWin.getContentBounds(),
        chatRect,
        activeAccId,
        viewBounds: v ? v.getBounds() : null
      }, null, 2));
    } catch (e) { console.error('[layout]', e.message); }
  }, 14000);
}

handle('layout:chat', (_e, rect) => {
  // width=0 表示当前不在聊天台那一页（比如切到票源了），把视图挪走别盖住页面
  if (!rect || !rect.width || !rect.height) {
    chatHidden = true;
    const v = activeAccId && views.get(activeAccId);
    if (v && !v.webContents.isDestroyed()) {
      v.setBounds({ x: -4000, y: -4000, width: chatRect.width, height: chatRect.height });
    }
    return { ok: true, hidden: true };
  }
  chatHidden = false;
  chatRect = {
    x: Math.round(rect.x), y: Math.round(rect.y),
    width: Math.round(rect.width), height: Math.round(rect.height)
  };
  // 只用来定聊天区，并把当前号的视图挪到新位置
  if (activeAccId) {
    // 有人正在网页端看这个号的镜像：桌面端把视图dock走了就把镜像停掉，
    // 否则 device metrics 还停在旧尺寸，桌面这里会变形
    try { const mm = MIRROR.get(activeAccId); if (mm && mm.on) mirrorStop(activeAccId, '桌面端把聊天区接走了'); } catch (e) {}
    const v = views.get(activeAccId);
    // 正在拖分栏：视图要留在屏幕外，不然它压在分隔条上，鼠标事件全被它吃掉了
    if (v && !chatGhosted) applyVisibility(activeAccId, v);
  }
  return { ok: true, chatRect };
});

/* 聊天页缩放：闲鱼聊天页低于 1040px 宽就开始溢出（发送按钮跑到屏幕外），
   所以窄了就整体缩小，等比缩，行为跟浏览器 Ctrl +/- 一样 */
let chatGhosted = false;
let ghostTimer = 0;

handle('chat:zoom', (_e, opt) => {
  const { accountId, factor } = opt || {};
  const id = accountId || activeAccId;
  const v = id ? views.get(id) : null;
  if (!v || v.webContents.isDestroyed()) return { ok: false, reason: 'no_view' };
  const f = Math.max(0.4, Math.min(2, Number(factor) || 1));
  try { v.webContents.setZoomFactor(f); } catch (e) { return { ok: false, reason: e.message }; }
  return { ok: true, factor: f };
});

function unghostChat() {
  chatGhosted = false;
  clearTimeout(ghostTimer);
  ghostTimer = 0;
  const v = activeAccId ? views.get(activeAccId) : null;
  if (v && !v.webContents.isDestroyed()) applyVisibility(activeAccId, v);
}

handle('chat:ghost', (_e, opt) => {
  chatGhosted = !!(opt && opt.on);
  const v = activeAccId ? views.get(activeAccId) : null;
  if (!v || v.webContents.isDestroyed()) return { ok: true, ghost: chatGhosted };
  clearTimeout(ghostTimer);
  ghostTimer = 0;
  if (chatGhosted) {
    // 挪到屏幕外，但保持尺寸不变：不动 setDeviceMetricsOverride，页面状态不会重排
    v.setBounds({ x: -4000, y: -4000, width: Math.max(chatRect.width, 1180), height: Math.max(chatRect.height, 760) });
    // 兜底：前端要是没发回 ghost(false)（比如拖到一半窗口被切走），10 秒后自己放回来，
    // 免得上边那个 setBounds 让聊天区一直是空的
    ghostTimer = setTimeout(unghostChat, 10000);
  } else {
    applyVisibility(activeAccId, v);
  }
  return { ok: true, ghost: chatGhosted };
});


/* ---------------- 行情采样 / 热度报告 ---------------- */

const MARKET = { chain: Promise.resolve(), lastAt: new Map() };

/** 用某个已登录号的 session 打开搜索页，采一页搜索结果（只读，不发消息） */
async function collectSearch(q) {
  const cfg = market.getConfig();
  const accId = cfg.accountId || 'acc_001';
  // 直接复用该号的登录态（userData 已指向真实数据根）；另建分区会因为登录 cookie 域不完整变游客
  const ses = session.fromPartition('persist:' + accId);
  try { ses.setUserAgent(cleanUA(ses.getUserAgent())); } catch (e) {}

  const win = new BrowserWindow({
    show: false, width: 1280, height: 900,
    webPreferences: { session: ses, backgroundThrottling: false, images: true }
  });
  const ck = await ses.cookies.get({ name: 'unb' }).catch(() => []);
  let loadErr = '';
  try {
    await win.loadURL('https://www.goofish.com/search?q=' + encodeURIComponent(q)).catch((e) => { loadErr = String((e && e.message) || e); });
    // 页面会先出一个骨架再异步填结果，最多等 30 秒
    let cards = 0;
    for (let i = 0; i < 12; i++) {
      await sleep(2500);
      const st = await win.webContents.executeJavaScript(`({ c: document.querySelectorAll('a[href*="/item?id="]').length, empty: /没有找到你想要的宝贝/.test(document.body.innerText) })`).catch(() => ({ c: 0, empty: false }));
      if (st.c > 0 || st.empty) { cards = st.c; break; }
    }
    for (let i = 0; i < 3; i++) {
      await win.webContents.executeJavaScript('window.scrollBy(0, 900); true').catch(() => {});
      await sleep(1200);
    }
    const out = await win.webContents.executeJavaScript(`(() => {
      const items = []; const seen = new Set();
      const bodyText = document.body.innerText || '';
      const noResult = /没有找到你想要的宝贝/.test(bodyText);
      if (noResult) return { url: location.href, needLogin: false, empty: true, bodyLen: bodyText.length, items: [] };
      const cards = Array.from(document.querySelectorAll('a[href*="/item?id="]'));
      for (const a of cards) {
        const href = a.getAttribute('href') || '';
        const m = href.match(/id=(\\d+)/); if (!m) continue;
        const id = m[1]; if (seen.has(id)) continue; seen.add(id);
        // 商品卡本身就是这个 a.feeds-item-wrap，再往上爬会拿到整个列表容器的文本（所有商品变成同一条）
        const card = a.closest('[class*="feeds-item-wrap"]') || a;
        const text = (card.innerText || a.innerText || '').replace(/\\s+/g, ' ').trim();
        const priceM = text.match(/¥\\s*([\\d.,]+)/);
        const wantM = text.match(/([\\d,]+)\\s*人想要/);
        const titleAttr = card.querySelector('[title]') && card.querySelector('[title]').getAttribute('title');
        const title = (titleAttr || text.split('¥')[0] || '').replace(/^【[^】]*】/, '').trim().slice(0, 90);
        const areaM = text.match(/(江苏|浙江|上海|北京|广东|福建|山东|安徽|河南|河北|湖北|湖南|四川|重庆|江西|陕西|辽宁|天津|广西|云南|贵州|山西|黑龙江|吉林|甘肃|海南|新疆|西藏|宁夏|青海|内蒙古|香港|澳门|台湾)/);
        const tags = ['新发布','降价','包邮','验货宝','严选','转卖','超赞鱼小铺','全新','个人闲置'].filter(t => text.includes(t));
        items.push({
          id, title,
          price: priceM ? Number(priceM[1].replace(/,/g, '')) : null,
          want: wantM ? Number(wantM[1].replace(/,/g, '')) : 0,
          area: areaM ? areaM[1] : '', tags,
          url: 'https://www.goofish.com/item?id=' + id
        });
      }
      return {
        url: location.href,
        needLogin: items.length === 0 && /登录后可以更懂你|立即登录/.test(bodyText),
        empty: false,
        bodyLen: bodyText.length,
        head: bodyText.slice(0, 120),
        items
      };
    })()`);
    out.loadErr = loadErr;
    out.loggedIn = ck.length > 0;
    if ((out.items || []).length) {
      out.items = out.items.filter(i => i.price != null && i.price > 0);
    }
    if (!(out.items || []).length) {
      try {
        fs.writeFileSync(path.join(ROOT, 'data', 'market-debug.json'), JSON.stringify({ q, ...out }, null, 2));
      } catch (e) {}
    }
    return out;
  } finally {
    try { win.destroy(); } catch (e) {}
  }
}

function pricingForEvent(q) {
  const all = store.listPricing().filter(r => r.enabled !== false);
  const hit = all.filter(r => r.event && (q.includes(r.event) || r.event.includes(q) || (r.note || '').includes(q)));
  return hit.length ? hit : [];
}

async function scanMarket(q) {
  const cfg = market.getConfig();
  const last = MARKET.lastAt.get(q) || 0;
  if (Date.now() - last < 45e3) {
    return { ok: false, error: `刚刚采过，${Math.ceil((45e3 - (Date.now() - last)) / 1000)} 秒后再试` };
  }
  MARKET.lastAt.set(q, Date.now());

  const raw = await collectSearch(q);
  if (!raw.items.length) {
    if (raw.empty) return { ok: false, empty: true, error: `闲鱼上暂时搜不到「${q}」的在售商品（可能售罄/下架/词太长），换个更短的词试试` };
    const why = raw.needLogin || (!raw.loggedIn)
      ? `采集号 ${cfg.accountId} 没有登录态，先去账号页扫码登录再采`
      : (raw.loadErr ? '搜索页没加载出来：' + raw.loadErr : `没采到商品（页面 ${raw.bodyLen} 字）`);
    return { ok: false, error: why };
  }
  const stats = market.computeStats(raw.items, pricingForEvent(q));
  const sample = market.appendSample(q, raw.items, stats);
  return { ok: true, sample, count: raw.items.length, stats };
}

async function marketReport(q) {
  const cfg = store.getAIConfig();
  if (!cfg || !cfg.apiKey) return { ok: false, error: '先在设置里填 DeepSeek 的 API Key' };
  const latest = market.loadLatest(q);
  if (!latest) return { ok: false, error: '先采一次数据，再生成报告' };
  const prompt = market.reportPrompt(q, latest, pricingForEvent(q));
  const res = await fetch(cfg.baseURL.replace(/\/$/, '') + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
    body: JSON.stringify({
      model: cfg.model, temperature: 0.4, max_tokens: 700,
      messages: [
        { role: 'system', content: [
          '你是演唱会票务行情分析师，服务对象是闲鱼上的票务卖家。',
          '只依据给定数据说话，不要编造数据里没有的数字。',
          '用中文输出五段，每段以【】小标题开头：',
          '【竞争格局】在售数量与想要热度的关系，谁在抢占；',
          '【价格带】最低/中位/最高价说明，和面值比的溢价或折价；',
          '【建议挂牌】结合他的底价与目标区间，给一个具体挂牌价和一个可让到的下限；',
          '【补票优先级】哪一档更值得补货/加推；',
          '【风险提示】一句话，提醒假票、验货宝、面交或价格战风险。',
          '总字数 300~500 字，不要 markdown 表格。'
        ].join('\n') },
        { role: 'user', content: prompt }
      ]
    })
  });
  if (!res.ok) throw new Error('DeepSeek ' + res.status);
  const data = await res.json();
  const text = String(data.choices?.[0]?.message?.content || '').trim();
  if (!text) throw new Error('模型没返回内容');
  market.saveReport(q, text, cfg.model);
  return { ok: true, text, ts: Date.now() };
}

handle('market:list', () => ({ ok: true, list: market.listKeywords(), config: { accountId: market.getConfig().accountId } }));
handle('market:add', (_e, { q }) => {
  try { return { ok: true, list: market.addKeyword(q) }; } catch (e) { return { ok: false, error: e.message }; }
});
handle('market:remove', (_e, { q }) => ({ ok: true, list: market.removeKeyword(q) }));
handle('market:detail', (_e, { q }) => {
  const latest = market.loadLatest(q);
  const history = market.loadHistory(q).slice(-12).map(s => ({ ts: s.ts, stats: s.stats }));
  const report = market.listKeywords().find(k => k.q === q)?.report || null;
  return { ok: true, latest, history, report };
});
handle('market:scan', async (_e, { q }) => {
  const run = MARKET.chain.then(() => scanMarket(q)).catch(e => ({ ok: false, error: e.message }));
  MARKET.chain = run.then(() => {});
  return run;
});
handle('market:report', async (_e, { q }) => {
  try { return await marketReport(q); } catch (e) { return { ok: false, error: e.message }; }
});

handle('acc:openAll', (_e, { ids, staggerMs = 3500 }) => {
  const list = (ids && ids.length ? ids.map(id => store.getAccount(id)) : store.listAccounts())
    .filter(a => a && a.enabled);
  list.forEach((acc, i) => setTimeout(() => openAccount(acc, { activate: false }), i * staggerMs));
  return { ok: true, count: list.length, staggerMs };
});

handle('acc:close', (_e, { id }) => closeAccountView(id));

/** 关掉一个号的内存视图（登录态保留在分区里，下次打开直接回来） */
function closeAccountView(id) {
  const v = views.get(id);
  const win = accWins.get(id);
  if (win && !win.isDestroyed()) win.destroy();
  if (v) {
    try { mirrorStop(id, '窗口被关掉'); } catch (e) {}
    try { if (panelWin && !panelWin.isDestroyed()) panelWin.contentView.removeChildView(v); } catch (e) {}
    try { v.webContents.close(); } catch (e) {}
    views.delete(id);
    runtime.delete(id);
    if (activeAccId === id) {
      const next = [...views.keys()].find(x => x !== id) || null;
      activateAccount(next);
    }
    broadcast(true);
  }
  return { ok: true };
}

handle('acc:add', (_e, input = {}) => {
  const acc = store.addAccount(input);
  broadcast(true);
  return acc;
});

handle('acc:delete', (_e, { id }) => {
  closeAccountView(id);
  const ok = store.deleteAccount(id);
  broadcast(true);
  return { ok };
});

handle('acc:reload', (_e, { id }) => {
  const v = views.get(id);
  if (v && !v.webContents.isDestroyed()) v.webContents.reload();
  return { ok: true };
});

handle('acc:focus', (_e, { id }) => {
  const w = accWins.get(id);
  if (w && !w.isDestroyed()) { w.show(); w.focus(); }
  else if (panelWin && !panelWin.isDestroyed()) { panelWin.show(); panelWin.focus(); }
  activateAccount(id);
  return { ok: true };
});

handle('acc:save', (_e, { id, patch }) => store.updateAccount(id, patch));

handle('acc:debug', (_e, { id }) => {
  const v = views.get(id);
  if (!v || v.webContents.isDestroyed()) return { ok: false, reason: 'not_open' };
  v.webContents.send('ui:debug');
  return { ok: true };
});

const fillWaiters = new Map();

handle('msg:fill', async (_e, { accountId, text }) => {
  const id = accountId || activeAccId;
  const v = id ? views.get(id) : null;
  if (!v || v.webContents.isDestroyed()) return { ok: false, reason: 'view_not_open' };
  const reqId = `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const ack = new Promise(resolve => {
    const timer = setTimeout(() => {
      fillWaiters.delete(reqId);
      resolve({ ok: true, reason: 'no_ack', kept: true });
    }, 2000);
    fillWaiters.set(reqId, res => {
      clearTimeout(timer);
      fillWaiters.delete(reqId);
      resolve(res);
    });
  });
  v.webContents.send('ui:fill', { text, reqId });
  return ack;
});

ipcMain.on('acc:filled', (_e, data) => {
  const d = data || {};
  if (d.reqId && fillWaiters.has(d.reqId)) fillWaiters.get(d.reqId)(d);
  if (panelWin && !panelWin.isDestroyed()) panelWin.webContents.send('ui:filled', d);
});

handle('scripts:forAccount', (_e, { accountId }) => {
  const acc = store.getAccount(accountId) || {};
  return store.listScripts()
    .filter(s => s.scope === 'shared' || (s.scope === 'group' && s.group && s.group === acc.group)
      || (s.scope === 'account' && s.accountId === accountId))
    .sort((a, b) => (b.priority || 0) - (a.priority || 0));
});

handle('app:openRoot', () => { shell.openPath(ROOT); return true; });

/**
 * 用系统浏览器打开外部链接（大盘里的同行宝贝链接走这里）。
 * 只放行闲鱼/淘宝的域名，避免渲染进程被塞一个 file:// 或命令行式的地址。
 */
const OPEN_HOSTS = new Set(['www.goofish.com', 'goofish.com', 'h5.m.goofish.com', '2.taobao.com']);
handle('app:openExternal', (_e, raw) => {
  let u;
  try { u = new URL(String(raw || '')); } catch (_) { return { ok: false, reason: '链接不对' }; }
  if (u.protocol !== 'https:') return { ok: false, reason: '只允许 https 链接' };
  if (!OPEN_HOSTS.has(u.hostname)) return { ok: false, reason: `不认识的站点：${u.hostname}` };
  shell.openExternal(u.toString());
  return { ok: true };
});

/* 主题：界面切换时顺手把原生那半也切了；存一份给下次启动用 */
handle('ui:themeGet', () => ({ theme: themeName() }));
handle('ui:themeSave', (_e, opt) => {
  const t = (opt && opt.theme) === 'dark' ? 'dark' : 'light';
  try { setting.set('ui.theme', t); } catch (e) {}
  applyNativeTheme(t);
  return { ok: true, theme: t, native: nativeTheme.themeSource };
});

/* 读取某个会话的最近对话（用于 AI 上下文） */
const pendingThreads = new Map();

const BOOTING = new Map(); // accId -> 开始拉起的时刻（网页端点到没开过的号时用）
const LOADFAIL = new Map(); // accId -> 主文档加载失败的时刻

async function readThread(accountId, nick, opt = {}) {
  let v = views.get(accountId);
  if (!v || v.webContents.isDestroyed() || v.webContents.isLoading()) {
    if (opt.peek) return { ok: false, reason: 'window_not_open', thread: [] };
    // 网页端点开会话时，这个号在桌面端可能还没开过：后台把它拉起来（不抢桌面焦点），
    // 但别让调用方干等——页面冷启动 + 列表加载要十几秒，先回一句"正在打开"，
    // 前端隔几秒自己再来问一次（不然就是 20 秒超时 + 一句看不懂的报错）。
    const t0 = BOOTING.get(accountId) || 0;
    if (!t0) { BOOTING.set(accountId, Date.now()); ensureView(accountId).catch(() => {}); }
    if (Date.now() - (t0 || Date.now()) < 12000) return { ok: false, reason: 'booting', booted: true };
    BOOTING.delete(accountId);
    return { ok: false, reason: 'window_not_open', thread: [] };
  }
  // 主文档没加载出来（SSL 断网之类）：给它一次重载的机会，先回"正在打开"，别干等 20 秒
  const failedAt = LOADFAIL.get(accountId) || 0;
  if (failedAt && Date.now() - failedAt < 60000) {
    const t0 = BOOTING.get(accountId) || 0;
    if (!t0 || Date.now() - t0 > 12000) {
      BOOTING.set(accountId, Date.now());
      try { v.webContents.reload(); } catch (e) {}
    }
    return { ok: false, reason: 'booting', booted: true };
  }
  BOOTING.delete(accountId);
  const reqId = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const peek = !!opt.peek; // peek：只读当前屏上的会话，不切换窗口（网页端轮询用）
  const r = await new Promise((resolve) => {
    pendingThreads.set(reqId, resolve);
    v.webContents.send('ui:thread', { reqId, nick, peek, hint: opt.hint || '' });
    // 目标会话可能排在很后面：虚拟列表要一屏一屏翻过去才挂载，
    // 大号上千条历史时翻一遍要好几秒，别用 6 秒卡死它
    setTimeout(() => {
      if (pendingThreads.has(reqId)) {
        pendingThreads.delete(reqId);
        resolve({ ok: false, reason: 'timeout', thread: [] });
      }
    }, peek ? 3000 : 20000);
  });
  return r || { ok: false, reason: 'no_reply', thread: [] };
}

handle('msg:thread', async (_e, { accountId, nick, hint }) => {
  const r = await readThread(accountId, nick, { hint });
  // 清单里点开的会话，桌面端列表翻不到（列表只先加载最近的几十条，老会话要往下滚才懒加载）。
  // 连续两次打不开就打个失效标，网页端列表不再显示这条死链；等它真的重新出现在扫描里会自动复原。
  try {
    const key = `${accountId}|${nick}`;
    const row = store.listInbox().find(x => x.key === key);
    if (row && r && r.ok && r.opened === false && !r.booted && r.why === 'not_found') {
      const fail = (row.openFail || 0) + 1;
      store.patchInbox(key, fail >= 2 ? { openFail: fail, missingAt: Date.now() } : { openFail: fail });
    } else if (row && r && r.ok && (row.openFail || row.missingAt)) {
      store.patchInbox(key, { openFail: 0, missingAt: 0 });
    }
  } catch (e) {}
  return r;
});
// 网页端静默轮询：不切换桌面端会话，只拿到"当前打开的是谁 + 那几条消息"
handle('msg:peek', (_e, { accountId }) => readThread(accountId, null, { peek: true }));

/* 网页端要读写某个号，前提是这个号的窗口在桌面端活着；不在就把它拉起来 */
handle('chat:ensure', async (_e, { accountId }) => {
  const acc = store.getAccount(accountId);
  if (!acc) return { ok: false, reason: 'no_account' };
  const had = views.get(accountId);
  if (had && !had.webContents.isDestroyed()) {
    const rt = runtime.get(accountId);
    return { ok: true, existed: true, ready: !!(rt && rt.online), conversations: rt ? (rt.conversations || []).length : 0 };
  }
  openAccount(acc, { activate: false });
  const t0 = Date.now();
  while (Date.now() - t0 < 15000) {
    const rt = runtime.get(accountId);
    if (rt && rt.ts >= t0 && rt.online) {
      return { ok: true, existed: false, ready: true, conversations: (rt.conversations || []).length };
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return { ok: true, existed: false, ready: false, reason: 'not_ready' };
});

/* ══════════════ 原生窗口镜像 ══════════════
   浏览器里贴不了 WebContentsView，但可以把它"投屏"过来：
   主进程给这个账号的视图塞一个模拟视口（Emulation.setDeviceMetricsOverride），
   再开 Chromium 的 screencast 拿 JPEG 帧，通过 SSE 推给网页；
   鼠标点击/滚轮再用 sendInputEvent 送回去，网页端就能像桌面端一样看原生界面。

   两个坑，都踩过：
   1) 视图停在 -4000 的离屏位置，合成器认为它 visible=false，screencast 一帧都不出，
      capturePage 也返回 0x0 空图 —— 必须先 setDeviceMetricsOverride 强行给它一个视口。
   2) 每个 webContents 只有一个 debugger，重复 attach 会失败；同一时间只允许一个客户端镜像个号。

   中文输入没法走按键（按键只有 ASCII），回复还是走上面的输入框，
   msg:send 会替你把中文填进原生输入框。 */

function mirrorOf(accountId) {
  let m = MIRROR.get(accountId);
  if (!m) {
    m = { on: false, dbg: null, listenFor: null, latest: null, sent: null, sentAt: 0, lastUsed: 0, dims: null, restore: null, timer: null, frames: 0 };
    MIRROR.set(accountId, m);
  }
  return m;
}

function mirrorStop(accountId, why) {
  const m = MIRROR.get(accountId);
  if (!m) return { ok: true, stopped: true };
  m.on = false;
  if (m.timer) { clearInterval(m.timer); m.timer = null; }
  const dbg = m.dbg;
  if (dbg) {
    try { if (dbg.isAttached()) dbg.sendCommand('Page.stopScreencast').catch(() => {}); } catch (e) {}
    try { if (dbg.isAttached()) dbg.sendCommand('Emulation.clearDeviceMetricsOverride').catch(() => {}); } catch (e) {}
    try { if (dbg.isAttached()) dbg.detach(); } catch (e) {}
  }
  m.dbg = null;
  m.latest = null;
  m.sent = null;
  const v = views.get(accountId);
  if (m.restore && v && !v.webContents.isDestroyed()) {
    try { v.setBounds(m.restore); } catch (e) {}
  }
  m.restore = null;
  if (why) console.log(`[mirror] ${accountId} 停止：${why}`);
  return { ok: true, stopped: true };
}

/* 镜像也可能落在一个还没开过的账号上（网页端能直接点开任意账号的会话），
   那就跟 chat:ensure 一样把它在后端起起来，不用人回桌面点一遍。 */
async function ensureView(accountId) {
  let v = views.get(accountId);
  if (v && !v.webContents.isDestroyed()) return v;
  const acc = store.getAccount(accountId);
  if (!acc) return null;
  try { openAccount(acc, { activate: false }); } catch (e) {}
  const t0 = Date.now();
  while (Date.now() - t0 < 12000) {
    v = views.get(accountId);
    if (v && !v.webContents.isDestroyed() && !v.webContents.isLoading()) return v;
    await new Promise((r) => setTimeout(r, 300));
  }
  v = views.get(accountId);
  return v && !v.webContents.isDestroyed() ? v : null;
}

async function mirrorView(accountId) {
  return ensureView(accountId);
}

async function mirrorStart(accountId) {
  const m = mirrorOf(accountId);
  m.lastUsed = Date.now();
  if (m.on) return { ok: true, on: true };
  const v = await mirrorView(accountId);
  if (!v) return { ok: false, reason: 'window_not_open' };

  // 视图要是从没被摆过（宽高很小），先给它一个正常尺寸，否则页面根本没排版
  const b = v.getBounds();
  if (b.width < 320 || b.height < 240) {
    m.restore = { ...b };
    try { v.setBounds({ x: b.x || -4000, y: b.y || 0, width: 1000, height: 780 }); } catch (e) {}
  }
  const box = v.getBounds();
  const w = Math.max(320, Math.min(box.width, 1000));
  const h = Math.max(240, Math.min(box.height, 900));

  const dbg = v.webContents.debugger;
  try {
    if (!dbg.isAttached()) dbg.attach('1.3');
  } catch (e) {
    return { ok: false, reason: 'debugger_busy', detail: String((e && e.message) || e) };
  }
  m.dbg = dbg;

  if (m.listenFor !== dbg) {
    m.listenFor = dbg;
    dbg.on('message', (_ev, method, params) => {
      if (method === 'Page.screencastFrame') {
        try { dbg.sendCommand('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {}); } catch (e) {}
        m.latest = params.data;
        m.dims = { w: params.metadata.deviceWidth || w, h: params.metadata.deviceHeight || h };
      }
    });
  }

  try {
    await dbg.sendCommand('Page.enable');
    // 关键一步：给离屏视图一个视口，合成器才会真的出帧
    await dbg.sendCommand('Emulation.setDeviceMetricsOverride', {
      width: w, height: h, deviceScaleFactor: 1, mobile: false,
    });
    await dbg.sendCommand('Page.startScreencast', {
      format: 'jpeg', quality: 55, maxWidth: w, maxHeight: h, everyNthFrame: 2,
    });
  } catch (e) {
    try { if (dbg.isAttached()) dbg.detach(); } catch (e2) {}
    m.dbg = null;
    return { ok: false, reason: 'attach_failed', detail: String((e && e.message) || e) };
  }
  m.on = true;

  // 最多 4 帧/秒，而且内容没变就不推 —— 没人说话的时候零流量
  m.timer = setInterval(() => {
    if (!m.on) return;
    if (m.lastUsed && Date.now() - m.lastUsed > 90000) { mirrorStop(accountId, '网页端 90 秒没动静'); return; }
    if (!m.latest || m.latest === m.sent) return;
    if (Date.now() - m.sentAt < 250) return;
    m.sent = m.latest;
    m.sentAt = Date.now();
    m.frames++;
    if (webServer) webServer.push('frame', {
      acc: accountId, w: m.dims.w, h: m.dims.h, img: m.latest,
    });
  }, 120);

  console.log(`[mirror] ${accountId} 开始镜像 ${w}x${h}`);
  return { ok: true, on: true, w, h };
}

handle('mirror:start', (_e, { accountId }) => mirrorStart(accountId));

handle('mirror:stop', (_e, { accountId }) => mirrorStop(accountId));

/* 网页端每隔一会儿打个招呼，90 秒没动静就自动停掉，免得没人看还在截 */
handle('mirror:ping', (_e, { accountId }) => {
  const m = MIRROR.get(accountId);
  if (m) m.lastUsed = Date.now();
  return { ok: true, on: !!(m && m.on) };
});

handle('mirror:input', (_e, p) => {
  const { accountId, kind } = p || {};
  const v = views.get(accountId);
  const m = mirrorOf(accountId);
  if (!m.on) return { ok: false, reason: 'mirror_off' };
  if (!v || v.webContents.isDestroyed()) return { ok: false, reason: 'window_not_open' };
  m.lastUsed = Date.now();
  const wc = v.webContents;
  const b = v.getBounds();
  const dw = Number(p.dw) || b.width || 1;
  const dh = Number(p.dh) || b.height || 1;
  const px = Math.round((Number(p.x) || 0) * (b.width / dw));
  const py = Math.round((Number(p.y) || 0) * (b.height / dh));
  const mods = [];
  if (p.shift) mods.push('shift');
  if (p.ctrl) mods.push('control');
  if (p.alt) mods.push('alt');
  if (p.meta) mods.push('meta');

  if (kind === 'click') {
    wc.focus();
    wc.sendInputEvent({ type: 'mouseDown', x: px, y: py, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: px, y: py, button: 'left', clickCount: 1 });
  } else if (kind === 'wheel') {
    // Electron 这边的 deltaX/deltaY 和 DOM wheel 的方向是反的（实测：+120 会往上滚），
    // 所以镜像过来的滚动量要取反，不然鼠标往下滚页面往上跑。
    wc.sendInputEvent({
      type: 'mouseWheel', x: px, y: py,
      deltaX: -Math.round(Number(p.dx) || 0), deltaY: -Math.round(Number(p.dy) || 0),
      canScroll: true,
    });
  } else if (kind === 'move') {
    wc.sendInputEvent({ type: 'mouseMove', x: px, y: py });
  } else if (kind === 'key') {
    wc.focus();
    const base = { keyCode: String(p.key || ''), modifiers: mods };
    wc.sendInputEvent({ type: 'keyDown', ...base });
    if (p.key === 'Enter' || p.key === 'Backspace' || p.key === 'Tab' || p.key === 'Escape') {
      wc.sendInputEvent({ type: 'char', keyCode: p.key === 'Enter' ? '\r' : p.key === 'Backspace' ? '\b' : p.key });
    }
    wc.sendInputEvent({ type: 'keyUp', ...base });
  } else if (kind === 'text') {
    wc.focus();
    for (const ch of String(p.text || '')) wc.sendInputEvent({ type: 'char', keyCode: ch });
  }
  return { ok: true };
});

/* 账号页面出现滑块/验证：立刻停投屏、记一笔、两边都提示人工处理。
   脚本继续操作只会让风控更重，所以这里宁可停手。 */
const BLOCKED = new Map();
ipcMain.on('acc:blocked', (_e, data) => {
  const accId = (data && data.accId) || '';
  if (!accId) return;
  if (BLOCKED.get(accId) && Date.now() - BLOCKED.get(accId).ts < 60000) return;
  const info = { accId, text: (data && data.text) || '页面出现验证', ts: Date.now() };
  BLOCKED.set(accId, info);
  console.log('[blocked]', accId, info.text);
  try { mirrorStop(accId, '需要人工过验证'); } catch (e) {}
  try { webServer.push('blocked', info); } catch (e) {}
});

/* 把「这个会话问的是哪个链接」拼成一张能直接给人看的商品卡。
   原生页面只给 itemId / 商品图 / 售价 / 发货地，演出名、场次、票档从本地票源库按 itemId 补 —— 
   客服不用点开闲鱼就知道客人问的是哪场票。 */
function itemCard(item, accountId) {
  if (!item || !item.itemId) return null;
  const id = String(item.itemId);
  const card = {
    itemId: id,
    href: item.href || `https://www.goofish.com/item?id=${id}`,
    img: item.img || '',
    price: item.price || '',
    city: item.city || '',
    title: '', event: '', venue: '', session: '',
    // 链接标题没在票源库里对上时，前台至少能看到闲鱼商品卡上抓下来的那行文案
    text: (item.text || '').slice(0, 60),
    tiers: [], matched: false,
  };
  try {
    const ls = catalog.listListings({}).find((l) => String(l.item_id) === id);
    if (ls) {
      card.title = ls.title || '';
      card.event = ls.event_name || '';
      card.venue = ls.venue || '';
      card.session = [ls.date, ls.time].filter(Boolean).join(' ');
      if (!card.city && ls.city) card.city = ls.city;
      card.matched = true;
    }
  } catch (e) {}
  try {
    const ps = store.listPricingByItem(id);
    card.tiers = ps.slice(0, 8).map((p) => ({
      zone: p.zone || '', face: p.face || 0, floor: p.floor || 0,
      stock: p.stock || 0, note: p.note || '',
    }));
    if (ps.length) {
      card.matched = true;
      if (!card.event) card.event = ps[0].event || '';
      if (!card.venue) card.venue = ps[0].venue || '';
      if (!card.city) card.city = ps[0].city || '';
      if (!card.session) card.session = ps[0].session || '';
    }
  } catch (e) {}
  return card;
}

ipcMain.on('acc:thread', (_e, data) => {
  const resolve = pendingThreads.get(data && data.reqId);
  if (!resolve) return;
  pendingThreads.delete(data.reqId);
  const item = data.item ? itemCard(data.item, data.accId) : null;
  // 把“这个会话属于哪个商品链接”记到收件箱，后面报价直接按链接取资料，
  // 网页端会话列表也能直接显示商品图 + 演出名
  try {
    if (item && item.itemId && data.nick) {
      const key = `${data.accId}|${data.nick}`;
      if (store.listInbox().some((x) => x.key === key)) {
        // 只补不覆盖：抓不到图/价的那次不要把手里的好数据冲掉
        const patch = { itemId: item.itemId };
        const put = (k, v) => { if (v) patch[k] = v; };
        put('itemText', item.title || item.event
          || [item.price ? `¥${item.price}` : '', item.city].filter(Boolean).join(' · ')
          || (data.item && data.item.text) || '');
        put('itemImg', item.img);
        put('itemPrice', item.price);
        put('itemCity', item.city);
        put('itemEvent', item.event);
        put('itemSession', item.session);
        store.patchInbox(key, patch);
      }
    }
  } catch (e) {}
  resolve({ ok: true, opened: data.opened !== false, peek: !!data.peek, nick: data.nick || '', thread: data.thread || [], item });
});

/* ---------------- IPC：收件箱管理 ---------------- */

function tellViews(cmd) {
  for (const v of views.values()) {
    try { if (!v.webContents.isDestroyed()) v.webContents.send('ui:command', cmd); } catch (e) {}
  }
}

handle('inbox:markRead', (_e, { accId }) => {
  store.markAllRead(accId || null);
  tellViews({ type: 'markRead' });
  broadcast(true);
  return { ok: true };
});

/* 只清一个会话的未读（网页端点开哪条清哪条，不要把整个号都标已读） */
handle('inbox:read', (_e, { key, accId }) => {
  if (key) store.patchInbox(key, { unread: 0 });
  else store.markAllRead(accId || null);
  const it = key ? store.listInbox().find((x) => x.key === key) : null;
  tellViews({ type: 'markRead', accId: accId || (it && it.accId) });
  broadcast(true);
  return { ok: true };
});

handle('inbox:clear', (_e, { accId }) => {
  store.clearInbox(accId || null);
  tellViews({ type: 'markRead' });
  broadcast(true);
  return { ok: true };
});

handle('inbox:refresh', () => {
  tellViews({ type: 'refresh' });
  broadcast(true);
  return { ok: true };
});

/* ---------------- IPC：话术 ---------------- */

handle('scripts:list', () => store.listScripts());
handle('scripts:match', (_e, opt = {}) => store.matchScripts({
  accountId: opt.accountId || '',
  group: opt.group || '',
  text: opt.text || '',
  limit: Number(opt.limit) || 8,
}));
/* 价目表 = 运营台票源的投影：两处显示的必须是同一份底价，否则 AI 报的价
   会和客服眼睛看到的对不上。新增/删除在运营台做，这里只快速改底价。 */
function pricingRows() {
  return catalog.listSessions({ withTiers: true }).flatMap(s =>
    (s.tiers || []).map(t => ({
      id: t.id,
      date: s.date || '',
      event: s.event_name || '',
      city: s.city || '',
      name: t.name || '',
      face: t.face,
      price_low: t.price_low,
      stock: Math.max((t.stock_total || 0) - (t.stock_sold || 0), 0),
    }))
  ).sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

handle('pricing:list', () => pricingRows());
handle('pricing:save', (_e, input = {}) => {
  const t = catalog.getTier(input.id);
  if (!t) throw new Error('票档不存在，可能刚被删了');
  return catalog.saveTier({
    id: t.id,
    session_id: t.session_id,
    name: t.name,
    face: t.face,
    price_low: Number(input.price_low) > 0 ? Number(input.price_low) : t.price_low,
    price_note: t.price_note,
    area: t.area,
    seat_type: t.seat_type,
    aliases: t.aliases,
    stock_total: t.stock_total,
    stock_sold: t.stock_sold,
    quote_gate: t.quote_gate,
    enabled: t.enabled,
  });
});
handle('pricing:delete', (_e, id) => { catalog.deleteTier(id); return true; });
handle('pricing:match', (_e, text) => store.matchPricing(text));
handle('scripts:save', (_e, input) => store.saveScript(input));
handle('scripts:delete', (_e, id) => store.deleteScript(id));
/* ---------------- IPC：AI ---------------- */

handle('ai:get', () => store.getAIConfig());
handle('ai:set', (_e, patch) => store.setAIConfig(patch));

handle('style:get', () => ({
  style: memory.getStyle(),
  samples: memory.styleSamplesCount()
}));

handle('style:learn', async (_e, { recent } = {}) => {
  const cfg = store.getAIConfig();
  if (!cfg || !cfg.apiKey) return { ok: false, error: '先在设置里填 DeepSeek 的 API Key' };
  const list = memory.listSamples(Number(recent) || 80);
  if (list.length < 5) return { ok: false, error: `样本太少（现在 ${list.length} 条），让 AI 多回几轮或手动发几条再来` };
  const prompt = '下面是我（闲鱼票务卖家）真实发出去的客服回复，每条一行。请总结我的说话风格：'
    + '称呼习惯、句子长短、常用语气词、报价口径、催单方式、标点表情习惯。'
    + '输出一段 200 字以内的第三人称描述，直接给结论，不要评价好坏，不要分点。\n\n'
    + list.map(x => '- ' + x.text).join('\n');
  try {
    const res = await fetch(cfg.baseURL.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.apiKey },
      body: JSON.stringify({
        model: cfg.model, temperature: 0.3, max_tokens: 300,
        messages: [{ role: 'user', content: prompt }]
      })
    });
    if (!res.ok) return { ok: false, error: 'LLM ' + res.status };
    const data = await res.json();
    const text = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content || '').trim();
    if (!text) return { ok: false, error: '模型没返回内容' };
    memory.saveStyle({ profile: text, samples: list.length });
    return { ok: true, profile: text, samples: list.length };
  } catch (e) { return { ok: false, error: e.message }; }
});

handle('ai:suggest', async (_e, { key, text, accountId, history }) => {
  const acc = store.getAccount(accountId) || {};
  const item = store.listInbox().find(x => x.key === key) || {};
  const msg = String(text || item.preview || '');
  const r = await ai.suggest({
    text: msg,
    itemId: item.itemId || '',
    buyerId: item.nick || '',
    history: Array.isArray(history) ? history : [],
    ctx: { account: acc.name, owner: acc.owner, key, sessionId: item.sessionId || '' }
  });
  // 新返回结构自带 decision，直接透传给界面
  if (key) store.patchInbox(key, { suggestion: r, decision: r.decision });
  broadcast(true);
  return r;
});

/* ---------------- IPC：发送 ---------------- */

/* 网页端要的是"点了发送，到底发出去没有"，所以支持 wait:true 等 acc:sent 回来 */
const sendWaiters = new Map();

handle('msg:send', async (_e, { accountId, nick, text, key, auto, wait }) => {
  const v = views.get(accountId);
  if (!v || v.webContents.isDestroyed()) return { ok: false, reason: 'window_not_open' };
  try { memory.addSample(text, { acc: accountId, nick, auto: !!auto }); } catch (e) {}
  if (!wait) {
    v.webContents.send('ui:send', { nick, message: text, key });
    return { ok: true, queued: true, auto: !!auto };
  }
  const reqId = `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const ack = new Promise((resolve) => {
    const timer = setTimeout(() => {
      sendWaiters.delete(reqId);
      resolve({ ok: false, reason: 'timeout' });
    }, 15000);
    sendWaiters.set(reqId, (r) => {
      clearTimeout(timer);
      sendWaiters.delete(reqId);
      resolve(r);
    });
  });
  v.webContents.send('ui:send', { nick, message: text, key, reqId });
  return ack;
});

/* ---------------- 中继：手机端 ---------------- */

/**
 * 快照：手机端只认这一份，字段刻意压到最小。
 * 消息正文不进快照（只放预览），避免敏感信息在公网缓存里堆着。
 */
function buildRelaySnapshot() {
  const inbox = store.listInbox() || [];
  const todo = catalog.listTodo({ status: 'pending', limit: 50 }) || [];
  const st = deskdb.stats();
  return {
    version: app.getVersion(),
    ts: Date.now(),
    accounts: store.listAccounts().filter(a => a.enabled !== false).map(a => ({
      id: a.id, nick: a.nick || a.name || a.id,
    })),
    inbox: inbox.slice(0, 40).map(x => ({
      key: x.key,
      accId: x.accId,
      nick: x.nick,
      preview: String(x.preview || '').slice(0, 80),
      unread: x.unread || 0,
      ts: x.ts || 0,
      timeLabel: x.timeLabel || '',
    })),
    todo: todo.map(t => ({
      id: t.id, kind: t.kind, title: t.title,
      body: String(t.body || '').slice(0, 200),
      priority: t.priority, createdAt: t.created_at,
    })),
    stats: {
      sessions: st.sessions, listings: st.listings, tiers: st.tiers,
      stock: st.stock, todoPending: st.todoPending,
    },
  };
}

const relayClient = relay.create({
  getUrl: () => setting.get('relay.url', ''),
  getToken: () => setting.get('relay.token', ''),
  getSnapshot: () => buildRelaySnapshot(),
  handlers: {
    async send({ accountId, nick, text, key }) {
      const v = views.get(accountId);
      if (!v || v.webContents.isDestroyed()) return { ok: false, reason: '电脑上该账号窗口没开' };
      v.webContents.send('ui:send', { nick, message: String(text || ''), key });
      try { memory.addSample(text, { acc: accountId, nick, auto: false }); } catch (_) {}
      return { ok: true };
    },
    async ai({ key, accountId, text }) {
      if (!setting.get('ai.auto')) return { ok: false, reason: 'AI 客服开关没打开', decision: 'skip' };
      if (!setting.get('ai.enabled')) return { ok: false, reason: 'AI 已停用', decision: 'skip' };
      const r = await ai.suggest({
        text: String(text || ''),
        buyerId: String(text || '').slice(0, 0) || '',
        history: [],
        ctx: { account: accountId, key },
      });
      return { ok: !!r.reply, reply: r.reply, decision: r.decision, note: r.note, reason: r.note };
    },
    async thread({ accountId, nick }) {
      const v = views.get(accountId);
      if (!v || v.webContents.isDestroyed()) return { ok: false, reason: '电脑上该账号窗口没开', messages: [] };
      const list = await readThreadFromView(accountId, nick);
      return { ok: true, messages: list };
    },
    async todoClose({ id, status }) {
      catalog.closeTodo(id, status === 'dismissed' ? 'dismissed' : 'done');
      return { ok: true };
    },
    async refresh() {
      store.listAccounts().forEach(a => {
        const v = views.get(a.id);
        if (v && !v.webContents.isDestroyed()) v.webContents.send('ui:refresh');
      });
      return { ok: true };
    },
  },
  log: m => console.log(m),
});

/**
 * 从中继请求读会话历史（复用主界面同一套抓取逻辑）
 * 以前这里是 executeJavaScript 调 window.__deskReadThread —— 那个函数从来没被注入过，
 * 所以网页端永远只能拿到 inbox 里那条过期预览，看着就像"读不到最新消息"。
 */
async function readThreadFromView(accountId, nick) {
  const v = views.get(accountId);
  if (!v || v.webContents.isDestroyed()) return [];
  try {
    const r = await readThread(accountId, nick, { hint: nick });
    if (r && r.ok && Array.isArray(r.thread) && r.thread.length) {
      // thread 里是 { dir: 'buyer'|'seller', text }，中继/网页端两套字段都认（from 和 dir）
      return r.thread
        .filter(m => m && m.text)
        .map(m => ({ from: m.dir === 'seller' ? 'me' : 'buyer', dir: m.dir === 'seller' ? 'seller' : 'buyer', text: m.text, ts: m.ts || 0 }));
    }
  } catch (_) {}
  // 真读不到再退回 inbox 里存着的最后一条预览
  const it = (store.listInbox() || []).find(x => x.nick === nick && x.accId === accountId);
  return it ? [{ from: 'buyer', text: it.preview || '' }] : [];
}

/**
 * 需要人动手时统一走这里：落一条待办 → 推中继 → 推企微。
 * 同一会话同一类型 10 分钟内只提醒一次，避免刷屏。
 */
async function notifyHuman({ kind = 'confirm', title, body = '', fields = [], convKey = '', dedupeMin = 10 }) {
  const dupKey = `${kind}|${convKey}`;
  const lastAt = NOTIFY_SEEN.get(dupKey) || 0;
  if (Date.now() - lastAt < dedupeMin * 60000) return { skipped: true };
  NOTIFY_SEEN.set(dupKey, Date.now());

  let todoId = '';
  try {
    todoId = catalog.addTodo({
      kind,
      title,
      body,
      convKey,
      payload: { fields },
      priority: kind === 'relogin' ? 90 : kind === 'reprice' ? 80 : 60,
    });
  } catch (e) {
    console.error('[notify] 待办写入失败', e.message);
  }

  relayClient.pushAlert({ kind, title, body, todoId, convKey });
  relayClient.pushState();

  const on = setting.get('relay.pushOn', {}) || {};
  const shouldPush = on[kind] !== false && (on[kind] === true || kind !== 'market');
  if (shouldPush) {
    const r = await push.push({
      webhookKey: setting.get('relay.pushWecom', ''),
      kind,
      title,
      body,
      fields,
    }).catch(e => ({ ok: false, reason: e.message }));
    if (!r.ok && r.reason && r.reason !== '未配置企微机器人 key') {
      console.log('[notify] 企微推送失败：', r.reason);
    }
  }
  return { ok: true, todoId };
}
const NOTIFY_SEEN = new Map();

handle('relay:status', () => ({ ...relayClient.status(), snapshot: buildRelaySnapshot() }));
handle('relay:start', () => { const s = relayClient.start(); return s; });
handle('relay:stop', () => relayClient.stop());
handle('relay:push', () => { relayClient.pushState(); return { ok: true }; });
handle('push:test', async (_e, a) => {
  const key = (a && a.key) || setting.get('relay.pushWecom', '');
  const r = await push.push({
    webhookKey: key,
    kind: 'info',
    title: '零点星辰票务台 · 测试消息',
    body: '看到这条说明企微机器人通了，待办会推到群里。',
    fields: [{ k: '时间', v: new Date().toLocaleString() }],
  });
  return r;
});

/* ---------------- 自动回复引擎 ---------------- */

const AUTO = {
  seen: new Map(),      // key -> { preview } 上次看到的最后一条
  lastSent: new Map(),  // key -> 我们自己刚发的内容（防止把自己消息当买家消息）
  lastAt: new Map(),    // key -> 上次自动回复时间（同会话冷却）
  count: new Map(),     // key -> 近 10 分钟自动条数
  accRate: new Map(),   // accId -> 近 1 小时自动条数时间戳
  queue: [],
  busy: false
};
const AUTO_LOG = path.join(ROOT, 'data', 'auto.log');
/** 启动后 90 秒内不自动回，留人工看一眼，也避免重启后把离线期间的消息一次性轰炸 */
const AUTO_ENABLE_AT = Date.now() + 90000;

function autoLog(obj) {
  try { fs.appendFileSync(AUTO_LOG, JSON.stringify(Object.assign({ t: new Date().toISOString() }, obj)) + '\n'); } catch (e) {}
}

function normText(s) { return String(s || '').replace(/\s+/g, ''); }
function within(arr, ms) { const now = Date.now(); return (arr || []).filter(t => now - t < ms); }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/** 启动时把已有会话全部登记，避免把重启前的旧消息一次性自动回掉 */
function primeAuto() {
  for (const it of store.listInbox()) AUTO.seen.set(it.key, { preview: it.preview });
}

/** 每次账号回报会话列表时调用：只处理"预览变了且未读"的会话 */
function feedAuto(accId, convs) {
  if (process.env.DESK_NO_AUTO) return;
  /* 单写者锁：owner=ai8 时客服台自己的自动回复让位，避免双发 */
  if (bridgeHandle && bridgeHandle.suppressAuto()) return;
  const cfg = store.getAIConfig();
  if (!cfg.enabled || !cfg.autoSend || !cfg.apiKey) return;
  const acc = store.getAccount(accId) || {};
  if (!acc || acc.enabled === false) return;

  for (const c of convs || []) {
    if (!c || !c.nick || !c.preview) continue;
    const key = `${accId}|${c.key || c.nick}`;
    const prev = AUTO.seen.get(key);
    AUTO.seen.set(key, { preview: c.preview });

    if (prev && !c.unread) continue;                      // 有记录且没未读 → 不动
    if (prev && prev.preview === c.preview) continue;     // 内容没变 → 不动
    if (AUTO.queue.some(q => q.key === key)) continue;

    if (prev) {
      const sent = normText(AUTO.lastSent.get(key));
      // 预览开头就是我们刚发的话 → 是自己消息回显，不回
      if (sent && normText(c.preview).startsWith(sent.slice(0, 12))) continue;
      // 同会话 45 秒冷却
      if (Date.now() - (AUTO.lastAt.get(key) || 0) < 45000) continue;
    }

    AUTO.queue.push({ accId, nick: c.nick, preview: c.preview, key, at: Date.now() });
    pumpAuto();
  }
}

async function pumpAuto() {
  if (AUTO.busy) return;
  AUTO.busy = true;
  try {
    while (AUTO.queue.length) {
      const job = AUTO.queue.shift();
      try { await runAuto(job); } catch (e) { autoLog({ key: job.key, error: e.message }); }
    }
  } finally {
    AUTO.busy = false;
  }
}

async function runAuto(job) {
  if (Date.now() < AUTO_ENABLE_AT) return;
  const cfg = store.getAIConfig();
  const { accId, nick, preview, key } = job;
  const view = views.get(accId);
  const rt = runtime.get(accId) || {};
  if (!view || view.webContents.isDestroyed()) return autoLog({ key, skip: 'window_closed' });
  if (!rt.online) return autoLog({ key, skip: 'offline' });

  const acc = store.getAccount(accId) || {};
  const recentAcc = within(AUTO.accRate.get(accId), 3600e3);
  if (recentAcc.length >= 30) return autoLog({ key, skip: 'acc_hourly_cap' });
  if (recentAcc.length && Date.now() - recentAcc[recentAcc.length - 1] < 8000) return autoLog({ key, skip: 'acc_rate' });

  // 模拟人手动打字，别秒回
  await sleep(2500 + Math.random() * 4500);
  const cur = views.get(accId);
  if (!cur || cur.webContents.isDestroyed() || Date.now() - (AUTO.lastAt.get(key) || 0) < 45000) return;

  const th = await readThread(accId, nick);
  const rows = (th.thread || []).filter(t => t.text);
  const last = rows[rows.length - 1] || null;
  const history = rows.slice(-6).map(t => ({ role: t.dir === 'buyer' ? 'buyer' : 'seller', text: t.text }));

  // 最新那条确定是自己说的 → 客户这边没有新消息，别接话。
  // 以前这里用 hasBuyer 兜底，把过期预览当成买家说的话去回，于是就出现"永远在回旧消息"。
  if (!th.ok || !last) return autoLog({ key, acc: accId, nick, skip: th.ok ? 'thread_empty' : 'thread_unavailable' });
  if (last.dir === 'seller') return autoLog({ key, acc: accId, nick, skip: 'last_is_mine' });

  // 方向判断不出来的（页面改版之类）就退回旧逻辑用预览，别让机器人干脆不说话
  const buyerText = last.dir === 'buyer' ? last.text : preview;

  const result = await ai.suggest({
    text: buyerText,
    buyerId: nick,
    history,
    ctx: {
      account: acc.name,
      owner: acc.owner,
      key,
      nick,
      // 会话头部商品卡 → 这张单对应的链接，报价只认这个链接的资料
      itemId: (th && th.item && th.item.itemId) || (store.listInbox().find(x => x.key === key) || {}).itemId || ''
    }
  });

  // 新结构：decision 是 'auto' | 'draft' | 'handoff'，同时兼容旧的 decision.action
  const decision = { action: result.decision === 'handoff' ? 'human' : result.decision === 'auto' ? 'auto' : 'draft', reason: result.note || '' };
  store.patchInbox(key, { suggestion: result, decision });
  broadcast(true);

  if (decision.action !== 'auto') {
    // 需要人接手：落待办 + 推手机 + 推企微（同一会话 10 分钟内只提醒一次）
    try {
      const isHuman = decision.action === 'human';
      await notifyHuman({
        kind: isHuman ? 'confirm' : 'confirm',
        title: isHuman ? `转人工：${nick}` : `待确认草稿：${nick}`,
        body: `${buyerText}\n草稿：${result.reply || '—'}`,
        fields: [
          { k: '账号', v: acc.name || accId },
          { k: '场次', v: result.session ? result.session.label : '' },
        ],
        convKey: key,
      });
    } catch (e) {}
    return autoLog({ key, acc: accId, nick, buyer: buyerText, draft: result.reply, action: decision.action, reason: decision.reason });
  }

  const text = String(result.reply || '').trim();
  if (!text) return;

  AUTO.lastAt.set(key, Date.now());
  AUTO.lastSent.set(key, text);
  AUTO.count.set(key, within(AUTO.count.get(key), 600e3).concat(Date.now()));
  AUTO.accRate.set(accId, recentAcc.concat(Date.now()));
  cur.webContents.send('ui:send', { nick, message: text, key, auto: true });
  if (result.quote && result.quote.face != null && result.quote.price != null) {
    try { memory.recordQuote(key, result.quote); } catch (e) {}
  }
  try { memory.addSample(text, { acc: accId, nick, auto: true }); } catch (e) {}

  autoLog({
    key, acc: accId, nick, buyer: buyerText, reply: text,
    intent: result.intent, conf: result.confidence, action: 'auto'
  });
}

/* ---------------- 账号窗口回报 ---------------- */

ipcMain.on('acc:state', (_e, st) => {
  if (!st || !st.accId) return;
  const acc = store.getAccount(st.accId);
  if (!acc) return;
  const prev = runtime.get(st.accId) || {};
  const wasOnline = prev.online;
  runtime.set(st.accId, {
    online: st.online,
    unread: st.unread || 0,
    convCount: (st.conversations || []).length,
    ts: st.ts || Date.now(),
    url: st.url,
    conversations: (st.conversations || []).slice(0, 20)
  });

  if (st.online) {
    store.updateAccount(st.accId, { lastOnlineAt: Date.now() });
    if (!acc.cookieSince || wasOnline === false) store.updateAccount(st.accId, { cookieSince: Date.now() });
    const convCount = (st.conversations || []).length;
    if (convCount) {
      zeroStreak.set(st.accId, 0);
      if (acc.loginLostAt) store.updateAccount(st.accId, { loginLostAt: null });
      store.addInbox(st.conversations.map(c => Object.assign({}, c, { accId: st.accId })));
      // 收件箱跟这次扫描对齐：这次没扫到、也没有未读的旧行清掉。
      // 不清的话，历史上 0 宽视口那些畸形解析（昵称被响应式隐藏，整行只剩消息正文）
      // 会永远赖在列表里，点进去必然"找不到会话"。
      if (convCount >= 8) {
        store.reconcileInbox(st.accId, st.conversations.map(c => c.nick));
      }
      feedAuto(st.accId, st.conversations);
    } else {
      // 连续两次快照都是 0 条会话 → 这个号多半掉登录了，清掉它的幽灵未读
      const streak = (zeroStreak.get(st.accId) || 0) + 1;
      zeroStreak.set(st.accId, streak);
      if (streak >= 2) {
        store.clearInbox(st.accId);
        store.updateAccount(st.accId, { loginLostAt: Date.now() });
      }
    }
  } else {
    // 离线快照（登录墙 / 页面没加载出来）：连续两次就认定掉登录，清掉幽灵未读
    const streak = (zeroStreak.get(st.accId) || 0) + 1;
    zeroStreak.set(st.accId, streak);
    if (streak >= 2) {
      store.clearInbox(st.accId);
      store.updateAccount(st.accId, { loginLostAt: Date.now() });
    }
  }
  broadcast();
});

ipcMain.on('acc:sent', (_e, payload) => {
  const { request, result, accId } = payload || {};
  if (request && request.reqId && sendWaiters.has(request.reqId)) {
    const fn = sendWaiters.get(request.reqId);
    sendWaiters.delete(request.reqId);
    fn({ ...(result || { ok: false, reason: 'unknown' }), waited: true });
  }
  if (request && request.key) {
    const patch = { sent: !!result.ok, sentAt: Date.now(), sendResult: result, auto: !!request.auto };
    if (result && result.ok) patch.unread = 0;
    store.patchInbox(request.key, patch);
    if (request.auto) autoLog({ key: request.key, acc: accId, action: 'sent', ok: !!result.ok, reason: result && result.reason });
  }
  if (panelWin && !panelWin.isDestroyed()) {
    panelWin.webContents.send('ui:sent', { accId, request, result });
  }
  try { if (bridgeHandle && bridgeHandle.onSent) bridgeHandle.onSent(accId, request, result); } catch (e) { console.error('[bridge] onSent', e.message); }
  broadcast(true);
});

ipcMain.on('acc:debug', (_e, data) => {
  if (process.env.DESK_SHOT) {
    try { fs.writeFileSync(path.join(process.env.DESK_SHOT, (data.accId || 'acc') + '.json'), JSON.stringify(data, null, 2)); } catch (e) { console.error('[dump]', e.message); }
  }
  if (panelWin && !panelWin.isDestroyed()) panelWin.webContents.send('ui:debug', data);
});

ipcMain.on('acc:log', (_e, data) => {
  console.log('[account]', JSON.stringify(data));
});

/* ---------------- 生命周期 ---------------- */

/* ---------------- IPC：票务中台 ---------------- */

// 渲染进程里有时候直接传 id 字符串，有时候传 { id }，统一成 id
const idOf = (a) => (typeof a === 'string' ? a : (a && a.id) || '');

const tcat = (fn) => async (_e, arg) => {
  try {
    return await fn(arg || {});
  } catch (err) {
    console.error('[ticket]', err);
    return { ok: false, error: err.message };
  }
};

handle('ticket:pulse', tcat(async () => catalog.pulse()));

handle('ticket:events', tcat(async () => catalog.listEvents({ withStats: true })));
handle('ticket:eventSave', tcat(async (a) => { const r = catalog.saveEvent(a); catalog.invalidate(); return r; }));
handle('ticket:eventDelete', tcat(async (a) => { const r = catalog.deleteEvent(idOf(a)); catalog.invalidate(); return r; }));

handle('ticket:sessions', tcat(async (a) => catalog.listSessions(a)));
handle('ticket:sessionSave', tcat(async (a) => { const r = catalog.saveSession(a); catalog.invalidate(); return r; }));
handle('ticket:sessionDelete', tcat(async (a) => { const r = catalog.deleteSession(idOf(a)); catalog.invalidate(); return r; }));

handle('ticket:tierSave', tcat(async (a) => { const r = catalog.saveTier(a); catalog.invalidate(); return r; }));
handle('ticket:tierDelete', tcat(async (a) => { const r = catalog.deleteTier(idOf(a)); catalog.invalidate(); return r; }));

handle('ticket:listings', tcat(async (a) => catalog.listListings(a)));
handle('ticket:listingSave', tcat(async (a) => catalog.saveListing(a)));
handle('ticket:listingDelete', tcat(async (a) => catalog.deleteListing(idOf(a))));

handle('ticket:todo', tcat(async (a) => catalog.listTodo(a)));
handle('ticket:todoClose', tcat(async (a) => catalog.closeTodo(a.id, a.status)));

handle('ticket:sales', tcat(async (a) => catalog.listSales(a || {})));
handle('ticket:saleSave', tcat(async (a) => catalog.saveSale(a || {})));
handle('ticket:saleDelete', tcat(async (a) => catalog.deleteSale(a.id)));
handle('ticket:saleSummary', tcat(async () => catalog.saleSummary()));

handle('ticket:marketKeywords', tcat(async () => catalog.marketKeywords()));
handle('ticket:marketKeywordAdd', tcat(async (a) => catalog.addMarketKeyword(a.keyword || a, { sessionId: a.sessionId || '' })));
handle('ticket:marketKeywordDelete', tcat(async (a) => catalog.removeMarketKeyword(a.keyword || a, { purge: a.purge !== false })));
handle('ticket:marketTrend', tcat(async (a) => catalog.marketTrend(a.keyword, { days: Number(a.days) || 14 })));

handle('ticket:marketScan', tcat(async (a) => {
  const keyword = String(a.keyword || '').trim();
  if (!keyword) return { ok: false, reason: '关键词为空' };
  const r = await marketRotator.runOnce({
    keyword,
    slice: { key: 'manual', label: '手动', opts: {} },
    sliceIndex: 0,
    total: 1,
  });
  return r;
}));

/* 大盘调度 */
handle('ticket:rotatorStatus', tcat(async () => marketRotator.status()));
handle('ticket:rotatorToggle', tcat(async (a) => (a.enabled ? marketRotator.start() : marketRotator.stop())));
handle('ticket:rotatorRunNow', tcat(async () => marketRotator.runOnce()));

handle('ticket:preview', tcat(async (a) => ai.suggest({ text: a.text, itemId: a.itemId || '', buyerId: 'preview' })));
handle('ticket:candidates', tcat(async () => catalog.candidateBlock()));

handle('ticket:settings', tcat(async () => setting.all()));
handle('ticket:settingsSave', tcat(async (a) => {
  for (const [k, v] of Object.entries(a || {})) setting.set(k, v);
  return { ok: true };
}));

// AI 客服总闸：聚合聊天页顶栏的开关，改完立刻通知所有号
handle('ai:auto', async (_e, val) => {
  if (typeof val === 'boolean') setting.set('ai.auto', val);
  const on = !!setting.get('ai.auto');
  for (const v of views.values()) {
    if (!v.webContents.isDestroyed()) v.webContents.send('ui:ai-auto', { on });
  }
  if (panelWin && !panelWin.isDestroyed()) panelWin.webContents.send('ui:ai-auto', { on });
  return { ok: true, on, aiEnabled: !!setting.get('ai.enabled') };
});

/**
 * 大盘采集：用「同一 partition 的隐藏窗口」搜一次，抓首屏
 *
 * 为什么不复用已有窗口：会打断客服正在进行的会话。
 * 为什么用同一 partition：登录态共享，不需要重新扫码。
 * 为什么只抓首屏：翻页是最容易被风控盯的动作，多关键词切片比翻页安全。
 */
const MARKET_SCRAPE_JS = `(() => {
  try {
    const out = [];
    const seen = new Set();
    const all = [...document.querySelectorAll('a[href*="item"], a[href*="/item"]')];
    for (const a of all) {
      const href = a.getAttribute('href') || '';
      const idm = href.match(/id=(\\d+)/) || href.match(/item\\/(\\d+)/);
      const id = idm ? idm[1] : '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      let box = a;
      for (let i = 0; i < 6 && box; i++) {
        if (box.innerText && /[¥￥]/.test(box.innerText)) break;
        box = box.parentElement;
      }
      const txt = (box && box.innerText) || a.innerText || '';
      const pm = txt.match(/[¥￥]\\s*(\\d+(?:\\.\\d+)?)/);
      const wm = txt.match(/(\\d+)\\s*人想要/);
      const title = ((a.innerText || '').split('\\n')[0] || '').trim();
      if (!pm) continue;
      out.push({ id, title: title.slice(0, 80), price: Number(pm[1]), want: wm ? Number(wm[1]) : 0 });
    }
    return out;
  } catch (e) { return []; }
})()`;

async function runMarketScan(keyword, opts = {}) {
  const acc = store.listAccounts().find(x => x.enabled !== false);
  if (!acc) return { error: '没有可用账号（需要至少一个已登录账号）' };

  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: {
      partition: `persist:${acc.id}`,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  try {
    // 切片：排序 / 价格带。参数名按闲鱼搜索页常见写法拼，抓完再做一次本地过滤兜底
    const p = new URLSearchParams({ q: keyword });
    if (opts.sort === 'price_asc') { p.set('sortField', 'price'); p.set('sortValue', 'asc'); }
    if (opts.sort === 'price_desc') { p.set('sortField', 'price'); p.set('sortValue', 'desc'); }
    if (opts.minPrice) p.set('startPrice', String(opts.minPrice));
    if (opts.maxPrice) p.set('endPrice', String(opts.maxPrice));
    const url = `https://www.goofish.com/search?${p.toString()}`;

    await win.loadURL(url).catch(() => {});
    await sleep(Number(setting.get('market.sliceGapMs')) || 6000);
    let items = await win.webContents.executeJavaScript(MARKET_SCRAPE_JS, true);
    items = Array.isArray(items) ? items : [];

    // 本地兜底过滤：即使页面忽略了价格参数，切片也能产出有意义的样本
    if (opts.minPrice) items = items.filter(x => x.price >= Number(opts.minPrice));
    if (opts.maxPrice) items = items.filter(x => x.price <= Number(opts.maxPrice));
    if (opts.sort === 'price_asc') items.sort((a, b) => a.price - b.price);
    if (opts.sort === 'price_desc') items.sort((a, b) => b.price - a.price);

    return { items };
  } catch (e) {
    return { error: e.message };
  } finally {
    try { win.destroy(); } catch (_) {}
  }
}

/* ---------------- 大盘调度器 ---------------- */
const marketRotator = marketRotatorMod.create({
  scan: (kw, opts) => runMarketScan(kw, opts),
  saveSample: a => catalog.saveMarketSample(a),
  getSetting: (k, d) => setting.get(k, d),
  setSetting: (k, v) => setting.set(k, v),
  listKeywords: () => catalog.marketKeywords().map(x => x.keyword),
  listSelfItemIds: () => catalog.listListings({}).map(l => l.item_id).filter(Boolean),
  log: msg => console.log(msg),
});

/* ---------------- 更新管理 ---------------- */
// 老版本的库里可能存过空的更新地址，这里统一兜底到 GitHub 仓库
const UPDATE_FEED = 'https://github.com/wmhbcy8/Stars-goofish';
const updaterMgr = updater.createManager({
  current: app.getVersion(),
  platform: process.platform,
  getSetting: (k, d) => {
    const v = setting.get(k, d);
    if (k === 'update.feedUrl') return v || UPDATE_FEED;
    return v;
  },
  downloadDir: path.join(os.tmpdir(), 'xianyu-desk-update'),
  hooks: {
    spawn: (...a) => require('child_process').spawn(...a),
    openPath: p => shell.openPath(p),
    showItemInFolder: p => shell.showItemInFolder(p),
    quit: () => app.quit(),
  },
  log: m => console.log(m),
});

handle('update:state', () => updaterMgr.state());
handle('update:check', async () => {
  const st = await updaterMgr.runCheck();
  return st;
});
handle('update:download', async (_e, a) => {
  const st = updaterMgr.state();
  return updaterMgr.runDownload(a && a.url ? a.url : st.lastUrl || '');
});
handle('update:apply', () => updaterMgr.runApply());

/* ══════════ 网页版（工作台搬到浏览器） ══════════ */

function webConfig() {
  let token = String(setting.get('web.token') || '');
  if (!token) {
    // 8 位十六进制，够挡住局域网里乱点的，又不是给人念的
    token = crypto.randomBytes(4).toString('hex');
    setting.set('web.token', token);
  }
  return {
    enabled: !!setting.get('web.enabled'),
    port: Number(setting.get('web.port')) || 7788,
    bind: setting.get('web.bind') === 'local' ? 'local' : 'lan',
    token,
  };
}

function startWebServer() {
  if (!webServer) {
    webServer = web.create({
      staticDir: path.join(__dirname, 'ui'),
      handlers: HANDLERS,
      snapshot: statePayload,
      getConfig: webConfig,
      version: app.getVersion(),
      log: (...a) => console.log(...a),
    });
  }
  const cfg = webConfig();
  if (cfg.enabled) {
    webServer.start().then((st) => {
      if (st.error) console.error('[web] 启动失败：', st.error);
      else console.log('[web] 网页版：', st.local, st.urls.join(' '));
    });
  }
  return webServer;
}

handle('web:status', async () => ({
  ...(webServer ? webServer.status() : { running: false, enabled: false }),
  config: webConfig(),
  interfaces: web.lanAddresses(),
  version: app.getVersion(),
}));

handle('web:apply', async (_e, patch) => {
  const p = patch || {};
  if (p.port !== undefined) {
    const n = Number(p.port) || 0;
    if (n && (n < 1024 || n > 65535)) throw new Error('端口要在 1024–65535 之间');
    setting.set('web.port', n || 7788);
  }
  if (p.bind !== undefined) setting.set('web.bind', p.bind === 'local' ? 'local' : 'lan');
  if (p.token !== undefined) setting.set('web.token', String(p.token || '').trim());
  if (p.regen) setting.set('web.token', crypto.randomBytes(4).toString('hex'));
  if (p.enabled !== undefined) setting.set('web.enabled', !!p.enabled);

  const cfg = webConfig();
  if (!webServer) startWebServer();
  await webServer.stop();
  let error = '';
  if (cfg.enabled) {
    const st = await webServer.start();
    error = st.error || '';
  }
  flush();
  if (!webServer) startWebServer();
  return { ok: !error, error, status: webServer.status() };
});

handle('web:open', async () => {
  const st = webServer ? webServer.status() : null;
  if (!st || !st.running) throw new Error('先打开网页访问');
  await shell.openExternal(st.local);
  return { ok: true };
});

app.whenReady().then(() => {
  /* Dock 图标：开发启动器直接跑 Electron 时也能显示闲鱼图标 */
  if (process.platform === 'darwin' && app.dock) {
    try { app.dock.setIcon(path.join(__dirname, 'assets', 'app-icon.png')); } catch (e) {}
  }
  store.init();
  /* 主题：建窗口之前就把原生主题和窗口底色定好，免得黑夜模式启动闪一下白 */
  applyNativeTheme();
  /* 票务库：建表 / 结构迁移（幂等，失败不阻断桌面功能） */
  try {
    const mig = deskdb.migrate();
    console.log('[db] schema v' + mig.to, deskdb.DB_FILE);
  } catch (e) {
    console.error('[db] 初始化失败：', e.message);
  }

  /* 大盘调度器：只在 enabled 时自动跑 */
  try {
    if (setting.get('market.enabled', true) !== false) marketRotator.start();
  } catch (e) {
    console.error('[market] 调度器启动失败：', e.message);
  }

  /* 手机中继：配了地址才连，没配就当不存在 */
  try {
    if (setting.get('relay.enabled', false) && setting.get('relay.url', '')) {
      relayClient.start();
      console.log('[relay] 已启动出站连接');
    }
  } catch (e) {
    console.error('[relay] 启动失败：', e.message);
  }

  /* 更新检查：启动 20 秒后静默查一次 */
  if (setting.get('update.autoCheck', true) && (setting.get('update.feedUrl', '') || UPDATE_FEED)) {
    setTimeout(() => {
      updaterMgr.runCheck().then(st => {
        if (st.phase === 'available') {
          console.log(`[update] 发现新版本 ${st.latest}`);
          notifyHuman({
            kind: 'confirm',
            title: `有新版本 ${st.latest}`,
            body: st.notes || '打开「系统」页可查看并更新。',
            convKey: 'update',
            dedupeMin: 720,
          }).catch(() => {});
        }
      }).catch(() => {});
    }, 20000).unref?.();
  }
  if (process.env.DESK_TEST_MARKREAD) {
    setTimeout(() => {
      store.markAllRead(null);
      tellViews({ type: 'markRead' });
      broadcast(true);
      console.log('[test] markAllRead done');
    }, 5000);
  }
  primeAuto();
  psbId = powerSaveBlocker.start('prevent-app-suspension');
  createPanel();

  /* 本地桥：给 AI8 Work 读取会话 / 发送 / 生成草稿（只监听 127.0.0.1 + token） */
  try {
    bridgeHandle = bridge.start({
      store,
      views,
      runtime,
      readThread,
      memory,
      ai,
      AUTO,
      configDir: path.join(ROOT, 'config'),
      dataDir: path.join(ROOT, 'data'),
      broadcast,
      // 自动发送开关（由资料库页面 / MCP / AI8 调用）
      autoControl: (patch) => {
        const body = patch || {};
        if (body.autoSend !== undefined) {
          store.setAIConfig({ autoSend: !!body.autoSend });
          // 自动发送用的是客服台自己的循环，单写者必须是 desk
          if (body.autoSend) {
            for (const a of store.listAccounts()) {
              if (a.owner !== 'desk') store.updateAccount(a.id, { owner: 'desk' });
            }
          }
        }
        if (body.autoBargain !== undefined) store.setAIConfig({ autoBargain: !!body.autoBargain });
        if (body.quoteMaxAgeHours !== undefined) store.setAIConfig({ quoteMaxAgeHours: Number(body.quoteMaxAgeHours) || 24 });
        const cfg = store.getAIConfig();
        broadcast();
        return { ok: true, autoSend: !!cfg.autoSend, autoBargain: !!cfg.autoBargain, quoteMaxAgeHours: cfg.quoteMaxAgeHours };
      },
    });
  } catch (e) {
    console.error('[bridge] start failed:', e && e.message);
  }

  /* 网页版：把工作台搬到浏览器（端口/口令在「系统」页改） */
  startWebServer();

  // ---- CSV 一键导入：往 import/ 目录丢 csv 就生效 ----
  const importDir = path.join(ROOT, 'import');
  try {
    fs.mkdirSync(importDir, { recursive: true });
  } catch (e) {}
  const importedFiles = new Set();
  const importCsvFile = (file) => {
    try {
      if (!/\.csv$/i.test(file)) return;
      const full = path.join(importDir, file);
      const csv = fs.readFileSync(full, 'utf8');
      const out = store.importCatalogCsv(csv);
      if (out.ok) {
        importedFiles.add(file);
        fs.renameSync(full, path.join(importDir, 'done', `${Date.now()}-${file}`));
        console.log(`[catalog] imported ${file}: ${out.saved} rows`);
        broadcast();
      } else {
        console.error(`[catalog] import failed ${file}: ${out.error}`);
      }
    } catch (e) {
      console.error('[catalog] import error', file, e.message);
    }
  };
  try {
    fs.mkdirSync(path.join(importDir, 'done'), { recursive: true });
    for (const f of fs.readdirSync(importDir)) importCsvFile(f);
    fs.watch(importDir, (_evt, file) => {
      if (!file || importedFiles.has(file)) return;
      setTimeout(() => importCsvFile(file), 400);
    });
  } catch (e) {
    console.error('[catalog] watch failed', e.message);
  }

  // ---- 需要人工时提醒（转人工通知） ----
  const notifyHuman = (title, body) => {
    const safe = (s) => String(s || '').replace(/["\\]/g, '').replace(/\n/g, ' ').slice(0, 160);
    try {
      if (process.platform === 'darwin') {
        execFile('osascript', ['-e', `display notification "${safe(body)}" with title "${safe(title)}" sound name "Basso"`], () => {});
      } else if (Notification.isSupported()) {
        // Windows / Linux 上没有 osascript，走 Electron 自带的系统通知
        // （Windows 依赖 setAppUserModelId + 安装时建的开始菜单快捷方式，见上面第 40 行）
        new Notification({ title: safe(title), body: safe(body), silent: false }).show();
      }
    } catch (e) {}
  };
  global.__notifyHuman = notifyHuman;

  // 启动时打开前 N 个账号（默认 1 个，方便快速扫码）；DESK_OPEN 可调，用于验证多 profile 隔离
  const bootN = process.env.DESK_OPEN != null ? Math.max(0, Number(process.env.DESK_OPEN) || 0) : 1;
  const bootList = store.listAccounts().filter(a => a.enabled).slice(0, bootN);
  bootList.forEach((acc, i) => setTimeout(() => openAccount(acc, { show: true }), 800 + i * 3000));


  /* 测试/离线跑一次行情采样：DESK_MARKET_SCAN=关键词 */
  if (process.env.DESK_MARKET_SCAN) {
    setTimeout(async () => {
      try {
        const q = process.env.DESK_MARKET_SCAN;
        const r = await scanMarket(q);
        fs.writeFileSync(path.join(ROOT, 'data', 'market-scan-result.json'), JSON.stringify(r, null, 2));
        console.log('[market]', r.ok ? `ok ${r.count} score ${r.stats.score}` : 'fail ' + r.error);
        if (r.ok && process.env.DESK_MARKET_REPORT) {
          const rep = await marketReport(q);
          console.log('[market-report]', rep.ok ? 'ok' : rep.error);
        }
        if (process.env.DESK_QUIT_AFTER_MARKET) setTimeout(() => app.quit(), 2500);
      } catch (e) { console.error('[market]', e.message); }
    }, 12000);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createPanel();
  });
});

app.on('window-all-closed', () => {
  if (psbId !== null && powerSaveBlocker.isStarted(psbId)) powerSaveBlocker.stop(psbId);
  app.quit();
});

app.on('before-quit', () => {
  if (psbId !== null && powerSaveBlocker.isStarted(psbId)) powerSaveBlocker.stop(psbId);
  if (webServer) try { webServer.stop(); } catch (e) {}
});

process.on('uncaughtException', (e) => console.error('[main crash]', e));
