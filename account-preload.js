'use strict';

/**
 * 账号窗口注入脚本 v0.2（按真实页面校准：conversation-item--xxx / TEXTAREA / Enter 发送）
 *
 * 已确认结构（2026-11-24 从真实登录态 dump）：
 *   会话列表项：div[class*="conversation-item"]，innerText = "昵称\n最后一条消息\n时间"
 *   列表容器：  [class*="conv-list-container"]
 *   聊天主区：  [class*="chat-container"] 的第二个子节点
 *   输入框：    TEXTAREA[placeholder*="请输入消息"]
 *   发送：      Enter，或页面上文本为「发送」的按钮
 *   未读：      没有数字角标 → 用「最后一条消息 / 时间」变化判断新消息
 */

const { ipcRenderer } = require('electron');

const ACC_ID = ((process.argv.find(a => a.startsWith('--acc-id=')) || '--acc-id=acc_000').split('=')[1] || 'acc_000');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const txt = (el) => ((el && (el.innerText || el.textContent)) || '').trim();

const SKIP_NICKS = ['通知消息', '系统消息', '闲鱼通知'];
const STORE_KEY = `desk_conv_state_${ACC_ID}`;

let lastSig = '';
let lastOnline = null;
let convState = loadState();

function loadState() {
  try {
    return JSON.parse(sessionStorage.getItem(STORE_KEY) || '{}');
  } catch (_) { return {}; }
}

function saveState() {
  try { sessionStorage.setItem(STORE_KEY, JSON.stringify(convState)); } catch (_) { /* ignore */ }
}

/* ---------------- 登录态 ---------------- */

function isLoggedOut() {
  if (/login|passport/.test(location.href)) return true;
  const labels = ['登录', '立即登录', '扫码登录', '请登录'];
  const els = [...document.querySelectorAll('a, button, div, span')].filter(el => {
    if (!el.offsetParent) return false;
    const t = txt(el);
    return t && t.length <= 6 && labels.includes(t);
  });
  const hasConvList = !!document.querySelector('[class*="conversation-item"]')
    || !!document.querySelector('.rc-virtual-list-holder-inner');
  // 有会话列表 = 已登录；只有登录按钮且无列表 = 掉线
  return els.length > 0 && !hasConvList;
}

/* ---------------- 会话列表 ---------------- */

/* 列表懒加载时，行会先挂一个 2x2 的占位头像，昵称那一行还没渲染出来。
   这种行抓下来首行是"最后一条消息"，会变成「昵称=消息内容」的脏数据
   （收件箱里「黄石的有」「在」这类行就是这么来的），直接跳过，等下一轮再抓。 */
function avatarReady(el) {
  const img = el.querySelector('img');
  return !!img && img.naturalWidth > 3;
}

function convItems() {
  const all = [...document.querySelectorAll('[class*="conversation-item"]')]
    .filter(el => el.offsetParent !== null && avatarReady(el))
    // 注：列表懒加载时会出现昵称为空的占位项，交给 snapshot 里的脏数据规则过滤
  // 只保留最内层（避免父容器 class 也带 conversation-item 造成重复）
  const inner = all.filter(el => !all.some(other => other !== el && el.contains(other)));
  const dedupe = (arr) => {
    const seen = new Set();
    return arr.filter(el => {
      const nick = txt(el).split('\n')[0].trim();
      if (!nick || seen.has(nick)) return false;
      seen.add(nick);
      return true;
    });
  };
  if (inner.length >= 2) return dedupe(inner);
  // 新版 goofish：列表用 rc-virtual-list，行 div 没有 className（class*=conversation-item 只剩“当前选中”那一条）
  // 注意：别 fallback 到「随便哪个 .rc-virtual-list-holder-inner」—— 消息流也是虚拟列表，
  // 抓错了会把聊天记录当成会话写进收件箱（历史上那一堆脏行就是这么来的）
  const holder = document.querySelector('[class*="conv-list-container"] .rc-virtual-list-holder-inner')
    || document.querySelector('[class*="conversation-list"] .rc-virtual-list-holder-inner')
    || document.querySelector('[class*="conv-list"] .rc-virtual-list-holder-inner');
  if (holder) {
    const rows = [...holder.children].filter(el => el.offsetParent !== null && txt(el).trim() && avatarReady(el));
    if (rows.length) return dedupe(rows);
  }
  return dedupe(inner);
}

function hasUnreadDot(el) {
  const dots = [...el.querySelectorAll('*')].filter(x => {
    if (!x.offsetParent) return false;
    const cls = String(x.className || '');
    if (/unread|badge|red-dot|dot/i.test(cls)) return true;
    return /^\d{1,2}$/.test(txt(x));
  });
  return dots.length > 0;
}

const TIME_RE = /(前|刚刚|昨天|今天|星期|\d{1,2}:\d{2}|\d{1,2}[-/月]\d{1,2})/;

function parseConv(el) {
  // 昵称优先取 innerText 首行（实测 goofish 会话列表首行即昵称）；
  // textContent 会带入隐藏节点（角标 / 图片 alt），只在 innerText 为空时兜底。
  const byInner = txt(el).split('\n').map(s => s.trim()).filter(Boolean);
  const byText = (el.textContent || '').split('\n').map(s => s.trim()).filter(Boolean);
  const lines = byInner.length ? byInner : byText;

  // 头像 alt / title 只作最后兜底，且忽略通用占位（reminder 等图标名）
  const GENERIC_ALT = /^(reminder|avatar|img|image|icon|头像|默认头像|icon_reminder)$/i;
  const alt = [...el.querySelectorAll('[alt], [title]')]
    .map(x => (x.getAttribute('alt') || x.getAttribute('title') || '').trim())
    .filter(t => t && t.length <= 24 && !TIME_RE.test(t) && !GENERIC_ALT.test(t))[0] || '';

  let nick = lines[0] || '';
  let body = lines.slice(1);
  // 仅当昵称确实缺失（空 / 纯数字 / 纯时间）时才用 alt 兜底
  if (alt && (/^\d+$/.test(nick) || TIME_RE.test(nick) || !nick)) {
    if (nick !== alt) body = lines.slice(0);
    nick = alt;
  }

  let time = '';
  let preview = '';
  if (body.length) {
    const last = body[body.length - 1];
    if (TIME_RE.test(last) && body.length >= 2) {
      time = last;
      preview = body.slice(0, -1).join(' ');
    } else {
      preview = body.join(' ');
    }
  }

  return {
    key: nick, nick, preview, time,
    unreadDot: hasUnreadDot(el),
    active: /conversation-item-active/.test(String(el.className))
  };
}

function snapshot() {
  const online = !isLoggedOut();
  const conversations = [];

  for (const el of convItems().slice(0, 60)) {
    const c = parseConv(el);
    if (!c.nick || SKIP_NICKS.some(s => c.nick.includes(s))) continue;
    if (!c.preview || /^\d+$/.test(c.nick)) continue;
    // 预览本身是时间文案 = 占位项（昵称未渲染），跳过
    if (/^(刚刚|\d+秒前|\d+分钟前|\d+小时前|\d+天前|昨天|前天|前天?\s*\d{1,2}:\d{2}|\d{1,2}:\d{2}|\d{1,2}-\d{1,2})$/.test(c.preview)) continue;

    const prev = convState[c.key];
    const firstSeen = !prev;
    let unread = 0;
    if (!prev) {
      convState[c.key] = { preview: c.preview, unread: 0 };
    } else if (c.active) {
      unread = 0;
      convState[c.key] = { preview: c.preview, unread: 0 };
    } else {
      // 只用「最后一条消息」判断新消息，时间文案每分钟都在变，不能作为信号
      const changed = c.preview !== prev.preview;
      unread = changed ? Math.min((prev.unread || 0) + 1, 9) : (prev.unread || 0);
      if (changed) convState[c.key] = { preview: c.preview, unread };
    }

    conversations.push({
      convKey: c.key,
      nick: c.nick,
      preview: c.preview,
      time: c.time,
      timeLabel: c.time,
      unread,
      firstSeen,
      dot: c.unreadDot,
      ts: Date.now()
    });
  }
  saveState();

  const sig = conversations.map(c => `${c.nick}#${c.preview}#${c.unread}`).join('|') + `#${online}`;
  if (sig !== lastSig || online !== lastOnline) {
    lastSig = sig;
    lastOnline = online;
    ipcRenderer.send('acc:state', {
      accId: ACC_ID,
      online,
      unread: conversations.reduce((n, c) => n + (c.unread || 0), 0),
      conversations,
      url: location.href,
      title: document.title,
      ts: Date.now()
    });
  }
}

/* ---------------- 打开会话 / 读取对话 ---------------- */

// 找到会话列表真正的可滚动容器（虚拟列表只渲染可视区内的条目）
function convScroller() {
  // 虚拟列表的滚动者是 conv-list-container 内部的 .rc-virtual-list-holder
  const inner = document.querySelector('[class*="conv-list-container"] .rc-virtual-list-holder')
    || document.querySelector('.rc-virtual-list-holder');
  if (inner && inner.scrollHeight > inner.clientHeight + 10) return inner;
  const list = document.querySelector('[class*="conv-list-container"]');
  let el = list;
  while (el && el !== document.body) {
    if (el.scrollHeight > el.clientHeight + 10) return el;
    el = el.parentElement;
  }
  return inner || null;
}

// 会话右侧面板头部显示的当前联系人昵称（用于确认真的切过去了）
function paneNick() {
  const pane = rightPane();
  if (!pane) return '';
  const lines = txt(pane).split('\n').map(s => s.trim()).filter(Boolean);
  const first = lines[0] || '';
  // 没选中会话时右栏是空状态文案，不能当成昵称
  if (/尚未选择|未选择|选择一个.*会话|开始聊天/.test(first)) return '';
  return first;
}

// React 列表项吃 pointer/mouse 全套事件，单个 click() 不一定触发路由切换
function hardClick(el) {
  try {
    el.scrollIntoView({ block: 'center' });
  } catch (e) {}
  const r = el.getBoundingClientRect();
  const opt = {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    clientX: r.left + Math.max(1, Math.min(24, r.width / 2)),
    clientY: r.top + r.height / 2,
    button: 0
  };
  for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
    const Ev = /^pointer/.test(t) && typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
    el.dispatchEvent(new Ev(t, opt));
  }
}

async function openConversation(nick, hint) {
  const target = String(nick || '').trim();
  const tip = String(hint || '').replace(/\s+/g, ' ').trim().slice(0, 24);
  if (!target && !tip) return false;
  const firstOf = (el) => (txt(el).split('\n')[0] || '').trim();
  const flat = (el) => txt(el).replace(/\s+/g, ' ');
  // 有的昵称在 DOM / 中继里被转义过（&amp;yen; 之类），比对前先解码归一，不然永远匹配不上
  const unent = (s) => String(s || '')
    .replace(/&amp;/gi, '&').replace(/&yen;/gi, '¥').replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ');
  const norm = (s) => unent(unent(String(s || '')).replace(/\s+/g, ' ')).trim();
  const targetN = norm(target);
  // 昵称在窄窗口/懒加载行上可能压根没渲染出来，这时候用"最后一条消息"当指纹
  const byHint = () => (tip ? convItems().find(el => flat(el).includes(tip)) : null);
  const find = () => {
    const items = convItems();
    const nameOf = (el) => norm(firstOf(el));
    // 注意空名字：''.includes('') 恒为真，以前空行会"匹配"上任何一个目标
    return items.find(el => nameOf(el) && nameOf(el) === targetN)
      || items.find(el => { const v = nameOf(el); return !!v && (v.includes(targetN) || targetN.includes(v)); })
      || items.find(el => !!targetN && norm(flat(el)).includes(targetN))
      || byHint();
  };
  const matched = () => {
    const cur = norm(paneNick());
    if (!cur) return false;
    if (cur === targetN || cur.includes(targetN) || targetN.includes(cur)) return true;
    return !!tip && flat(rightPane() || document.body).includes(tip);
  };

  // 桌面端本来就开着这个会话：不用点，直接算打开（网页端读会话、读商品卡都走这条）
  if (matched()) return true;

  let hit = find();
  if (!hit) {
    // 虚拟列表只渲染窗口里那十来个会话，目标可能压根没挂载：按步长滚一遍再找。
    // 一屏一屏翻 + 每翻一次短轮询（渲染是异步的，但通常 1-2 帧就出来了），
    // 别用固定 220ms 硬等：几百条会话的表翻到底要好几秒，网页端会等到超时。
    const sc = convScroller();
    if (sc) {
      const step = Math.max(140, Math.floor((sc.clientHeight || 500) * 0.9));
      const total = sc.scrollHeight || 0;
      const grab = async () => {
        for (let w = 0; w < 6; w++) {
          await sleep(45);
          const h = find();
          if (h) return h;
        }
        return null;
      };
      for (let top = 0; top <= total && !hit; top += step) {
        sc.scrollTop = top;
        hit = await grab();
      }
      if (!hit) {
        // 有的列表是"滚到底才懒加载下一页"，再兜一次底
        sc.scrollTop = total;
        hit = await grab();
      }
      if (!hit) { sc.scrollTop = 0; await sleep(120); }
    }
  }
  if (!hit) return false;

  for (let attempt = 0; attempt < 3; attempt++) {
    hardClick(hit);
    await sleep(1000 + attempt * 400);
    if (matched()) return true;
    // 二次尝试：点在昵称文字节点上
    const inner = [...hit.querySelectorAll('*')].find(x => (txt(x).trim() === target) && x.offsetParent !== null);
    if (inner) {
      hardClick(inner);
      await sleep(1000);
      if (matched()) return true;
    }
  }
  return false;
}

function rightPane() {
  const list = document.querySelector('[class*="conv-list-container"]');
  const container = list ? list.closest('[class*="chat-container"]') : document.querySelector('[class*="chat-container"]');
  if (!container) return null;
  const kids = [...container.children].filter(c => c.offsetParent !== null);
  return kids.length > 1 ? kids[kids.length - 1] : null;
}

function messageNodes() {
  const pane = rightPane();
  if (!pane) return [];
  const cands = [...pane.querySelectorAll('[class*="message"], [class*="bubble"], [class*="msg-item"]')]
    .filter(el => el.offsetParent !== null && txt(el).length > 0 && txt(el).length < 300);
  // 去掉层层包裹：只保留最内层有文本的节点
  return cands.filter(el => !cands.some(other => other !== el && el.contains(other)));
}

function dirOf(el) {
  const cls = String(el.className || '');
  if (/message-text-left/.test(cls)) return 'buyer';
  if (/message-text-right/.test(cls)) return 'seller';
  if (/left/.test(cls)) return 'buyer';
  if (/right/.test(cls)) return 'seller';
  return 'unknown';
}

/**
 * 消息列表是虚拟滚动：只有挂载出来的行才在 DOM 里，而且默认停在很早的位置。
 * 这是"永远读不到最新消息"的主因——不滚到底，最新那几条根本没进 DOM。
 */
function paneScroller(pane, rows) {
  let el = rows && rows.length ? rows[rows.length - 1] : pane;
  while (el && el !== document.body && el !== document.documentElement) {
    const cs = getComputedStyle(el);
    if (/(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 8) return el;
    el = el.parentElement;
  }
  return null;
}

async function settleToBottom(sc) {
  if (!sc) return;
  // 注意：窗口被切走/隐藏时 requestAnimationFrame 可能一直不回调，
  // 所以这里必须和定时器赛跑，否则整个读取会卡死。
  const twoFrames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  for (let i = 0; i < 5; i++) {
    const before = sc.scrollTop;
    sc.scrollTop = sc.scrollHeight;
    sc.dispatchEvent(new Event('scroll', { bubbles: true }));
    await Promise.race([twoFrames(), sleep(90)]);
    await sleep(140);
    // 已经贴底且高度不再长（懒加载的新消息也挂完了）就收工
    if (Math.abs(sc.scrollTop - before) < 2 && i >= 1) break;
  }
}

/** DOM 顺序可能是新→旧（倒着渲染），按视觉位置确认一遍 */
function visualOrder(rows) {
  if (rows.length < 2) return rows;
  const a = rows[0].getBoundingClientRect();
  const b = rows[rows.length - 1].getBoundingClientRect();
  if (b.top + 2 < a.top) return rows.slice().reverse();
  return rows;
}

function messageRows() {
  let rows = [...document.querySelectorAll('[class*="message-row"]')].filter(el => el.offsetParent !== null);
  rows = rows.filter(el => !rows.some(other => other !== el && el.contains(other)));
  return visualOrder(rows);
}

/* 「引用回复」块：气泡里会带一段被引用的原话（对方昵称 + 原话），class 含 reply-container。
   不剥掉的话，我们自己那条「包出票」读出来会变成「旺旺葵 包票是什么意思 包出票」，
   网页端显示成一段莫名其妙的话，AI 也会把这句客户原话当成我们说的。
   这里临时 display:none 读一次 innerText 再还原：同一个任务里做完，不会闪。 */
const QUOTE_SEL = '[class*="reply-container"], [class*="quote"], [class*="reference"], [class*="citation"]';
const NOISE_LINE = /^(未读|已读|发送中|已发送|发送失败)$/;

function rowLines(row) {
  const quotes = [...row.querySelectorAll(QUOTE_SEL)].filter(q => q.offsetParent !== null);
  const prev = quotes.map(q => q.style.display);
  quotes.forEach(q => { q.style.display = 'none'; });
  let raw = '';
  try { raw = txt(row); } finally {
    quotes.forEach((q, i) => { q.style.display = prev[i] || ''; });
  }
  return raw.split('\n').map(s => s.trim()).filter(Boolean).filter(t => !NOISE_LINE.test(t));
}

function readThread(limit = 12) {
  // 实测 goofish IM：每条消息是 .message-row--xxx，行内文本 = [发送方昵称, 消息内容(, 未读)]
  const pane = rightPane();
  const headerNick = pane ? (txt(pane).split('\n').map(s => s.trim()).filter(Boolean)[0] || '') : '';
  let rows = messageRows();
  if (rows.length) {
    // 用“消息文字所在节点”的横向位置判定买卖双方：右侧=卖家(自己)，左侧=买家。
    const paneRect = pane ? pane.getBoundingClientRect() : null;
    const paneMid = paneRect ? paneRect.left + paneRect.width / 2 : null;
    // 比对前统一空白：气泡里多行文案的 textContent 带 \n、拼出来的是空格，不归一化就永远对不上，
    // 这类多行报价消息就会退化成 dir=unknown。
    const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    const rectOfText = (row, text) => {
      const want = norm(text);
      if (!want) return null;
      const cands = [...row.querySelectorAll('*')]
        .filter(x => x.offsetParent !== null && norm(x.innerText) === want);
      if (!cands.length) return null;
      let best = null, depth = -1;
      for (const c of cands) {
        let d = 0, p = c;
        while ((p = p.parentElement) && p !== row) d++;
        if (d > depth) { depth = d; best = c; }
      }
      return best ? best.getBoundingClientRect() : null;
    };
    // 正文被拼成一段（多行、或昵称被去掉）时 innerText 对不上，退一步找最长的叶子节点当锚点
    const leafRect = (row, text) => {
      const want = norm(text);
      if (!want) return null;
      let best = null;
      let bestLen = 0;
      for (const n of row.querySelectorAll('*')) {
        if (n.children.length || n.offsetParent === null) continue;
        const t = norm(n.textContent);
        if (!t || t.length > want.length || !want.includes(t)) continue;
        if (t.length > bestLen) { bestLen = t.length; best = n; }
      }
      return best ? best.getBoundingClientRect() : null;
    };
    return rows.slice(-limit).map((el, i) => {
      const cls = String(el.className || '');
      const lines = rowLines(el);
      if (!lines.length) return null;
      const whole = lines.join(' ');
      // 只滤掉确定是系统提示的行；以前 "行数<=1 就丢掉" 会连"同一人连发的第二条"一起丢，
      // 而最新那条往往正是这种——于是永远看不见客户刚说的话。
      if (/^(正在输入|以上是历史消息|以下为新消息)/.test(whole) || /撤回了一条消息|加入了我们|对方已读/.test(whole)) return null;
      if (/\b(event|system|tip|notice|time|divider)\b/.test(cls)) return null;
      // 第一行短、又不带句读的，才当成昵称标签；否则整段都是正文
      let label = '';
      let text = whole;
      if (lines.length >= 2 && lines[0].length <= 20 && !/[，。！？；：,.;:!?]/.test(lines[0])) {
        label = lines[0];
        text = lines.slice(1).join(' ').trim();
      }
      text = text.slice(0, 300);
      if (!text) return null;
      // 气泡在窗口中线左边=买家、右边=自己。位置比 class 靠谱得多：
      // goofish 改版后 class 里带 left/right 的包裹层经常套错，会把我们自己的话当成买家说的。
      let dir = '';
      const r = rectOfText(el, whole) || rectOfText(el, text) || leafRect(el, text) || leafRect(el, whole);
      if (r && r.width && paneMid !== null) {
        dir = r.left + r.width / 2 > paneMid ? 'seller' : 'buyer';
      }
      if (!dir) dir = dirOf(el);
      if (!dir || dir === 'unknown') {
        // 实在判断不出来就标 unknown：上层宁可退回老逻辑，也别把买卖双方搞反
        dir = (label && headerNick && norm(label) === norm(headerNick)) ? 'buyer' : 'unknown';
      }
      return { i, dir, label, cls: cls.slice(0, 60), text };
    }).filter(Boolean);
  }
  const nodes = messageNodes();
  if (nodes.length) {
    return nodes.slice(-limit).map((el, i) => ({
      i,
      dir: dirOf(el),
      cls: String(el.className || '').slice(0, 60),
      text: txt(el).slice(0, 200)
    }));
  }
  if (!pane) return [];
  const lines = txt(pane).split('\n').map(s => s.trim()).filter(Boolean);
  return lines.slice(-limit).map((t, i) => ({ i, dir: 'unknown', text: t }));
}

/**
 * 先滚到底再读：虚拟列表里最新的消息要滚出来才存在，
 * 不这么做读到的永远是"很早以前那一屏"——网页端看不见新消息、AI 也一直在回旧话。
 * followOnly=true（网页端轮询用）：只有本来就贴着底部才跟着滚，
 * 免得你正在往上翻历史，手机端每 3 秒把你拽回最下面。
 */
async function readThreadAtBottom(limit = 12, opts = {}) {
  try {
    const pane = rightPane();
    const sc = paneScroller(pane, messageRows());
    if (sc) {
      const nearBottom = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 160;
      if (!opts.followOnly || nearBottom) await settleToBottom(sc);
    }
  } catch (e) {}
  return readThread(limit);
}

/* ---------------- 发送 ---------------- */

function findInput() {
  return [...document.querySelectorAll('textarea, [contenteditable="true"], input[type="text"]')]
    .filter(el => el.offsetParent !== null && !el.disabled && !el.readOnly)
    .find(el => /消息|回复|发送/i.test(el.getAttribute('placeholder') || ''))
    || null;
}

function normalizeNl(s) {
  return String(s == null ? '' : s).replace(/\r\n?/g, '\n');
}

function lineCount(s) {
  return normalizeNl(s).split('\n').length;
}

function readValue(el) {
  if (!el) return '';
  if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') return String(el.value == null ? '' : el.value);
  return String(el.innerText == null ? el.textContent : el.innerText);
}

function setValue(el, val) {
  const text = normalizeNl(val);
  try { el.focus(); } catch (e) {}
  if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    // 单行输入框（<input>）本来就不支持换行，没什么可救的
    if (el.tagName === 'INPUT' || !text.includes('\n')) return;
    // 如果被受控组件吞掉了换行，退回逐行 insertText（textarea 也支持 execCommand）
    if (lineCount(readValue(el)) >= lineCount(text)) return;
    el.select();
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (i > 0) document.execCommand('insertLineBreak');
      if (lines[i]) document.execCommand('insertText', false, lines[i]);
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return;
  }
  // contenteditable：execCommand('insertText') 会把 \n 吞掉，必须逐行 + insertLineBreak
  const sel = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(el);
  sel.removeAllRanges();
  sel.addRange(range);
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (i > 0 && !document.execCommand('insertLineBreak')) document.execCommand('insertText', false, '\n');
    if (lines[i]) document.execCommand('insertText', false, lines[i]);
  }
  // 还不成全就把整块内容写进去（富文本编辑器一般认这一手）
  if (lineCount(readValue(el)) < lines.length) {
    el.innerText = text;
    try { el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text })); }
    catch (e) { el.dispatchEvent(new Event('input', { bubbles: true })); }
  }
}

function findSendButton() {
  return [...document.querySelectorAll('button, div[role="button"], a, span')]
    .filter(el => el.offsetParent !== null)
    .find(el => /^发送$|发 送/.test(txt(el).trim()));
}

async function sendText({ nick, message, key }) {
  if (nick) {
    const ok = await openConversation(nick);
    if (!ok) return { ok: false, reason: 'conv_not_found' };
    await sleep(500);
  }
  const input = findInput();
  if (!input) return { ok: false, reason: 'no_input' };

  setValue(input, message);
  await sleep(260);

  const btn = findSendButton();
  if (btn) btn.click();
  else input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));

  await sleep(800);
  const remain = String(input.value !== undefined ? input.value : txt(input)).trim();
  const cleared = remain.length === 0;
  // 二次确认：最近消息里能读到这段文本（避免 React 受控组件“看起来清空其实没发送”）
  const probeText = message.replace(/\s+/g, ' ').slice(0, Math.min(10, message.length));
  const seen = (await readThreadAtBottom(4)).some(m => String(m.text || '').includes(probeText));
  if (cleared || seen) {
    // 发送成功后清掉本地未读
    if (nick) {
      const st = convState[nick];
      if (st) { st.unread = 0; saveState(); }
    }
    snapshot();
    return { ok: true, reason: 'ok', via: btn ? 'button' : 'enter', thread: await readThreadAtBottom(6) };
  }
  return { ok: false, reason: 'input_still_has_text', remain: remain.slice(0, 60) };
}

/* ---------------- 采集调试 ---------------- */

function brief(el) {
  return {
    tag: el.tagName,
    cls: String(el.className || '').slice(0, 70),
    txt: txt(el).slice(0, 70),
    kids: el.children.length
  };
}

function dumpDebug() {
  return {
    accId: ACC_ID,
    url: location.href,
    title: document.title,
    online: !isLoggedOut(),
    accountName: (document.querySelector('[class*="user"], [class*="nick"]') ? txt(document.querySelector('[class*="nick"]')).slice(0, 30) : ''),
    convItems: convItems().slice(0, 12).map(el => {
      const c = parseConv(el);
      return { nick: c.nick, preview: c.preview, time: c.time, unreadDot: c.unreadDot, cls: String(el.className).slice(0, 80) };
    }),
    inputs: [...document.querySelectorAll('textarea, [contenteditable="true"]')]
      .filter(el => el.offsetParent)
      .slice(0, 5).map(el => ({ tag: el.tagName, placeholder: el.getAttribute('placeholder') || '', cls: String(el.className).slice(0, 60) })),
    buttons: [...document.querySelectorAll('button, div[role="button"], span')]
      .filter(el => el.offsetParent)
      .filter(el => ['发送', '发 送'].includes(txt(el).trim()))
      .slice(0, 6).map(brief),
    messageCls: messageNodes().slice(0, 8).map(brief),
    thread: readThread(12),
    problemItems: convItems().filter(el => {
      const c = parseConv(el);
      return /^\d+$/.test(c.nick) || !c.preview;
    }).slice(0, 2).map(el => ({ nick: parseConv(el).nick, preview: parseConv(el).preview, html: el.outerHTML.slice(0, 2600) })),
    listCls: document.querySelector('[class*="conv-list-container"]')
      ? String(document.querySelector('[class*="conv-list-container"]').className).slice(0, 80) : ''
  };
}

/* ---------------- 快捷话术：由主进程发来内容，填入输入框 ---------------- */

async function fillComposer(text) {
  const clean = normalizeNl(text);
  const input = findInput();
  if (!input) return { ok: false, reason: 'no_input', want: lineCount(clean) };
  setValue(input, clean);
  try { input.focus(); } catch (e) {}
  await sleep(60); // 让受控组件把值渲染回来再校验
  const got = readValue(input);
  const want = lineCount(clean);
  const gotLines = got.trim() ? lineCount(got) : 0;
  return {
    ok: true,
    tag: input.tagName,
    want,
    lines: gotLines,
    kept: want <= 1 || gotLines >= want,
    blank: !got.trim(),
    head: got.slice(0, 24)
  };
}

ipcRenderer.on('ui:fill', async (_e, payload) => {
  const p = payload || {};
  const r = await fillComposer(String(p.text || ''));
  ipcRenderer.send('acc:filled', { accId: ACC_ID, reqId: p.reqId || '', ...r });
});

/* ---------------- IPC ---------------- */

ipcRenderer.on('ui:send', async (_e, payload) => {
  const result = await sendText(payload || {});
  ipcRenderer.send('acc:sent', { accId: ACC_ID, request: payload, result });
});

// 会话头部商品卡锚点 → 这个买家到底在问哪个链接（权威口径，不用猜）
// 顺手把商品图 / 售价 / 城市一起抠出来，网页端客服一眼能认出是哪场票
function headerItem() {
  // 商品卡在聊天头部，不在消息流里，所以整页找（页面上带 /item?id= 的可见链接只会有这一处）
  const anchors = [...document.querySelectorAll('a[href*="/item?id="]')].filter((a) => a.offsetParent !== null);
  for (const a of anchors) {
    const m = String(a.getAttribute('href') || '').match(/item\?id=(\d+)/);
    if (!m) continue;
    // 卡片的整块（图 + 价 + 发货地）一般是这个链接往上两三层
    let row = a;
    for (let i = 0; i < 3 && row.parentElement; i++) row = row.parentElement;
    const imgs = [...row.querySelectorAll('img')].map((i) => i.currentSrc || i.src).filter(Boolean);
    // 商品图带 -xy_item 标记；去掉 `_110x10000Q90.jpg_.webp` 这种缩略图后缀拿原图
    const raw = imgs.find((s) => /-xy_item\./.test(s) && !/_\d+x\d+/.test(s)) || imgs.find((s) => /-xy_item\./.test(s)) || imgs[0] || '';
    const img = raw.replace(/_\d+x\d+[^/]*$/, '');
    const text = (row.innerText || '').replace(/\s+/g, ' ').trim();
    return {
      itemId: m[1],
      href: a.href || ('https://www.goofish.com/item?id=' + m[1]),
      text: (a.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80),
      img,
      price: (text.match(/¥\s*([\d.]+)/) || [])[1] || '',
      city: (text.match(/([\u4e00-\u9fa5]{2,8}·[\u4e00-\u9fa5]{2,8})/) || [])[1] || '',
      raw: text.slice(0, 120)
    };
  }
  return null;
}

// ---------- 误点链接回不来：注入“返回会话”浮标 + 拦截新窗口 ----------
const IM_URL = 'https://www.goofish.com/im';

function injectBackButton() {
  if (!document.body) return;
  if (document.getElementById('ai8-back-btn')) return;
  const btn = document.createElement('div');
  btn.id = 'ai8-back-btn';
  btn.textContent = '← 返回会话';
  btn.setAttribute('style', [
    'position:fixed', 'right:16px', 'bottom:78px', 'z-index:2147483647',
    'padding:10px 14px', 'border-radius:999px', 'background:#2563eb', 'color:#fff',
    'font:600 13px/1 -apple-system,"PingFang SC",sans-serif', 'box-shadow:0 4px 14px rgba(0,0,0,.18)',
    'cursor:pointer', 'user-select:none', 'opacity:.92'
  ].join(';'));
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (location.href.includes('/im')) {
      // 已经在消息页，只是切走了会话：刷新回列表
      location.reload();
    } else if (history.length > 1) {
      history.back();
      setTimeout(() => {
        if (!location.href.includes('/im')) location.href = IM_URL;
      }, 700);
    } else {
      location.href = IM_URL;
    }
  });
  document.body.appendChild(btn);
}

// 页面里 target=_blank 的链接：不新开窗口，直接在当前窗口打开（可再点浮标返回）
document.addEventListener('click', (e) => {
  const a = e.target && e.target.closest ? e.target.closest('a[target="_blank"]') : null;
  if (a && a.href) {
    e.preventDefault();
    location.href = a.href;
  }
}, true);

function bootOverlay() {
  injectBackButton();
  // SPA 换页后按钮会被路由清掉，定时补一下
  setInterval(injectBackButton, 4000);
  // 出滑块验证就立刻上报：投屏会停、桌面和网页都会提示“需要人工过验证”，
  // 别让脚本继续点，越点风控越重
  let lastBlocked = 0;
  setInterval(() => {
    try {
      const box = document.querySelector(
        '#nc_1_wrapper, #nocaptcha, .baxia-dialog, .nc-container, .nc_scale, ' +
        'iframe[src*="punish"], iframe[src*="captcha"], iframe[src*="baxia"]'
      );
      const titleHit = /验证|滑块/.test(document.title || '');
      if (!box && !titleHit) return;
      if (Date.now() - lastBlocked < 60000) return;
      lastBlocked = Date.now();
      ipcRenderer.send('acc:blocked', {
        accId: ACC_ID,
        text: ((box && box.innerText) || document.title || '页面出现验证').replace(/\s+/g, ' ').slice(0, 100)
      });
    } catch (e) {}
  }, 5000);
}
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootOverlay);
} else {
  bootOverlay();
}

ipcRenderer.on('ui:thread', async (_e, payload) => {
  const { reqId, nick, peek, hint } = payload || {};
  let thread = [];
  let opened = true;
  let why = '';
  let item = null;
  try {
    // peek = 只读当前屏上的会话，绝不切换。网页端轮询靠这个，避免把桌面端的会话顶掉。
    if (peek) {
      const cur = paneNick();
      if (cur) {
        thread = await readThreadAtBottom(12, { followOnly: true });
        try { item = headerItem(); } catch (e) {}
      }
      ipcRenderer.send('acc:thread', { accId: ACC_ID, reqId, nick: cur || '', opened: !!cur, thread, item, peek: true });
      return;
    }
    if (nick) {
      // 冷启动（这个号刚被网页端拉起来）时列表还在加载：最多等 8 秒再来找，
      // 否则会把"还没加载完"误判成"列表里没有"。
      const t0 = Date.now();
      while (Date.now() - t0 < 8000 && convItems().length === 0) await sleep(200);
      opened = await openConversation(nick, hint);
      await sleep(700);
      if (opened) {
        thread = await readThreadAtBottom(12);
        try { item = headerItem(); } catch (e) {}
        // 商品卡比消息慢半拍才挂上，没读到就再等一手
        if (!item) { await sleep(450); try { item = headerItem(); } catch (e) {} }
      } else {
        why = convItems().length ? 'not_found' : 'list_empty';
      }
    }
  } catch (e) {
    thread = thread || [];
  }
  // 关键：不管出什么事都要回一条，否则主进程那边只能干等到超时
  ipcRenderer.send('acc:thread', { accId: ACC_ID, reqId, nick, opened, thread, item, why });
});

ipcRenderer.on('ui:command', (_e, cmd) => {
  const type = cmd && cmd.type;
  if (type === 'markRead') {
    for (const k of Object.keys(convState)) {
      if (convState[k]) convState[k].unread = 0;
    }
    saveState();
    snapshot();
  } else if (type === 'refresh') {
    snapshot();
  }
});

ipcRenderer.on('ui:debug', () => {
  ipcRenderer.send('acc:debug', dumpDebug());
});

window.addEventListener('error', (e) => {
  ipcRenderer.send('acc:log', { accId: ACC_ID, level: 'error', msg: String(e.message || e) });
});

let loopStarted = false;
function loop() {
  if (!loopStarted) { loopStarted = true; }
  try { snapshot(); } catch (e) {
    ipcRenderer.send('acc:log', { accId: ACC_ID, level: 'warn', msg: 'snapshot fail: ' + e.message });
  }
  setTimeout(loop, 4000 + Math.random() * 5000);
}

window.addEventListener('DOMContentLoaded', () => setTimeout(loop, 1500));

/* 开发期探针：点开第一个会话并读取对话，用于校准 thread 解析（DESK_PROBE=1） */
if (process.env && process.env.DESK_PROBE) {
  setTimeout(async () => {
    const items = convItems();
    if (items[0]) items[0].click();
    await sleep(900);
    ipcRenderer.send('acc:debug', dumpDebug());
  }, 9000);
}
