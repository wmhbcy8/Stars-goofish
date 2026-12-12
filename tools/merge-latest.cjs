#!/usr/bin/env node
/**
 * 把同一次 CI 里多次打包产生的 latest-mac.yml 合成一份。
 *
 * 背景：mac-arm64 和 mac-x64 是一前一后在同一台机器上打的，两次 electron-builder
 * 都会往 release/ 写 latest-mac.yml，后一次直接盖掉前一次。结果 Release 里那份
 * latest-mac.yml 只剩一种芯的 dmg，另一种芯的机器就取不到 sha512（不影响下载，
 * 但少了校验）。打包脚本会把每次的 yml 快照到 release/.yml-<name>/<target>/，
 * 这里读回来合并。
 *
 * 用法：
 *   node tools/merge-latest.cjs mac release           # 合成 release/latest-mac.yml
 *   node tools/merge-latest.cjs win release           # 合成 release/latest.yml
 */
'use strict';

const fs = require('fs');
const path = require('path');

/** 解析 electron-builder 的 latest*.yml（只认 files: 那一段，够用了） */
function parseYml(text) {
  const out = { version: '', releaseDate: '', files: [] };
  let inFiles = false;
  let cur = null;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '');
    if (/^files:\s*$/.test(line)) { inFiles = true; continue; }
    if (inFiles && /^\S/.test(line)) inFiles = false;
    if (!inFiles) {
      const v = line.match(/^version:\s*(.+?)\s*$/);
      if (v) out.version = v[1].replace(/^['"]|['"]$/g, '');
      const d = line.match(/^releaseDate:\s*(.+?)\s*$/);
      if (d) out.releaseDate = d[1].replace(/^['"]|['"]$/g, '');
      continue;
    }
    const url = line.match(/^\s*-\s*url:\s*(.+?)\s*$/);
    if (url) {
      cur = { url: url[1].replace(/^['"]|['"]$/g, '') };
      out.files.push(cur);
      continue;
    }
    if (!cur) continue;
    const sha = line.match(/^\s*sha512:\s*(\S+)/);
    if (sha) cur.sha512 = sha[1];
    const size = line.match(/^\s*size:\s*(\d+)/);
    if (size) cur.size = Number(size[1]);
  }
  out.files = out.files.filter((f) => f.url && f.sha512 && f.size);
  return out;
}

/** 合并多份 yml：按 url 去重，arm64 排前面，版本/日期取最大的那个 */
function mergeYml(texts) {
  const parsed = (texts || []).map(parseYml).filter((p) => p.files.length);
  if (!parsed.length) return '';
  const version = parsed.map((p) => p.version).filter(Boolean).sort((a, b) => cmp(a, b)).pop() || '';
  const releaseDate = parsed.map((p) => p.releaseDate).filter(Boolean).sort().pop() || '';
  const seen = new Map();
  for (const p of parsed) for (const f of p.files) if (!seen.has(f.url)) seen.set(f.url, f);
  const files = [...seen.values()].sort((a, b) => rank(a.url) - rank(b.url) || a.url.localeCompare(b.url));
  const first = files[0];
  const lines = [`version: ${version}`, 'files:'];
  for (const f of files) {
    lines.push(`  - url: ${f.url}`);
    lines.push(`    sha512: ${f.sha512}`);
    lines.push(`    size: ${f.size}`);
  }
  lines.push(`path: ${first.url}`);
  lines.push(`sha512: ${first.sha512}`);
  if (releaseDate) lines.push(`releaseDate: '${releaseDate}'`);
  return `${lines.join('\n')}\n`;
}

function rank(url) {
  if (/arm64/i.test(url)) return 0;
  if (/x64|x86_64/i.test(url)) return 1;
  return 2;
}

function cmp(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

function main(argv) {
  const [name, dir = 'release'] = argv;
  if (!name) {
    console.error('用法：node tools/merge-latest.cjs <mac|win> [release 目录]');
    return 2;
  }
  const snap = path.join(dir, `.yml-${name}`);
  if (!fs.existsSync(snap)) {
    console.log(`· 没有 ${snap}，不用合并`);
    return 0;
  }
  const texts = [];
  for (const sub of fs.readdirSync(snap).sort()) {
    const full = path.join(snap, sub);
    if (!fs.statSync(full).isDirectory()) continue;
    for (const f of fs.readdirSync(full)) {
      if (!/^latest(-mac)?\.yml$/.test(f)) continue;
      texts.push(fs.readFileSync(path.join(full, f), 'utf8'));
    }
  }
  const out = mergeYml(texts);
  if (!out) {
    console.error(`::error::${snap} 里没有可用的 latest*.yml`);
    return 1;
  }
  const target = path.join(dir, name === 'win' ? 'latest.yml' : 'latest-mac.yml');
  fs.writeFileSync(target, out);
  console.log(`· ${target}`);
  console.log(out);
  return 0;
}

module.exports = { parseYml, mergeYml };

if (require.main === module) process.exit(main(process.argv.slice(2)));
