'use strict';

/**
 * UI 冒烟测试：通过 CDP 连到运行中的窗口，逐个路由点一遍，
 * 抓 DOM 文本和控制台报错。
 *
 * 用法：
 *   1) ./node_modules/.bin/electron . --remote-debugging-port=9222
 *   2) node tools/smoke-ui.mjs
 */

const PORT = Number(process.argv[2] || 9222);

const listTargets = async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  return res.json();
};

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    const logs = [];
    ws.onopen = () => resolve({
      send(method, params = {}) {
        return new Promise((res, rej) => {
          const msgId = ++id;
          pending.set(msgId, { res, rej });
          ws.send(JSON.stringify({ id: msgId, method, params }));
        });
      },
      logs,
      close: () => ws.close(),
    });
    ws.onerror = reject;
    ws.onmessage = ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
        return;
      }
      if (msg.method === 'Runtime.consoleAPICalled') {
        const t = (msg.params.args || []).map(a => a.value ?? a.description ?? '').join(' ');
        logs.push({ type: msg.params.type, text: t });
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        logs.push({ type: 'exception', text: msg.params.exceptionDetails?.exception?.description || 'exception' });
      }
    };
  });
}

const ROUTES = [
  ['overview', '今日盘面'],
  ['inbox', '聚合聊天'],
  ['accounts', '帐号管理'],
  ['scripts', '快捷话术'],
  ['catalog', '演出票源'],
  ['listings', '挂单矩阵'],
  ['market', '大盘采集'],
  ['todo', '成交待办'],
  ['ai', 'AI 设置'],
  ['settings', '系统'],
];

const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const targets = await listTargets();
  const page = targets.find(t => (t.url || '').includes('ui/index.html'));
  if (!page) {
    console.error('找不到界面窗口，目标：', targets.map(t => t.url).join('\n'));
    process.exit(1);
  }
  console.log('连接:', page.url);

  const c = await connect(page.webSocketDebuggerUrl);
  await c.send('Runtime.enable');
  await c.send('Log.enable');

  let bad = 0;
  for (const [route, expect] of ROUTES) {
    // 点侧栏再补一次 hash：万一当前 hash 已经是目标值，赋值不会触发 hashchange
    await c.send('Runtime.evaluate', {
      expression: `(() => {
        const nav = document.querySelector('[data-route="${route}"]');
        if (nav) nav.click();
        if (location.hash !== '#${route}') location.hash = '#${route}';
        return true;
      })()`,
    });
    await sleep(900);
    const r = await c.send('Runtime.evaluate', {
      expression: `(() => {
        const t = document.querySelector('#page-title') || {};
        const v = document.querySelector('#view') || {};
        return JSON.stringify({
          title: t.textContent || '',
          len: (v.innerText || '').length,
          text: (v.innerText || '').replace(/\\s+/g, ' ').slice(0, 150),
          loading: (v.innerText || '').includes('载入中'),
          errored: (v.innerText || '').includes('页面出错了')
        });
      })()`,
      returnByValue: true,
    });
    const o = JSON.parse(r.result.value);
    const okTitle = o.title.includes(expect);
    const ok = okTitle && o.len > 20 && !o.loading && !o.errored;
    if (!ok) bad++;
    console.log(`${ok ? '✓' : '✗'} ${route.padEnd(9)} title=${o.title || '(空)'} len=${o.len} ${ok ? '' : JSON.stringify(o)}`);
  }

  /* ── 交互可点性：hidden 必须真的隐藏，否则遮罩会吃掉所有点击 ── */
  console.log('\n可点性：');
  const probe = await c.send('Runtime.evaluate', {
    expression: `(() => {
      const mask = document.getElementById('modal-mask');
      const mid = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
      const side = document.querySelector('[data-route="catalog"]');
      const r = side.getBoundingClientRect();
      return JSON.stringify({
        maskDisplay: mask ? getComputedStyle(mask).display : 'missing',
        midTag: mid ? mid.tagName + '.' + mid.className : 'none',
        navX: Math.round(r.x + r.width / 2),
        navY: Math.round(r.y + r.height / 2),
        hash: location.hash
      });
    })()`,
    returnByValue: true,
  });
  const p = JSON.parse(probe.result.value);
  const maskOk = p.maskDisplay === 'none';
  console.log(`${maskOk ? '✓' : '✗'} 弹窗遮罩 display=${p.maskDisplay}（必须是 none）`);
  if (!maskOk) bad++;

  const blocked = String(p.midTag).startsWith('DIV.modal-mask');
  console.log(`${blocked ? '✗' : '✓'} 窗口中心最上层 = ${p.midTag}${blocked ? '（被遮罩挡住）' : ''}`);
  if (blocked) bad++;

  // 用真实鼠标事件点侧栏，验证菜单真的能点（JS .click() 会骗过遮罩）
  for (const type of ['mousePressed', 'mouseReleased']) {
    await c.send('Input.dispatchMouseEvent', { type, x: p.navX, y: p.navY, button: 'left', clickCount: 1 });
  }
  await sleep(800);
  const after = await c.send('Runtime.evaluate', { expression: 'location.hash', returnByValue: true });
  const navOk = String(after.result.value).includes('catalog');
  console.log(`${navOk ? '✓' : '✗'} 真实鼠标点击侧栏 → ${after.result.value}`);
  if (!navOk) bad++;

  /* ── 聚合聊天：账号库有号、聊天区矩形真的交给了主进程、AI 开关在 ── */
  console.log('\n聚合聊天：');
  const chatProbe = await c.send('Runtime.evaluate', {
    expression: `(async () => {
      location.hash = '#inbox';
      await new Promise(r => setTimeout(r, 1600));
      const dv = await window.desk.debugViews();
      const ai = document.querySelector('#ai-auto');
      return JSON.stringify({
        accs: document.querySelectorAll('.cd-acc').length,
        scripts: document.querySelectorAll('.qr-item').length,
        hidden: dv.chatHidden,
        rect: dv.chatRect,
        active: dv.activeAccId,
        aiSwitch: !!ai,
        aiState: ai ? ai.querySelector('.ai-switch-state').textContent : ''
      });
    })()`,
    awaitPromise: true, returnByValue: true,
  });
  const cd = JSON.parse(chatProbe.result.value);
  console.log(`${cd.accs > 0 ? '✓' : '✗'} 账号库 ${cd.accs} 个号`);
  if (!(cd.accs > 0)) bad++;
  const docked = cd.hidden === false && cd.rect && cd.rect.width > 200;
  console.log(`${docked ? '✓' : '✗'} 聊天区已交给主进程 ${cd.rect ? cd.rect.width + 'x' + cd.rect.height : '(无)'} · 当前号 ${cd.active || '无'}`);
  if (!docked) bad++;
  console.log(`${cd.aiSwitch ? '✓' : '✗'} AI 客服开关在（当前 ${cd.aiState || '?'}）`);
  if (!cd.aiSwitch) bad++;

  /* ── 待回复抽屉：原生聊天视图永远在最上层，抽屉必须让出空间，不能被盖住 ── */
  console.log('\n待回复抽屉：');
  const drawerProbe = await c.send('Runtime.evaluate', {
    expression: `(async () => {
      document.querySelector('#btn-pending').click();
      await new Promise(r => setTimeout(r, 900));
      const dv = await window.desk.debugViews();
      const d = document.querySelector('#cd-drawer');
      const dr = d.getBoundingClientRect();
      const r = dv.chatRect || {};
      const overlap = !(r.x + r.width <= dr.left + 1 || r.x >= dr.right - 1 ||
                        r.y + r.height <= dr.top + 1 || r.y >= dr.bottom - 1);
      const out = { overlap, drawerW: Math.round(dr.width), chatW: Math.round(r.width || 0), chatRight: Math.round(r.x + r.width), drawerLeft: Math.round(dr.left), shown: !d.hidden };
      document.querySelector('#cd-drawer-x').click();
      await new Promise(r2 => setTimeout(r2, 700));
      const dv2 = await window.desk.debugViews();
      out.restored = Math.round((dv2.chatRect || {}).width || 0);
      // 抽屉占的是右侧 + 窄屏还会收左栏，光比宽度在某些窗口宽度下会“碰巧相等”（比如 1280），
      // 所以比“右边界”更能说明聊天区真的回位了
      out.restoredRight = Math.round(((dv2.chatRect || {}).x || 0) + ((dv2.chatRect || {}).width || 0));
      return JSON.stringify(out);
    })()`,
    awaitPromise: true, returnByValue: true,
  });
  const dw = JSON.parse(drawerProbe.result.value);
  console.log(`${dw.shown ? '✓' : '✗'} 抽屉打开了（${dw.drawerW}px）`);
  if (!dw.shown) bad++;
  console.log(`${!dw.overlap ? '✓' : '✗'} 抽屉没有被聊天窗盖住（聊天右边 ${dw.chatRight} ≤ 抽屉左边 ${dw.drawerLeft}）`);
  if (dw.overlap) bad++;
  console.log(`${dw.restoredRight > dw.chatRight ? '✓' : '✗'} 关掉抽屉后聊天区回位（${dw.chatW}px 右边界 ${dw.chatRight} → ${dw.restored}px 右边界 ${dw.restoredRight}）`);
  if (!(dw.restoredRight > dw.chatRight)) bad++;

  /* ── 话术换行：录入多行 → 填进聊天输入框仍然是多行 ── */
  console.log('\n话术换行：');
  const nlProbe = await c.send('Runtime.evaluate', {
    expression: `(async () => {
      const s = await window.desk.saveScript({ title: '换行冒烟', content: '第一行\\n第二行\\n第三行' });
      const back = (await window.desk.scripts()).find(x => x.id === s.id);
      const lines = String(back.content).split('\\n').length;
      await window.desk.deleteScript(s.id);
      return JSON.stringify({ stored: lines });
    })()`,
    awaitPromise: true, returnByValue: true,
  });
  const nl = JSON.parse(nlProbe.result.value);
  console.log(`${nl.stored === 3 ? '✓' : '✗'} 话术存盘保留换行（${nl.stored} 行）`);
  if (nl.stored !== 3) bad++;

  /* ── 功能校验：报价链路端到端 ── */
  console.log('\n报价链路：');
  /* 用例跟随真实库存生成：写死的「内场1280/12.27长沙」这类一旦被删掉就永远红，
     测的就不再是代码而是数据。这里现取一个有票档的场次来问，问的是「能不能报出这个价」。 */
  let cases = [['在吗', /./]];
  try {
    const r = await c.send('Runtime.evaluate', {
      expression: `(async () => {
        const ss = await window.ticket.sessions({ withTiers: true, limit: 50 });
        for (const s of ss) {
          const t = (s.tiers || []).find(x => Number(x.face) > 0 && Number(x.stock_total ?? 1) > 0);
          if (t) return JSON.stringify({
            event: s.event && s.event.name || '', city: s.city || '', date: s.date || '',
            tier: t.name, face: Number(t.face), stock: Number(t.stock_total || 0),
          });
        }
        return '{}';
      })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    const pick = JSON.parse(r.result.value || '{}');
    if (pick.tier) {
      const mmdd = String(pick.date).slice(5).replace('-', '.');
      cases = [
        // 只说票档（缺城市/日期）时反问哪一场是对的，别拿它当失败
        [`${pick.tier}多少一张`, /./],
        [`${mmdd}${pick.city}${pick.tier}多少钱`, new RegExp(String(pick.face))],
        [`${mmdd}${pick.city}${pick.tier}还有吗 能便宜点不`, new RegExp(String(pick.face))],
        ['在吗', /./],
      ];
      console.log(`   （用例取自在售：${pick.event} ${pick.date} ${pick.city} ${pick.tier} 面值${pick.face}）`);
    } else {
      console.log('   （库里没有在售票档，跳过报价用例）');
    }
  } catch (e) {
    console.log('   （取库存失败，跳过报价用例）: ' + e.message);
  }
  for (const [q, expectRe] of cases) {
    const r = await c.send('Runtime.evaluate', {
      expression: `(async () => {
        const r = await window.ticket.preview(${JSON.stringify(q)}, '');
        return JSON.stringify({ reply: r.reply, quote: r.quote, decision: r.decision, source: r.source, intent: r.intent });
      })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    const o = JSON.parse(r.result.value);
    const ok = expectRe.test(o.reply || '') || (o.quote && expectRe.test(String(o.quote.price)));
    if (!ok) bad++;
    console.log(`${ok ? '✓' : '✗'} ${q}`);
    console.log(`   → ${(o.reply || '(无)').replace(/\n/g, ' ⏎ ').slice(0, 110)}`);
    console.log(`     ${o.quote ? o.quote.tier + ' ¥' + o.quote.price : '未命中票档'} · ${o.decision} · ${o.source}`);
  }

  /* ── 功能校验：基础设施接口 ── */
  console.log('\n基础设施：');
  const infra = [
    ['大盘调度', `(async () => {
      const s = await window.ticket.rotatorStatus();
      return JSON.stringify({ ok: typeof s.enabled === 'boolean' && Array.isArray(s.keywords), detail: s.enabled + ' / ' + s.keywords.length + ' 词' });
    })()`],
    ['话术匹配', `(async () => {
      const r = await window.desk.matchScripts({ text: '什么时候发货', accountId: '', group: '' });
      return JSON.stringify({ ok: Array.isArray(r), detail: (r || []).length + ' 条' });
    })()`],
    ['中继状态', `(async () => {
      const s = await window.ticket.relayStatus();
      return JSON.stringify({ ok: typeof s.connected === 'boolean' && !!s.snapshot, detail: s.connected ? '在线' : '未连' });
    })()`],
    ['更新状态', `(async () => {
      const s = await window.ticket.updateState();
      return JSON.stringify({ ok: !!s.phase && !!s.current, detail: s.phase });
    })()`],
    ['采集无账号时有可读原因', `(async () => {
      const r = await window.ticket.rotatorRunNow();
      return JSON.stringify({ ok: r && typeof r.ok === 'boolean', detail: (r && r.reason) || 'run' });
    })()`],
  ];
  for (const [label, expr] of infra) {
    const r = await c.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    const o = JSON.parse(r.result.value || '{}');
    if (!o.ok) bad++;
    console.log(`${o.ok ? '✓' : '✗'} ${label}  ${o.detail || ''}`);
  }

  const errs = c.logs.filter(l => l.type === 'exception' || l.type === 'error');
  if (errs.length) {
    bad += errs.length;
    console.log('\n控制台报错：');
    for (const e of errs.slice(0, 12)) console.log('  !', e.text.split('\n')[0].slice(0, 180));
  } else {
    console.log('\n控制台无报错');
  }

  c.close();
  console.log(bad ? `\n有 ${bad} 项问题` : '\n全部通过');
  process.exit(bad ? 1 : 0);
})();
