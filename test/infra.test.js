'use strict';

/**
 * 更新器 / 调度器 / 推送 的测试
 * 全部走注入，不联网、不起服务。
 */

const assert = require('node:assert');
const test = require('node:test');
const os = require('node:os');

const updater = require('../src/updater');
const rotator = require('../src/market-rotator');
const push = require('../src/push');

/* ─────────── 版本比较 ─────────── */

test('版本比较', () => {
  const { compareVer } = updater;
  assert.equal(compareVer('0.7.0', '0.6.0'), 1);
  assert.equal(compareVer('0.6.0', '0.6.0'), 0);
  assert.equal(compareVer('0.6.0', '0.6.1'), -1);
  assert.equal(compareVer('1.0.0', '0.9.9'), 1);
  assert.equal(compareVer('v1.2.3', '1.2.3'), 0);
  assert.equal(compareVer('1.0.0', '1.0.0-beta'), 1); // 正式版高于预发布
  assert.equal(compareVer('0.6', '0.6.0'), 0);
});

test('清单解析会拒绝坏数据', () => {
  const { normalizeManifest } = updater;
  assert.equal(normalizeManifest(null), null);
  assert.equal(normalizeManifest({ version: 'abc' }), null);
  const m = normalizeManifest({ version: 'v0.7.0', notes: 'n', url: 'u', minVersion: '0.6.0' });
  assert.equal(m.version, '0.7.0');
  assert.equal(m.minVersion, '0.6.0');
});

test('检查更新：发现新版本 + 强制更新判定', async () => {
  const fakeFetch = async (url) => ({
    ok: true,
    json: async () => ({ version: '0.7.0', url: `${url}#pkg`, minVersion: '0.6.5', notes: '修复' }),
  });
  const r = await updater.check({
    feedUrl: 'https://cdn.test/xianyu', platform: 'darwin', current: '0.6.0', fetchImpl: fakeFetch,
  });
  assert.equal(r.ok, true);
  assert.equal(r.hasUpdate, true);
  assert.equal(r.forced, true); // 0.6.0 < 0.6.5
  assert.equal(r.latest, '0.7.0');
});

test('检查更新：已是最新', async () => {
  const fakeFetch = async () => ({ ok: true, json: async () => ({ version: '0.6.0' }) });
  const r = await updater.check({ feedUrl: 'https://cdn.test', platform: 'win32', current: '0.6.0', fetchImpl: fakeFetch });
  assert.equal(r.hasUpdate, false);
});

test('检查更新：全部失败时给出明确原因', async () => {
  const fakeFetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
  const r = await updater.check({ feedUrl: 'https://cdn.test', platform: 'win32', current: '0.6.0', fetchImpl: fakeFetch });
  assert.equal(r.ok, false);
  assert.match(r.reason, /404/);
});

test('没配服务器地址直接拒绝，不发请求', async () => {
  let called = false;
  const r = await updater.check({ feedUrl: '', platform: 'win32', current: '0.6.0', fetchImpl: async () => { called = true; } });
  assert.equal(r.ok, false);
  assert.equal(called, false);
});

test('macOS 走手动安装，Windows 走静默', () => {
  let spawned = null;
  const win = updater.apply({
    file: 'setup.exe', platform: 'win32',
    spawn: (f, a) => { spawned = { f, a }; return { unref() {} }; },
    quit: () => {},
  });
  assert.equal(win.mode, 'silent');
  assert.deepEqual(spawned.a, ['/S']);

  const mac = updater.apply({ file: '/tmp/x.dmg', platform: 'darwin', openPath: () => {}, showItemInFolder: () => {} });
  assert.equal(mac.mode, 'manual');
  assert.match(mac.hint, /xattr -cr/); // 必须告诉用户 Gatekeeper 怎么处理
});

/* ─────────── 台账形状 ─────────── */

test('账号台账两种写法都能认（纯数组 / {accounts:[]}）', () => {
  const store = require('../src/store');
  const one = { id: 'a1', nick: '小号' };
  assert.deepEqual(store.normalizeAccounts([one]), [one]);
  assert.deepEqual(store.normalizeAccounts({ accounts: [one] }), [one]);
  assert.deepEqual(store.normalizeAccounts({ a1: one }), [one]); // 手改成的键值写法
  assert.equal(store.normalizeAccounts(null), null);
  assert.equal(store.normalizeAccounts({ foo: 1 }), null);
  // 关键回归：以前直接把对象塞进去，getAccount 会抛 accounts.find is not a function
  assert.equal(store.normalizeAccounts({ accounts: [one] }).find(x => x.id === 'a1').nick, '小号');
});

/* ─────────── 采集调度 ─────────── */

function mkRotator(over = {}) {
  const store = {};
  const saved = [];
  const settings = {
    'market.sliceGapMs': 5000,
    'market.maxSlicesPerHour': 2,
    'market.dailyHours': '0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23',
    'market.excludeSelf': true,
    ...(over.settings || {}),
  };
  const r = rotator.create({
    scan: over.scan || (async () => ({ items: [{ id: 'a', price: 1000 }, { id: 'mine', price: 1 }] })),
    saveSample: a => {
      saved.push(a);
      const prices = (a.items || []).map(x => x.price).sort((x, y) => x - y);
      return { raw_count: (a.items || []).length, self_cnt: (a.selfItemIds || []).length, p50: prices[Math.floor(prices.length / 2)] || 0 };
    },
    getSetting: (k, d) => (k in settings ? settings[k] : store[k] ?? d),
    setSetting: (k, v) => { store[k] = v; },
    listKeywords: over.keywords || (() => ['周杰伦 上海']),
    listSelfItemIds: () => ['mine'],
    log: () => {},
  });
  return { r, saved };
}

test('调度器：按关键词轮转切片，且剔除自己', async () => {
  const { r, saved } = mkRotator();
  const a = await r.runOnce();
  const b = await r.runOnce();
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.notEqual(a.slice, b.slice);           // 两片不同
  assert.equal(saved[0].keyword, '周杰伦 上海');
  assert.deepEqual(saved[0].selfItemIds, ['mine']); // 自己链接要剔除
});

test('调度器：本小时达到上限就停', async () => {
  const { r } = mkRotator({ settings: { 'market.maxSlicesPerHour': 2 } });
  await r.runOnce();
  await r.runOnce();
  const third = await r.runOnce();
  assert.equal(third.ok, false);
  assert.match(third.reason, /上限/);
});

test('调度器：没关键词时给出可读原因', async () => {
  const { r } = mkRotator({ keywords: () => [] });
  const res = await r.runOnce();
  assert.equal(res.ok, false);
  assert.match(res.reason, /关键词/);
});

test('调度器：scan 报错会被记录，不会把状态弄坏', async () => {
  const { r } = mkRotator({ scan: async () => ({ error: '登录失效' }) });
  const res = await r.runOnce();
  assert.equal(res.ok, false);
  assert.equal(r.status().lastError, '登录失效');
});

test('调度器：状态里能看出切片进度和今日片数', async () => {
  const { r } = mkRotator();
  await r.runOnce();
  const st = r.status();
  assert.equal(st.todaySlices, 1);
  assert.equal(st.keywords.length, 1);
  assert.equal(st.keywords[0].inCycle, 1);
  assert.equal(st.slicesPerKeyword, 6);
});

/* ─────────── 企微推送 ─────────── */

test('没配 key 就不发请求', async () => {
  let called = false;
  const r = await push.push({ webhookKey: '', fetchImpl: async () => { called = true; } });
  assert.equal(r.ok, false);
  assert.equal(called, false);
});

test('推送成功与失败都能分辨', async () => {
  const ok = await push.push({
    webhookKey: 'k', title: 't', body: 'b',
    fetchImpl: async () => ({ json: async () => ({ errcode: 0 }) }),
  });
  assert.equal(ok.ok, true);

  const bad = await push.push({
    webhookKey: 'k', title: 't',
    fetchImpl: async () => ({ json: async () => ({ errcode: 93000, errmsg: 'invalid webhook url' }) }),
  });
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /invalid/);
});

test('长文本会被截断，不会顶爆企微限制', () => {
  const long = '啊'.repeat(9000);
  const t = push.truncate(long, 300);
  assert.ok(t.length <= 301);
  assert.ok(t.endsWith('…'));
});
