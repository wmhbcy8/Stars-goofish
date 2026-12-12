'use strict';

/**
 * 更新检查与安装
 *
 * 约束（用户确认）：不买 macOS 开发者签名。于是两个平台走两条路：
 *   Windows → NSIS 安装包 + 静默参数 /S，装完自动重启（无感）
 *   macOS   → 只能"检查 → 提示 → 打开下载页"，用户手动拖进应用程序
 *
 * 不依赖 electron，所有副作用通过参数注入，方便单测。
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

/* ── 版本比较 ─────────────────────────────────────── */

function parseVer(v) {
  const m = String(v || '').match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/);
  if (!m) return null;
  return { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] || '' };
}

/** >0 表示 a 比 b 新 */
function compareVer(a, b) {
  const A = parseVer(a);
  const B = parseVer(b);
  if (!A || !B) return 0;
  for (const k of ['major', 'minor', 'patch']) {
    if (A[k] !== B[k]) return A[k] - B[k];
  }
  if (A.pre === B.pre) return 0;
  if (!A.pre) return 1;   // 正式版 > 预发布
  if (!B.pre) return -1;
  return A.pre > B.pre ? 1 : -1;
}

/* ── 清单 ─────────────────────────────────────────── */

function normalizeManifest(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const version = String(raw.version || '').replace(/^v/, '');
  if (!parseVer(version)) return null;
  const url = String(raw.url || raw.downloadUrl || '').trim();
  return {
    version,
    notes: String(raw.notes || raw.releaseNotes || ''),
    url,
    sha512: String(raw.sha512 || ''),
    size: Number(raw.size) || 0,
    minVersion: String(raw.minVersion || '0.0.0'),
    pubDate: String(raw.pubDate || ''),
    channel: String(raw.channel || 'stable'),
  };
}

/**
 * 检查更新
 * @param {object} p
 * @param {string} p.feedUrl   静态服务器根地址，例如 https://cdn.example.com/xianyu
 * @param {string} p.platform  'darwin' | 'win32'
 * @param {string} p.current   当前版本
 * @param {string} [p.channel] stable | beta
 * @param {function} [p.fetchImpl]
 */
async function check({ feedUrl, platform, current, channel = 'stable', fetchImpl = fetch }) {
  const base = String(feedUrl || '').replace(/\/+$/, '');
  if (!base) return { ok: false, reason: '未配置更新服务器地址' };

  const candidates = [
    `${base}/${platform}/${channel}/latest.json`,
    `${base}/${platform}/latest.json`,
    `${base}/latest.json`,
  ];

  let lastErr = '';
  for (const url of candidates) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 8000);
      const res = await fetchImpl(url, { signal: ctrl.signal, headers: { 'cache-control': 'no-cache' } })
        .finally(() => clearTimeout(t));
      if (!res.ok) { lastErr = `${url} → HTTP ${res.status}`; continue; }
      const raw = await res.json();
      const m = normalizeManifest(raw);
      if (!m) { lastErr = `${url} → 清单格式不对`; continue; }

      const hasUpdate = compareVer(m.version, current) > 0;
      const forced = compareVer(current, m.minVersion) < 0;
      return {
        ok: true,
        current,
        latest: m.version,
        hasUpdate,
        forced,
        notes: m.notes,
        url: m.url || `${base}/${platform}/${channel}/${fileNameFor(platform, m.version)}`,
        sha512: m.sha512,
        size: m.size,
        pubDate: m.pubDate,
        source: url,
        reason: hasUpdate ? '' : '已是最新版本',
      };
    } catch (e) {
      lastErr = `${url} → ${e.message}`;
    }
  }
  return { ok: false, reason: lastErr || '检查失败' };
}

function fileNameFor(platform, version) {
  return platform === 'win32'
    ? `Stars-goofish-Setup-${version}.exe`
    : `Stars-goofish-${version}-${process.arch === 'arm64' ? 'arm64' : 'x64'}.dmg`;
}

/* ── 下载 ─────────────────────────────────────────── */

async function download({ url, dir, onProgress, fetchImpl = fetch }) {
  fs.mkdirSync(dir, { recursive: true });
  const name = decodeURIComponent(String(url).split('?')[0].split('/').pop() || 'update.bin');
  const file = path.join(dir, name);

  const ctrl = new AbortController();
  const res = await fetchImpl(url, { signal: ctrl.signal });
  if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`);

  const total = Number(res.headers.get('content-length')) || 0;
  const chunks = [];
  let got = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
    got += value.length;
    if (onProgress) onProgress(total ? got / total : 0, got, total);
  }
  const buf = Buffer.concat(chunks);
  fs.writeFileSync(file, buf);
  return { file, size: buf.length, sha512: crypto.createHash('sha512').update(buf).digest('base64') };
}

function verify(file, expectedSha512) {
  if (!expectedSha512) return { ok: true, skipped: true };
  const buf = fs.readFileSync(file);
  const got = crypto.createHash('sha512').update(buf).digest('base64');
  return { ok: got === expectedSha512, got, expected: expectedSha512 };
}

/* ── 安装 ─────────────────────────────────────────── */

/**
 * Windows: 直接跑 NSIS 静默安装，然后退出
 * macOS:   打开 dmg/文件夹，让用户手动拖（无签名无法自动替换）
 */
function apply({ file, platform, spawn, openPath, showItemInFolder, quit, log = console.log }) {
  if (platform === 'win32') {
    const child = spawn(file, ['/S'], { detached: true, stdio: 'ignore' });
    if (child && child.unref) child.unref();
    log('[update] 已启动静默安装，程序即将退出');
    setTimeout(() => quit && quit(), 1200);
    return { ok: true, mode: 'silent', hint: '安装完成后会重新启动' };
  }

  // macOS
  try { showItemInFolder && showItemInFolder(file); } catch (_) {}
  try { openPath && openPath(file); } catch (_) {}
  const appName = '闲鱼票务台.app';
  return {
    ok: true,
    mode: 'manual',
    hint:
      '已打开安装包。请把 app 拖进「应用程序」覆盖旧版本。\n' +
      `覆盖后如果提示"已损坏"，在终端执行：\n  xattr -cr /Applications/${appName}`,
  };
}

/* ── 状态机 ───────────────────────────────────────── */

function createManager({ current, platform, getSetting, downloadDir, hooks = {}, fetchImpl = fetch, log = console.log }) {
  const st = {
    phase: 'idle',      // idle | checking | uptodate | available | downloading | ready | error
    current,
    latest: '',
    notes: '',
    progress: 0,
    file: '',
    forced: false,
    message: '',
    checkedAt: 0,
  };

  async function runCheck() {
    st.phase = 'checking';
    st.message = '检查中…';
    const r = await check({
      feedUrl: getSetting('update.feedUrl', ''),
      platform,
      current,
      channel: getSetting('update.channel', 'stable'),
      fetchImpl,
    });
    st.checkedAt = Date.now();
    if (!r.ok) {
      st.phase = 'error';
      st.message = r.reason;
      return st;
    }
    st.latest = r.latest;
    st.notes = r.notes;
    st.forced = r.forced;
    st.phase = r.hasUpdate ? 'available' : 'uptodate';
    st.message = r.hasUpdate ? `发现新版本 ${r.latest}` : '已是最新版本';
    if (r.hasUpdate && getSetting('update.autoDownload', false)) {
      runDownload(r.url).catch(e => { st.phase = 'error'; st.message = e.message; });
    }
    return st;
  }

  async function runDownload(url) {
    st.phase = 'downloading';
    st.progress = 0;
    st.message = '下载中…';
    try {
      const out = await download({
        url,
        dir: downloadDir || path.join(os.tmpdir(), 'xianyu-desk-update'),
        onProgress: p => { st.progress = p; },
        fetchImpl,
      });
      st.file = out.file;
      const v = verify(out.file, getSetting('update.lastSha512', ''));
      if (!v.ok) {
        st.phase = 'error';
        st.message = '安装包校验失败，已中止';
        return st;
      }
      st.phase = 'ready';
      st.message = '下载完成';
      return st;
    } catch (e) {
      st.phase = 'error';
      st.message = e.message;
      return st;
    }
  }

  function runApply() {
    if (!st.file) return { ok: false, reason: '还没有下载好的安装包' };
    const r = apply({
      file: st.file,
      platform,
      spawn: hooks.spawn,
      openPath: hooks.openPath,
      showItemInFolder: hooks.showItemInFolder,
      quit: hooks.quit,
      log,
    });
    st.message = r.hint;
    return r;
  }

  return { state: () => st, runCheck, runDownload, runApply };
}

module.exports = { compareVer, parseVer, normalizeManifest, check, download, verify, apply, createManager, fileNameFor };
