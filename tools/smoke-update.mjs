'use strict';

/**
 * 更新链路冒烟
 *
 * 起一个本地静态服务器模拟 CDN，让桌面端真的去检查、下载、校验。
 * 不执行安装（apply 会退出程序），只验证到 ready。
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const PORT = Number(process.env.FEED_PORT || 8098);
const DIR = path.join(os.tmpdir(), 'xdesk-feed');

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function cdp() {
  const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
  const page = targets.find(t => (t.url || '').includes('ui/index.html'));
  if (!page) throw new Error('找不到界面窗口');
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    let id = 0;
    const pending = new Map();
    ws.onopen = () => resolve({
      eval: (expr) => new Promise((res, rej) => {
        const mid = ++id;
        pending.set(mid, { res, rej });
        ws.send(JSON.stringify({ id: mid, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
      }),
      close: () => ws.close(),
    });
    ws.onerror = () => reject(new Error('CDP 连接失败'));
    ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const { res, rej } = pending.get(m.id);
        pending.delete(m.id);
        m.error ? rej(new Error(m.error.message)) : res(m.result?.result?.value);
      }
    };
  });
}

(async () => {
  let bad = 0;
  const check = (ok, label, extra = '') => { if (!ok) bad++; console.log(`${ok ? '✓' : '✗'} ${label}${extra ? '  ' + extra : ''}`); };

  // 造一个假的安装包 + 清单
  fs.mkdirSync(DIR, { recursive: true });
  const pkgName = '闲鱼票务台-Setup-9.9.9.exe';
  const pkg = Buffer.from('fake installer payload '.repeat(4000));
  fs.writeFileSync(path.join(DIR, pkgName), pkg);
  const sha512 = crypto.createHash('sha512').update(pkg).digest('base64');

  const manifest = {
    version: '9.9.9',
    notes: '冒烟测试版本',
    url: `http://127.0.0.1:${PORT}/${encodeURIComponent(pkgName)}`,
    sha512,
    size: pkg.length,
    minVersion: '0.0.1',
    pubDate: new Date().toISOString(),
  };
  const writeManifest = m => fs.writeFileSync(path.join(DIR, 'latest.json'), JSON.stringify(m));

  // 目录顺序：<platform>/<channel>/latest.json 优先
  fs.mkdirSync(path.join(DIR, 'win32', 'stable'), { recursive: true });
  writeManifest(manifest);
  fs.copyFileSync(path.join(DIR, 'latest.json'), path.join(DIR, 'win32', 'stable', 'latest.json'));
  fs.mkdirSync(path.join(DIR, 'darwin', 'stable'), { recursive: true });
  fs.copyFileSync(path.join(DIR, 'latest.json'), path.join(DIR, 'darwin', 'stable', 'latest.json'));

  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = path.join(DIR, p);
    if (!file.startsWith(DIR) || !fs.existsSync(file)) { res.writeHead(404); return res.end('no'); }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });
  await new Promise(r => server.listen(PORT, r));
  console.log(`模拟 CDN: http://127.0.0.1:${PORT}`);

  const c = await cdp();

  // 1. 检查更新
  await c.eval(`(async () => window.ticket.saveSettings({
    'update.feedUrl': 'http://127.0.0.1:${PORT}',
    'update.channel': 'stable'
  }))()`);
  let st = JSON.parse(await c.eval(`(async () => JSON.stringify(await window.ticket.updateCheck()))()`));
  check(st.phase === 'available', '检查到新版本', `current=${st.current} latest=${st.latest}`);
  check(st.latest === '9.9.9', '版本号正确');
  check(st.notes === '冒烟测试版本', '更新说明正确');

  // 2. 下载并校验
  st = JSON.parse(await c.eval(`(async () => JSON.stringify(await window.ticket.updateDownload(${JSON.stringify(manifest.url)})))()`));
  check(st.phase === 'ready', '下载完成', st.message || '');
  check(!!st.file && fs.existsSync(st.file), '安装包已落盘', st.file || '');
  if (st.file && fs.existsSync(st.file)) {
    const got = fs.readFileSync(st.file);
    check(got.length === pkg.length, '文件大小一致', `${got.length} bytes`);
  }

  // 3. 清单地址不对时给出可读错误
  await c.eval(`(async () => window.ticket.saveSettings({ 'update.feedUrl': 'http://127.0.0.1:1/none' }))()`);
  st = JSON.parse(await c.eval(`(async () => JSON.stringify(await window.ticket.updateCheck()))()`));
  check(st.phase === 'error', '服务器不可达时报错而不是卡住', (st.message || '').slice(0, 60));

  // 4. 恢复成已是最新
  await c.eval(`(async () => window.ticket.saveSettings({ 'update.feedUrl': 'http://127.0.0.1:${PORT}' }))()`);
  writeManifest({ ...manifest, version: st.current || '0.0.1' });
  fs.writeFileSync(path.join(DIR, 'win32', 'stable', 'latest.json'), JSON.stringify({ ...manifest, version: '0.0.1' }));
  fs.writeFileSync(path.join(DIR, 'darwin', 'stable', 'latest.json'), JSON.stringify({ ...manifest, version: '0.0.1' }));
  st = JSON.parse(await c.eval(`(async () => JSON.stringify(await window.ticket.updateCheck()))()`));
  check(st.phase === 'uptodate', '已最新时提示正确', st.message || '');

  c.close();
  server.close();
  console.log(bad ? `\n有 ${bad} 项失败` : '\n更新链路全部通过');
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error('冒烟失败：', e.message); process.exit(1); });
