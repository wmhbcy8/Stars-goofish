/* 图标生成器：一条命令从矢量出 .png / .icns / .ico
 *
 *   ./node_modules/.bin/electron tools/make-icons.cjs            # 出图
 *   ./node_modules/.bin/electron tools/make-icons.cjs --preview  # 顺手打一张字符画，终端里看构图
 *
 * 画的是「零点星辰」：午夜蓝的圆角方砖上，一个银色金属的「0」(竖椭圆环)，
 * 环在 1 点钟方向开一个缺口，一颗金色的四角星嵌在缺口里 —— 零点 + 星辰。
 * mac 版按苹果规范四周留 100px 透明边（824 的圆角砖），Windows 版满幅。
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const BUILD = path.join(__dirname, '..', 'build');
const DEG = Math.PI / 180;

/* 所有坐标都是砖块边长 b 的比例，这样 mac（留边）和 win（满幅）只是 b 不同 */
function geometry(pad) {
  const b = 1024 - pad * 2;
  const p = pad;
  const cx = p + b * 0.475;           // 环心
  const cy = p + b * 0.505;
  const rx = b * 0.185;
  const ry = b * 0.235;
  const sw = b * 0.082;
  const gap = 32 * DEG;               // 缺口半角
  const pt = (t) => [cx + rx * Math.cos(t), cy + ry * Math.sin(t)];
  const up = -45 * DEG;               // 缺口中心：1 点钟方向
  const sr = b * 0.072;
  const sx = cx + rx * Math.cos(up) * 1.02;   // 星心正好压在缺口里
  const sy = cy + ry * Math.sin(up) * 1.02;
  return {
    pad, b, cx, cy, rx, ry, sw, sr, sx, sy,
    arcA: pt(up + gap),               // 缺口下沿（顺时针起点）
    arcB: pt(up - gap),               // 缺口上沿
  };
}

/* 四角星：从顶点顺时针，控制点往中心收，形成内凹的星芒 */
function sparkle(cx, cy, r) {
  const k1 = 0.10 * r;
  const k2 = 0.28 * r;
  const n = (v) => Number(v.toFixed(2));
  return [
    `M${n(cx)},${n(cy - r)}`,
    `C${n(cx + k1)},${n(cy - k2)} ${n(cx + k2)},${n(cy - k1)} ${n(cx + r)},${n(cy)}`,
    `C${n(cx + k2)},${n(cy + k1)} ${n(cx + k1)},${n(cy + k2)} ${n(cx)},${n(cy + r)}`,
    `C${n(cx - k1)},${n(cy + k2)} ${n(cx - k2)},${n(cy + k1)} ${n(cx - r)},${n(cy)}`,
    `C${n(cx - k2)},${n(cy - k1)} ${n(cx - k1)},${n(cy - k2)} ${n(cx)},${n(cy - r)}`,
    'Z',
  ].join(' ');
}

function artwork(pad) {
  const g = geometry(pad);
  const { b, cx, cy, rx, ry, sw, sr, sx, sy } = g;
  const p = pad;
  const arc = `M${g.arcA[0].toFixed(1)},${g.arcA[1].toFixed(1)}` +
    `A${rx.toFixed(1)},${ry.toFixed(1)} 0 1 1 ${g.arcB[0].toFixed(1)},${g.arcB[1].toFixed(1)}`;
  const blur = (b * 0.05).toFixed(1);
  const plate = (b * 0.225).toFixed(1);
  const dot = (x, y, r, o) =>
    `<circle cx="${(p + b * x).toFixed(1)}" cy="${(p + b * y).toFixed(1)}" r="${(b * r).toFixed(2)}" fill="#dfe8ff" opacity="${o}"/>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
<defs>
  <linearGradient id="plate" x1="0.12" y1="0" x2="0.88" y2="1">
    <stop offset="0" stop-color="#22304e"/>
    <stop offset="0.55" stop-color="#141b2c"/>
    <stop offset="1" stop-color="#080a0f"/>
  </linearGradient>
  <radialGradient id="sheen" cx="0.5" cy="0" r="0.85">
    <stop offset="0" stop-color="#ffffff" stop-opacity="0.16"/>
    <stop offset="0.55" stop-color="#ffffff" stop-opacity="0.03"/>
    <stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
  </radialGradient>
  <linearGradient id="metal" x1="0.15" y1="0" x2="0.75" y2="1">
    <stop offset="0" stop-color="#ffffff"/>
    <stop offset="0.45" stop-color="#e8eef8"/>
    <stop offset="1" stop-color="#9fabbe"/>
  </linearGradient>
  <linearGradient id="gold" x1="0.2" y1="0" x2="0.75" y2="1">
    <stop offset="0" stop-color="#fff4d2"/>
    <stop offset="0.45" stop-color="#ffcd77"/>
    <stop offset="1" stop-color="#eb8a1f"/>
  </linearGradient>
  <filter id="starGlow" x="-80%" y="-80%" width="260%" height="260%">
    <feGaussianBlur stdDeviation="${(b * 0.03).toFixed(1)}"/>
  </filter>
  <filter id="ringShadow" x="-40%" y="-40%" width="180%" height="180%">
    <feGaussianBlur stdDeviation="${blur}"/>
  </filter>
</defs>

<rect x="${p}" y="${p}" width="${b}" height="${b}" rx="${plate}" fill="url(#plate)"/>
<rect x="${p}" y="${p}" width="${b}" height="${b}" rx="${plate}" fill="url(#sheen)"/>
<rect x="${(p + b * 0.004).toFixed(1)}" y="${(p + b * 0.004).toFixed(1)}" width="${(b * 0.992).toFixed(1)}" height="${(b * 0.992).toFixed(1)}"
      rx="${(b * 0.222).toFixed(1)}" fill="none" stroke="#ffffff" stroke-opacity="0.07" stroke-width="${(b * 0.004).toFixed(1)}"/>

${dot(0.30, 0.20, 0.006, 0.5)}
${dot(0.24, 0.34, 0.004, 0.38)}
${dot(0.72, 0.62, 0.005, 0.32)}
${dot(0.62, 0.82, 0.004, 0.3)}

<path d="${arc}" fill="none" stroke="#000000" stroke-opacity="0.45" stroke-width="${sw.toFixed(1)}"
      stroke-linecap="round" filter="url(#ringShadow)" transform="translate(0,${(b * 0.012).toFixed(1)})"/>
<path d="${arc}" fill="none" stroke="url(#metal)" stroke-width="${sw.toFixed(1)}" stroke-linecap="round"/>

<g filter="url(#starGlow)" opacity="0.55">
  <path d="${sparkle(sx, sy, sr * 1.04)}" fill="#ffb347"/>
</g>
<path d="${sparkle(sx, sy, sr)}" fill="url(#gold)"/>
<path d="${sparkle(sx + sr * 0.5, sy + sr * 0.62, sr * 0.17)}" fill="#ffe9bb" opacity="0.9"/>
<circle cx="${(sx - sr * 1.25).toFixed(1)}" cy="${(sy + sr * 1.0).toFixed(1)}" r="${(sr * 0.08).toFixed(1)}" fill="#ffd88a" opacity="0.8"/>
</svg>`;
}

const MAC_SIZES = [16, 32, 64, 128, 256, 512, 1024];
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

/* 在渲染进程里：光栅化 + 量包围盒 + 采样几个关键点 + 字符画，一次拿回来 */
const RENDER = `(async (svgSrc, sizes, probes, asciiW, asciiH) => {
  const img = new Image();
  img.src = 'data:image/svg+xml;base64,' + svgSrc;
  await img.decode();
  const out = {};
  for (const s of sizes) {
    const c = document.createElement('canvas');
    c.width = c.height = s;
    c.getContext('2d').drawImage(img, 0, 0, s, s);
    out[s] = c.toDataURL('image/png').split(',')[1];
  }
  const N = 1024;
  const big = document.createElement('canvas');
  big.width = big.height = N;
  const g = big.getContext('2d');
  g.drawImage(img, 0, 0, N, N);
  const d = g.getImageData(0, 0, N, N).data;
  let x0 = N, y0 = N, x1 = -1, y1 = -1;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    if (d[(y * N + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  const px = (x, y) => { const i = ((y | 0) * N + (x | 0)) * 4; return [d[i], d[i+1], d[i+2], d[i+3]]; };
  const c2 = document.createElement('canvas');
  c2.width = asciiW; c2.height = asciiH;
  c2.getContext('2d').drawImage(img, 0, 0, asciiW, asciiH);
  const a = c2.getContext('2d').getImageData(0, 0, asciiW, asciiH).data;
  const ramp = ' .:-=+*#%@';
  const lines = [];
  for (let y = 0; y < asciiH; y++) {
    let s = '';
    for (let x = 0; x < asciiW; x++) {
      const i = (y * asciiW + x) * 4;
      const lum = (0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2]) / 255;
      s += a[i + 3] < 38 ? ' ' : ramp[Math.min(9, Math.max(0, Math.round(lum * 9)))];
    }
    lines.push(s);
  }
  return { png: out, bbox: [x0, y0, x1, y1], samples: probes.map(([x, y]) => px(x, y)), ascii: lines.join('\\n') };
})`;

function ico(entries) {
  const head = Buffer.alloc(6);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(entries.length, 4);
  const dir = Buffer.alloc(16 * entries.length);
  let off = 6 + dir.length;
  entries.forEach((e, i) => {
    const o = i * 16;
    dir.writeUInt8(e.size >= 256 ? 0 : e.size, o + 0);
    dir.writeUInt8(e.size >= 256 ? 0 : e.size, o + 1);
    dir.writeUInt8(0, o + 2);
    dir.writeUInt8(0, o + 3);
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(e.png.length, o + 8);
    dir.writeUInt32LE(off, o + 12);
    off += e.png.length;
  });
  return Buffer.concat([head, dir, ...entries.map((e) => e.png)]);
}

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 400, height: 300 });
  await win.loadURL('data:text/html,<!doctype html><body></body>');

  const g = geometry(100);
  const probes = [
    ['环左侧', [g.cx - g.rx, g.cy]],
    ['环顶', [g.cx, g.cy - g.ry]],
    ['缺口下沿', [g.arcA[0], g.arcA[1]]],
    ['缺口上沿', [g.arcB[0], g.arcB[1]]],
    ['星心', [g.sx, g.sy]],
    ['环内空白', [g.cx, g.cy]],
    ['砖外', [6, 6]],
  ];

  const run = async (svg, sizes) => {
    const b64 = Buffer.from(svg, 'utf8').toString('base64');
    const r = await win.webContents.executeJavaScript(
      `${RENDER}(${JSON.stringify(b64)}, ${JSON.stringify(sizes)}, ${JSON.stringify(probes.map((p) => p[1]))}, 96, 48)`, true);
    return { png: Object.fromEntries(Object.entries(r.png).map(([k, v]) => [k, Buffer.from(v, 'base64')])), bbox: r.bbox, samples: r.samples, ascii: r.ascii };
  };

  const mac = await run(artwork(100), MAC_SIZES);
  const winArt = await run(artwork(0), ICO_SIZES);

  console.log('砖块留边 bbox:', mac.bbox.join(','), '(期望 100,100,923,923)');
  probes.forEach(([name], i) => console.log(`  ${name}:`, mac.samples[i].join(',')));
  if (process.argv.includes('--preview')) console.log(mac.ascii);

  fs.writeFileSync(path.join(BUILD, 'app-icon.svg'), artwork(100));
  fs.writeFileSync(path.join(BUILD, 'app-icon.png'), mac.png[1024]);
  fs.writeFileSync(path.join(BUILD, 'app-icon-raw.png'), mac.png[1024]);

  const icondir = path.join(BUILD, 'icon.iconset');
  fs.rmSync(icondir, { recursive: true, force: true });
  fs.mkdirSync(icondir, { recursive: true });
  const map = [
    ['icon_16x16.png', 16], ['icon_16x16@2x.png', 32], ['icon_32x32.png', 32], ['icon_32x32@2x.png', 64],
    ['icon_128x128.png', 128], ['icon_128x128@2x.png', 256], ['icon_256x256.png', 256], ['icon_256x256@2x.png', 512],
    ['icon_512x512.png', 512], ['icon_512x512@2x.png', 1024],
  ];
  for (const [name, size] of map) fs.writeFileSync(path.join(icondir, name), mac.png[size]);
  execFileSync('iconutil', ['-c', 'icns', icondir, '-o', path.join(BUILD, 'app-icon.icns')]);
  fs.writeFileSync(path.join(BUILD, 'app-icon.ico'), ico(ICO_SIZES.map((s) => ({ size: s, png: winArt.png[s] }))));

  for (const f of ['app-icon.icns', 'app-icon.ico', 'app-icon.png']) {
    console.log(f, (fs.statSync(path.join(BUILD, f)).size / 1024).toFixed(1) + 'K');
  }
  win.destroy();
  app.quit();
});
