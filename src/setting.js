'use strict';

/**
 * 设置项（存 SQLite 的 setting 表，首次读取时给默认值）
 *
 * AI 人设与"家常钩子"在这里可改，不用改代码。
 */

const db = require('./db');

const DEFAULTS = {
  // ── AI ──────────────────────────────────────────────
  'ai.enabled': true,
  // AI 客服总闸：人不在的时候在聚合聊天页打开，手机端的中继才会让 AI 接管
  'ai.auto': false,
  // 网页版：Electron 主进程里起 HTTP，把工作台原样搬到浏览器
  'web.enabled': false,
  'web.port': 7788,
  'web.bind': 'lan',        // lan = 0.0.0.0（局域网可访问）/ local = 只有本机
  'web.token': '',          // 空 = 首次开启时自动生成
  'ai.model': 'deepseek-chat',
  'ai.baseUrl': 'https://api.deepseek.com',
  'ai.apiKey': '',
  'ai.temperature': 0.6,
  'ai.maxTokens': 400,

  // 人设：口语、短句、不端着
  'ai.persona':
    '你是闲鱼上一名做了六年演唱会票务的客服，上海人，说话快、口语、短句，不用书面语，不用感叹号堆叠，不热情过头。' +
    '你手上这场演出的票是真的，价格报得实在。你从不吹"内部渠道""百分百有票"。',

  // 报价话术模板：{tier} {price} {time} 由系统填充
  'ai.quoteTemplate':
    '在的，{session}的{tier}，{price}一张，还有现货。\n{qtyHint}',

  // 家常钩子：报价后挑一句问，问完不催单
  'ai.chatHooks': JSON.stringify([
    '您是一个人去看，还是和家人朋友一起？我按人数给您留。',
    '您是自己看还是帮朋友带票？连座的话我提前给您备注。',
    '您是本地看还是坐高铁过来？赶时间的我给您挑晚上那档。',
    '您之前看过的场次多吗？喜欢内场靠前还是看台看得全？',
    '几个人一起？两三个人我给您留连座。',
  ]),

  // 追问钩子：客户没说清楚场次时问
  'ai.clarifyHooks': JSON.stringify([
    '您说的是哪个城市哪天的？我这边好几场，怕给您报错。',
    '具体看哪一场？上海 12.20 还是长沙那场？',
  ]),

  // 红线：命中即转人工，绝不由 AI 发出去
  'ai.redline': JSON.stringify([
    '内部票', '渠道票', '黄牛', '倒票', '刷单', '加微信', '加我微信', '私聊微信',
    '保证有票', '百分百', '一定到场', '先付款再说',
  ]),

  // 三档决策：intent → auto（自动发） / draft（出草稿） / handoff（转人工）
  'ai.tiers': JSON.stringify({
    greet: 'auto',
    stock: 'auto',
    quote: 'auto',
    chat: 'auto',
    bargain: 'draft',
    ship: 'draft',
    aftersale: 'handoff',
    complaint: 'handoff',
    unknown: 'draft',
  }),

  'ai.autoDelayMs': 2500,     // 自动发送前的缓冲，给人工拦截留窗口
  'ai.quietMinutes': 12,      // 同一会话多久内不重复自动回复

  // ── 采集 ────────────────────────────────────────────
  'market.enabled': true,
  'market.sliceGapMs': 12000,     // 切片间隔（会加随机抖动）
  'market.maxSlicesPerHour': 6,
  'market.inherminute': 6,
  'market.dailyHours': '9,13,19',
  'market.excludeSelf': true,

  // ── 待办推送 ────────────────────────────────────────
  'todo.notifyWecom': '',

  // ── 更新 ────────────────────────────────────────────
  'update.feedUrl': 'https://github.com/wmhbcy8/Stars-goofish', // 仓库地址 → 读它的 Releases；也可以填静态服务器根地址
  'update.channel': 'stable',    // stable | beta
  'update.autoCheck': true,
  'update.autoDownload': false,
  'update.lastCheckAt': 0,

  // ── 手机中继 ────────────────────────────────────────
  'relay.enabled': false,
  'relay.url': '',               // wss://xxx.com/agent
  'relay.token': '',
  'relay.pushWecom': '',         // 企业微信群机器人 key
  'relay.pushOn': JSON.stringify({ draft: true, handoff: true, relogin: true, reprice: true }),
};

function get(key, def = null) {
  const row = db.db.prepare('SELECT value FROM setting WHERE key=?').get(key);
  if (row) return coerce(row.value, def);
  const d = DEFAULTS[key];
  return d === undefined ? def : coerce(d, def);
}

function coerce(v, hint) {
  if (typeof v !== 'string') return v;
  // 布尔 / 数字 / JSON 自动识别，前端拿到的是原生类型
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (v !== '' && !isNaN(Number(v)) && String(Number(v)) === v) return Number(v);
  if ((v.startsWith('{') && v.endsWith('}')) || (v.startsWith('[') && v.endsWith(']'))) {
    try { return JSON.parse(v); } catch (_) { /* keep string */ }
  }
  return v;
}

function set(key, value) {
  const v = typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value);
  db.db.prepare(`INSERT INTO setting(key,value,updated_at) VALUES(?,?,?)
                 ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`)
    .run(key, v, Date.now());
  return true;
}

function all() {
  const out = {};
  for (const [k, v] of Object.entries(DEFAULTS)) out[k] = coerce(v);
  for (const row of db.db.prepare('SELECT key,value FROM setting').all()) out[row.key] = coerce(row.value);
  return out;
}

function reset(key) {
  if (key) db.db.prepare('DELETE FROM setting WHERE key=?').run(key);
  else db.db.prepare('DELETE FROM setting').run();
  return true;
}

module.exports = { get, set, all, reset, DEFAULTS };
