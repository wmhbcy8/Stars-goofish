'use strict';

/**
 * 更新器：GitHub Releases 形态的更新源
 * 跑法同其它测试：ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron --test test/
 */

const assert = require('node:assert');
const test = require('node:test');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { githubTarget, pickAsset, ymlFile, checkGitHub, check, verify, createManager } = require('../src/updater');
const { mergeYml, parseYml } = require('../tools/merge-latest.cjs');

const LATEST_YML = `version: 0.15.0
files:
  - url: Stars-goofish-0.15.0-arm64.dmg
    sha512: AAA111
    size: 107964023
  - url: Stars-goofish-0.15.0-x64.dmg
    sha512: BBB222
    size: 112630147
path: Stars-goofish-0.15.0-arm64.dmg
sha512: AAA111
releaseDate: '2026-12-12T09:00:00.000Z'
`;

const RELEASE = {
  tag_name: 'v0.15.0',
  name: 'v0.15.0',
  body: '修好了两件事',
  published_at: '2026-12-12T09:00:00Z',
  assets: [
    { name: 'Stars-goofish-0.15.0-arm64.dmg', size: 100, browser_download_url: 'https://x/arm64.dmg' },
    { name: 'Stars-goofish-0.15.0-x64.dmg', size: 200, browser_download_url: 'https://x/x64.dmg' },
    { name: 'Stars-goofish-0.15.0-arm64.dmg.blockmap', size: 1, browser_download_url: 'https://x/a.blockmap' },
    { name: 'latest-mac.yml', size: 300, browser_download_url: 'https://x/latest-mac.yml' },
    { name: 'Stars-goofish-Setup-0.15.0.exe', size: 400, browser_download_url: 'https://x/setup.exe' },
  ],
};

/**
 * 按 URL 回假数据的 fetch
 * 注意顺序：先按"整条 URL 结尾"匹配（latest-mac.yml 这类文件名），再退化成包含匹配。
 * 不这么写的话，Releases 里那个 yml 的地址本身含 /releases/latest/，会被 API 那条路由抢走。
 */
function fakeFetch(routes) {
  return async (url) => {
    const u = String(url);
    const keys = Object.keys(routes);
    const key = keys.find((k) => u.endsWith(k)) || keys.find((k) => u.includes(k));
    if (!key) return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
    const r = routes[key];
    return {
      ok: true,
      status: 200,
      json: async () => r,
      text: async () => r,
    };
  };
}

test('githubTarget：认得全地址和 github: 简写，别的不认', () => {
  assert.deepStrictEqual(githubTarget('https://github.com/wmhbcy8/Stars-goofish'), { owner: 'wmhbcy8', repo: 'Stars-goofish' });
  assert.deepStrictEqual(githubTarget('https://github.com/wmhbcy8/Stars-goofish/'), { owner: 'wmhbcy8', repo: 'Stars-goofish' });
  assert.deepStrictEqual(githubTarget('github:wmhbcy8/Stars-goofish'), { owner: 'wmhbcy8', repo: 'Stars-goofish' });
  assert.strictEqual(githubTarget('https://cdn.example.com/xianyu'), null);
  assert.strictEqual(githubTarget(''), null);
  assert.strictEqual(githubTarget('https://github.com/wmhbcy8'), null);
});

test('pickAsset：按平台和芯片挑对包，不挑 blockmap', () => {
  const win = pickAsset(RELEASE.assets, 'win32');
  assert.strictEqual(win.name, 'Stars-goofish-Setup-0.15.0.exe');
  assert.strictEqual(pickAsset(RELEASE.assets, 'darwin', 'arm64').name, 'Stars-goofish-0.15.0-arm64.dmg');
  assert.strictEqual(pickAsset(RELEASE.assets, 'darwin', 'x64').name, 'Stars-goofish-0.15.0-x64.dmg');
  // 只有旧命名（不带芯片后缀）时也得能挑到
  const legacy = [{ name: 'Stars-goofish-0.15.0.dmg', browser_download_url: 'u' }];
  assert.strictEqual(pickAsset(legacy, 'darwin', 'x64').name, 'Stars-goofish-0.15.0.dmg');
  assert.strictEqual(pickAsset([], 'win32'), null);
});

test('ymlFile：从 latest.yml 里抠出对应文件的 sha512 和大小', () => {
  assert.deepStrictEqual(ymlFile(LATEST_YML, 'Stars-goofish-0.15.0-arm64.dmg'), {
    url: 'Stars-goofish-0.15.0-arm64.dmg',
    sha512: 'AAA111',
    size: 107964023,
  });
  assert.strictEqual(ymlFile(LATEST_YML, 'Stars-goofish-0.15.0-x64.dmg').sha512, 'BBB222');
  assert.strictEqual(ymlFile(LATEST_YML, '不存在.dmg'), null);
  assert.strictEqual(ymlFile('', 'x'), null);
});

test('checkGitHub：拿到版本、下载地址、sha512，并判断要不要更新', async () => {
  const fetchImpl = fakeFetch({ '/releases/latest': RELEASE, 'latest-mac.yml': LATEST_YML });
  const r = await checkGitHub({ owner: 'o', repo: 'r', platform: 'darwin', current: '0.14.0', arch: 'arm64', fetchImpl });

  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.latest, '0.15.0');
  assert.strictEqual(r.hasUpdate, true);
  assert.strictEqual(r.forced, false);
  assert.strictEqual(r.url, 'https://x/arm64.dmg');
  assert.strictEqual(r.sha512, 'AAA111');
  assert.strictEqual(r.size, 107964023);   // 用的是 yml 里的真实大小，不是 API 的示意值
  assert.strictEqual(r.notes, '修好了两件事');
});

test('checkGitHub：已经是最新版就不再提示更新', async () => {
  const fetchImpl = fakeFetch({ '/releases/latest': RELEASE, 'latest-mac.yml': LATEST_YML });
  const r = await checkGitHub({ owner: 'o', repo: 'r', platform: 'darwin', current: '0.15.0', arch: 'arm64', fetchImpl });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.hasUpdate, false);
  assert.strictEqual(r.reason, '已是最新版本');
});

test('checkGitHub：yml 拿不到也要能更新（只是没有校验值）', async () => {
  const fetchImpl = fakeFetch({ '/releases/latest': RELEASE });
  const r = await checkGitHub({ owner: 'o', repo: 'r', platform: 'darwin', current: '0.14.0', arch: 'arm64', fetchImpl });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.sha512, '');
  assert.ok(r.size > 0);
});

test('checkGitHub：仓库没发布过版本 / 没有对应平台的包', async () => {
  const none = await checkGitHub({ owner: 'o', repo: 'r', platform: 'darwin', current: '0.14.0', arch: 'arm64', fetchImpl: fakeFetch({}) });
  assert.strictEqual(none.ok, false);
  assert.match(none.reason, /没发布过版本/);

  const onlyWin = { ...RELEASE, assets: [RELEASE.assets[4]] };
  const r = await checkGitHub({ owner: 'o', repo: 'r', platform: 'darwin', current: '0.14.0', arch: 'arm64', fetchImpl: fakeFetch({ '/releases/latest': onlyWin }) });
  assert.strictEqual(r.ok, false);
  assert.match(r.reason, /Apple Silicon/);
});

test('check：feedUrl 是 GitHub 仓库就自动走 Releases，空的还是直接拒绝', async () => {
  const fetchImpl = fakeFetch({ '/releases/latest': RELEASE, 'latest-mac.yml': LATEST_YML });
  const r = await check({ feedUrl: 'https://github.com/wmhbcy8/Stars-goofish', platform: 'darwin', current: '0.14.0', fetchImpl });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.latest, '0.15.0');

  const empty = await check({ feedUrl: '', platform: 'darwin', current: '0.14.0', fetchImpl });
  assert.strictEqual(empty.ok, false);
  assert.match(empty.reason, /未配置/);
});

// CI 里两种芯是先后打的，latest-mac.yml 会被后一次盖掉，靠 merge-latest.cjs 合回来
const ARM_ONLY_YML = `version: 0.15.0
files:
  - url: Stars-goofish-0.15.0-arm64.dmg
    sha512: AAA111
    size: 107964023
path: Stars-goofish-0.15.0-arm64.dmg
sha512: AAA111
releaseDate: '2026-12-12T09:00:00.000Z'
`;

const X64_ONLY_YML = `version: 0.15.0
files:
  - url: Stars-goofish-0.15.0-x64.dmg
    sha512: BBB222
    size: 112630147
path: Stars-goofish-0.15.0-x64.dmg
sha512: BBB222
releaseDate: '2026-12-12T09:10:00.000Z'
`;

test('merge-latest：两种芯合成一份，arm64 排前面，path 指向第一条', () => {
  const out = mergeYml([X64_ONLY_YML, ARM_ONLY_YML]);
  assert.deepEqual(parseYml(out).files.map((f) => f.url), [
    'Stars-goofish-0.15.0-arm64.dmg',
    'Stars-goofish-0.15.0-x64.dmg',
  ]);
  assert.match(out, /^version: 0\.15\.0$/m);
  assert.match(out, /^path: Stars-goofish-0\.15\.0-arm64\.dmg$/m);
  // 合并后这份 yml 交给 ymlFile，两种芯都能查到 sha512
  assert.strictEqual(ymlFile(out, 'Stars-goofish-0.15.0-x64.dmg').sha512, 'BBB222');
  assert.strictEqual(ymlFile(out, 'Stars-goofish-0.15.0-arm64.dmg').size, 107964023);
});

test('merge-latest：同一个 url 只留一条，喂空数据不炸', () => {
  const out = mergeYml([ARM_ONLY_YML, ARM_ONLY_YML]);
  assert.strictEqual(parseYml(out).files.length, 1);
  assert.strictEqual(mergeYml([]), '');
  assert.strictEqual(mergeYml(['这不是 yml']), '');
});

test('checkGitHub：yml 抓不到时退回 API 的 sha256 digest', async () => {
  const sha = 'a'.repeat(64);
  const rel = { ...RELEASE, assets: RELEASE.assets.map((a) => ({ ...a })) };
  rel.assets[0].digest = `sha256:${sha}`;
  // 只挂 API 路由，yml 一律 404 —— 模拟 github.com 二级域名连不上
  const r = await checkGitHub({ owner: 'o', repo: 'r', platform: 'darwin', current: '0.14.0', fetchImpl: fakeFetch({ '/releases/latest': rel }) });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.sha512, '');
  assert.strictEqual(r.sha256, sha);
  assert.strictEqual(r.size, 100, 'yml 没拿到就用 asset.size');
});

test('verify：sha512(base64) / sha256(hex) 都能验，都没有就跳过', () => {
  const file = path.join(os.tmpdir(), `upd-verify-${process.pid}.bin`);
  fs.writeFileSync(file, 'hello');
  const s512 = crypto.createHash('sha512').update('hello').digest('base64');
  const s256 = crypto.createHash('sha256').update('hello').digest('hex');
  try {
    assert.strictEqual(verify(file, { sha512: s512 }).ok, true);
    assert.strictEqual(verify(file, s512).ok, true, '老调用方直接传字符串');
    assert.strictEqual(verify(file, { sha256: s256 }).ok, true);
    assert.strictEqual(verify(file, { sha256: 'b'.repeat(64) }).ok, false);
    assert.strictEqual(verify(file, { sha512: 'AAAA' }).ok, false);
    const skip = verify(file, '');
    assert.strictEqual(skip.ok, true);
    assert.strictEqual(skip.skipped, true);
  } finally {
    fs.unlinkSync(file);
  }
});

/** 造一个能喂给 download() 的流式响应 */
function fakeFileFetch(buf, digest) {
  const rel = {
    tag_name: 'v0.15.0',
    body: '修好了自动更新',
    assets: [{
      name: 'Stars-goofish-0.15.0-arm64.dmg',
      size: buf.length,
      browser_download_url: 'https://example.test/Stars-goofish-0.15.0-arm64.dmg',
      digest,
    }],
  };
  return async (url) => {
    const u = String(url);
    if (u.includes('/releases/latest')) {
      return { ok: true, status: 200, json: async () => rel, text: async () => JSON.stringify(rel) };
    }
    if (u.endsWith('.dmg')) {
      let off = 0;
      return {
        ok: true,
        status: 200,
        headers: { get: (k) => (String(k).toLowerCase() === 'content-length' ? String(buf.length) : null) },
        body: {
          getReader: () => ({
            read: async () => {
              if (off >= buf.length) return { done: true, value: undefined };
              const part = new Uint8Array(buf.subarray(off, off + 9));
              off += 9;
              return { done: false, value: part };
            },
          }),
        },
      };
    }
    return { ok: false, status: 404, text: async () => '' };
  };
}

test('createManager：check 记下下载地址，下载完按 sha256 校验，被改过就中止', async () => {
  const buf = Buffer.from('i-am-a-fake-installer');
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-mgr-'));
  const settings = { 'update.feedUrl': 'https://github.com/o/r', 'update.channel': 'stable' };
  const mk = (fetchImpl) => createManager({
    current: '0.14.0',
    platform: 'darwin',
    getSetting: (k, d) => (k in settings ? settings[k] : d),
    fetchImpl,
    downloadDir: dir,
    hooks: {},
    log: () => {},
  });
  try {
    const mgr = mk(fakeFileFetch(buf, `sha256:${sha256}`));
    const st = await mgr.runCheck();
    assert.strictEqual(st.phase, 'available');
    assert.strictEqual(st.latest, '0.15.0');
    assert.match(st.lastUrl, /\.dmg$/);
    const done = await mgr.runDownload(st.lastUrl);
    assert.strictEqual(done.phase, 'ready', done.message);
    assert.ok(fs.existsSync(done.file));

    const bad = mk(fakeFileFetch(buf, `sha256:${'c'.repeat(64)}`));
    await bad.runCheck();
    const err = await bad.runDownload('https://example.test/Stars-goofish-0.15.0-arm64.dmg');
    assert.strictEqual(err.phase, 'error');
    assert.match(err.message, /校验失败/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
