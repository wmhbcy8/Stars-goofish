'use strict';

/**
 * 测试入口：ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron --test test/
 * （better-sqlite3 按 Electron ABI 编译，所以测试也走 Electron 的 node）
 */

const assert = require('node:assert');
const test = require('node:test');

process.env.DESK_DATA_ROOT = require('node:os').tmpdir() + '/xdesk-test-fixture-' + Date.now();

const db = require('../src/db');
db.migrate();

const catalog = require('../src/catalog');
const matcher = require('../src/matcher');
const ai = require('../src/ai');

/* ─────────── 夹具 ─────────── */
function seed() {
  const ev = catalog.saveEvent({
    name: '周杰伦嘉年华', artist: '周杰伦',
    aliases: ['周杰伦', '周董', '杰伦', 'Jay'],
  });
  const sh = catalog.saveSession({
    event_id: ev.id, city: '上海', venue: '梅赛德斯奔驰文化中心',
    date: '2026-12-20', aliases: ['上海站', '上海场'],
  });
  const cs = catalog.saveSession({
    event_id: ev.id, city: '长沙', venue: '贺龙体育场',
    date: '2026-12-27', aliases: ['长沙站'],
  });
  const t1 = catalog.saveTier({
    session_id: sh.id, name: '内场1280', face: 1280, price_low: 1180,
    area: '内场', aliases: ['内场', '1280'], stock_total: 8,
  });
  const t2 = catalog.saveTier({
    session_id: sh.id, name: '看台780', face: 780, price_low: 720,
    area: '看台', aliases: ['看台', '780'], stock_total: 15,
  });
  return { ev, sh, cs, t1, t2 };
}

const F = seed();

/* ─────────── 识别 ─────────── */

test('别名识别：能认出上海场', () => {
  const { sessions } = catalog.catalogCache();
  const r = matcher.matchSession('周董上海那场还有票吗', sessions);
  assert.equal(r.sessionId, F.sh.id);
  assert.ok(r.confidence > 0.5);
});

test('日期识别：12.27 命中长沙场', () => {
  const { sessions } = catalog.catalogCache();
  const r = matcher.matchSession('12.27 长沙还有内场吗', sessions);
  assert.equal(r.sessionId, F.cs.id);
});

test('票档识别：面值优先', () => {
  const tiers = catalog.listTiers(F.sh.id);
  const r = matcher.matchTier('内场1280的还有几张', tiers);
  assert.equal(r.tierId, F.t1.id);
});

test('票档识别：区域词命中看台', () => {
  const tiers = catalog.listTiers(F.sh.id);
  const r = matcher.matchTier('看台的票多少钱', tiers);
  assert.equal(r.tierId, F.t2.id);
});

/* ─────────── 报价 ─────────── */

test('resolveQuote：问到内场，返回底价 1180', () => {
  const r = catalog.resolveQuote('内场1280什么价', { sessionHint: F.sh.id });
  assert.ok(r.ok);
  assert.equal(r.tier.price_low, 1180);
});

test('resolveQuote：链接锚点决定场次', () => {
  const l = catalog.saveListing({
    session_id: F.sh.id, account_id: 'acc_A', item_id: 'item_001',
    list_price: 99, title: '演唱会门票 引流',
  });
  const r = catalog.resolveQuote('什么价', { itemId: 'item_001' });
  assert.ok(r.ok);
  assert.equal(r.session.id, F.sh.id);
  catalog.deleteListing(l.id);
});

test('报价文案里出现的价格必须来自数据库', () => {
  const { sessions } = catalog.catalogCache();
  const session = sessions.find(s => s.id === F.sh.id);
  const tier = catalog.listTiers(F.sh.id).find(t => t.id === F.t1.id);
  const text = ai.composeQuote({ session, tier, qty: 2, seed: 'b1' });
  assert.match(text, /1180/);
  assert.doesNotMatch(text, /折扣|折/);
});

test('多档位时列清单而不是只报一个', () => {
  const { sessions } = catalog.catalogCache();
  const session = sessions.find(s => s.id === F.sh.id);
  const text = ai.composeTierList({ session, tiers: catalog.listTiers(F.sh.id) });
  assert.match(text, /1180/);
  assert.match(text, /720/);
});

/* ─────────── AI 决策 ─────────── */

test('意图识别', () => {
  assert.equal(ai.guessIntent('在吗'), 'greet');
  assert.equal(ai.guessIntent('内场多少钱'), 'quote');
  assert.equal(ai.guessIntent('能便宜点吗'), 'bargain');
  assert.equal(ai.guessIntent('最低多少'), 'bargain');
  assert.equal(ai.guessIntent('还有票吗'), 'stock');
  assert.equal(ai.guessIntent('我要退款'), 'complaint');
  assert.equal(ai.guessIntent('怎么拍'), 'how_to_buy');
});

test('AI 不会报出未登记的金额', () => {
  const bad = ai.checkPriceConsistency('这个 999 给您', [1180, 720, 1280, 780]);
  assert.ok(bad && bad.level === 'high');
  const ok = ai.checkPriceConsistency('内场 1180 一张', [1180, 720]);
  assert.equal(ok, null);
});

test('年份/日期/张数不能被误判成报错价', () => {
  const cases = [
    '周杰伦 上海 2026.12.20 的内场VIP1280，1180 一张',
    '2026-12-27 长沙 1150 一张，还剩 8 张',
    '12.20 那场 700 一张，2 张连座',
  ];
  for (const t of cases) {
    assert.equal(ai.checkPriceConsistency(t, [1180, 1150, 700, 1280]), null, t);
  }
});

test('红线词触发转人工', () => {
  const hits = ai.hitRedline('我给您走内部票渠道，加微信');
  assert.ok(hits.length >= 2);
});

test('无票档时追问场次，不瞎报价', async () => {
  const r = await ai.suggest({ text: '这个多少钱', itemId: '', buyerId: 'b9' });
  assert.ok(['clarify', 'rule', 'tier_list'].includes(r.source));
  assert.doesNotMatch(r.reply, /\d{3,5}\s*(元|块)/);
});

/* ─────────── 挂单冲突 ─────────── */

test('同场同号重复挂单能被发现（链接挂场次，不挂票档）', () => {
  const a = catalog.saveListing({ session_id: F.sh.id, account_id: 'acc_X', item_id: 'item_x1' });
  assert.ok(catalog.listingConflicts(F.sh.id, 'acc_X').length >= 1);
  // 同场的另一个票档不再算另一条挂单——链接是整场的
  assert.equal(catalog.listListings({ sessionId: F.sh.id, accountId: 'acc_X' }).length, 1);
  catalog.deleteListing(a.id);
  assert.equal(catalog.listingConflicts(F.sh.id, 'acc_X').length, 0);
});

/* ─────────── 大盘 ─────────── */

test('大盘关键词能加、能删，删了连采样一起清', () => {
  const add = catalog.addMarketKeyword('  周杰伦 广州站  ');
  assert.equal(add.ok, true);
  assert.equal(add.keyword, '周杰伦 广州站', '两边空白要 trim');
  let kws = catalog.marketKeywords();
  const mine = kws.find(k => k.keyword === '周杰伦 广州站');
  assert.ok(mine, '加完要出现在列表里（哪怕一次都没采过）');
  assert.equal(mine.source, 'manual');
  assert.equal(mine.samples, 0);

  // 重复加不报错也不出两条
  catalog.addMarketKeyword('周杰伦 广州站');
  assert.equal(catalog.marketKeywords().filter(k => k.keyword === '周杰伦 广州站').length, 1);

  // 采一次，删关键词要连采样一起清掉，否则它又会从采样里冒出来
  catalog.saveMarketSample({ keyword: '周杰伦 广州站', items: [{ id: 'z1', price: 900, want: 1 }] });
  let row = catalog.marketKeywords().find(k => k.keyword === '周杰伦 广州站');
  assert.equal(row.samples, 1);
  const del = catalog.removeMarketKeyword('周杰伦 广州站', { purge: true });
  assert.equal(del.ok, true);
  assert.equal(del.samples, 1);
  assert.ok(!catalog.marketKeywords().some(k => k.keyword === '周杰伦 广州站'));
  assert.equal(catalog.marketTrend('周杰伦 广州站').sampleCount, 0);

  assert.equal(catalog.addMarketKeyword('   ').ok, false, '空关键词要拦住');
});

test('删演出能级联清掉场次/票档/挂单，并报出数量', () => {
  const ev = catalog.saveEvent({ name: '要删掉的演出' });
  const ss = catalog.saveSession({ event_id: ev.id, city: '北京', date: '2027-01-01' });
  const tier = catalog.saveTier({ session_id: ss.id, name: '看台380', face: 380, price_low: 350 });
  catalog.saveListing({ session_id: ss.id, tier_id: tier.id, account_id: 'acc1', title: '北京站 380', price: 520 });

  const r = catalog.deleteEvent(ev.id);
  assert.equal(r.ok, true);
  assert.equal(r.sessions, 1);
  assert.equal(r.tiers, 1);
  assert.equal(r.listings, 1);
  assert.ok(!catalog.listEvents({ withStats: true }).some(e => e.id === ev.id));
  assert.equal(catalog.listSessions({ eventId: ev.id }).length, 0, '场次要跟着没');
  assert.equal(catalog.deleteEvent(ev.id).ok, false, '再删一次要报不存在');
});

test('大盘采样剔除自己链接，并算分位', () => {
  const row = catalog.saveMarketSample({
    keyword: '周杰伦 上海',
    items: [
      { id: 'a', price: 1000, want: 5 },
      { id: 'b', price: 1200, want: 3 },
      { id: 'c', price: 1400, want: 1 },
      { id: 'mine', price: 1, want: 99 },
    ],
    selfItemIds: ['mine'],
  });
  assert.equal(row.self_cnt, 1);
  assert.equal(row.raw_count, 4);
  assert.ok(row.p50 >= 1000 && row.p50 <= 1400);
});

/* ─────────── 待办 ─────────── */

test('待办可添加与关闭', () => {
  const id = catalog.addTodo({ kind: 'reprice', title: '把 1280 改成 1180', priority: 80 });
  const list = catalog.listTodo();
  assert.ok(list.some(t => t.id === id));
  catalog.closeTodo(id);
  assert.ok(!catalog.listTodo().some(t => t.id === id));
});

test('概览不炸', () => {
  const p = catalog.pulse();
  assert.ok(p.stats.events >= 1);
  assert.ok(Array.isArray(p.upcoming));
  assert.ok(p.catalogs && typeof p.catalogs.activeListings === 'number');
  assert.ok(p.sales && p.sales.today && typeof p.sales.today.orders === 'number');
  assert.ok(p.rival && typeof p.rival.links === 'number');
});

test('成交记一笔：今天的单数和金额进概览', () => {
  const before = catalog.saleSummary();
  const s = catalog.saveSale({ session_id: F.sessionId, tier_id: F.tierId, qty: 2, amount: 2000, cost: 1600 });
  assert.equal(s.qty, 2);
  assert.ok(s.title.length > 0, '没传标题也要自动拼一个');
  const after = catalog.saleSummary();
  assert.equal(after.today.orders, before.today.orders + 1);
  assert.equal(after.today.amount, before.today.amount + 2000);
  assert.equal(after.today.profit, before.today.profit + 400);

  const list = catalog.listSales({ limit: 10 });
  assert.ok(list.some(x => x.id === s.id));
  catalog.deleteSale(s.id);
  const undone = catalog.saleSummary();
  assert.equal(undone.today.orders, before.today.orders);
});
