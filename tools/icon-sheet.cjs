const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 400, height: 300 });
  await win.loadURL('data:text/html,<!doctype html><body></body>');
  const b64 = fs.readFileSync(path.join(__dirname, '..', 'build', 'app-icon.png')).toString('base64');
  const out = await win.webContents.executeJavaScript(`(async () => {
    const img = new Image();
    img.src = 'data:image/png;base64,${b64}';
    await img.decode();
    const sizes = [16, 32, 48, 64, 128, 256];
    const padX = 28, gap = 40;
    const W = sizes.reduce((s, v) => s + v + gap, padX) + padX;
    const H = 256 + 130 + 96;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, W, H / 2);
    g.fillStyle = '#0b0d12'; g.fillRect(0, H / 2, W, H / 2);
    g.font = '13px -apple-system'; g.fillStyle = '#888';
    let x = padX;
    for (const s of sizes) {
      const y0 = H / 4 - s / 2;
      const y1 = H * 0.75 - s / 2;
      g.drawImage(img, x, y0, s, s);
      g.drawImage(img, x, y1, s, s);
      g.fillStyle = '#888'; g.fillText(s + 'px', x, y0 - s / 2 - 10);
      x += s + gap;
    }
    return c.toDataURL('image/png');
  })()`);
  fs.writeFileSync('/tmp/icon-sheet.png', Buffer.from(out.split(',')[1], 'base64'));
  console.log('ok', '/tmp/icon-sheet.png');
  win.destroy();
  app.quit();
});
