'use strict';

/**
 * 演示数据：一套能跑通报价链路的票源
 * 用法：ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron tools/seed-demo.js
 */

const catalog = require('../src/catalog');
const db = require('../src/db');

db.migrate();

const ev = catalog.saveEvent({
  name: '周杰伦嘉年华世界巡回演唱会',
  artist: '周杰伦',
  tour: '嘉年华',
  aliases: ['周董', '杰伦', 'Jay', '周杰伦演唱会'],
});

const sh = catalog.saveSession({
  event_id: ev.id, city: '上海', venue: '梅赛德斯奔驰文化中心',
  date: '2026-12-20', time: '19:30', aliases: ['上海站', '上海场'],
});
const cs = catalog.saveSession({
  event_id: ev.id, city: '长沙', venue: '贺龙体育场',
  date: '2026-12-27', time: '19:30', aliases: ['长沙站'],
});

const tiers = [
  [sh.id, '内场VIP1280', 1280, 1180, '内场', '连座', 6, ['内场', '1280', 'VIP']],
  [sh.id, '看台A区780', 780, 700, '看台', '连座', 12, ['看台', '780', 'A区']],
  [sh.id, '看台C区580', 580, 520, '看台', '单座', 4, ['580', 'C区']],
  [cs.id, '内场1280', 1280, 1150, '内场', '连座', 8, ['内场', '1280']],
  [cs.id, '看台880', 880, 800, '看台', '连座', 20, ['看台', '880']],
];

const ids = {};
for (const [sid, name, face, low, area, seat, stock, alias] of tiers) {
  const t = catalog.saveTier({
    session_id: sid, name, face, price_low: low, area, seat_type: seat,
    stock_total: stock, aliases: alias,
  });
  ids[name] = t.id;
}

// 一个号一场一条引流链接（链接挂场次，不挂票档）
const accs = ['acc_001', 'acc_002', 'acc_003'];
let n = 0;
for (const [sid, city] of [[sh.id, '上海'], [cs.id, '长沙']]) {
  for (const acc of accs.slice(0, 2)) {
    catalog.saveListing({
      session_id: sid, account_id: acc,
      item_id: `item_${1001 + n}`,
      title: `【低价】周杰伦演唱会门票 ${city}站`,
      list_price: 99,
    });
    n++;
  }
}

// 一条待办
catalog.addTodo({
  kind: 'reprice', priority: 80,
  title: '把「看台A区780」链接价从 99 改成 700',
  body: '客户已谈定 700 成交，链接价需同步，否则客户会截图对比。',
  listing_id: '',
  payload: { from: 99, to: 700 },
});

// 两次大盘采样（模拟历史，便于看趋势）
const base = [980, 1020, 1150, 1250, 1400, 900, 1100];
catalog.saveMarketSample({
  keyword: '周杰伦 上海',
  items: base.map((p, i) => ({ id: `p${i}`, price: p, want: i * 2, title: `周杰伦上海站 内场票 ${i}` })),
  selfItemIds: ['item_1001'],
});

catalog.invalidate();
console.log('演示数据已写入');
console.log(catalog.pulse().stats);
