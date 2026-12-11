// Renders build/logo-mark.svg (the TalkBini mascot) into build/icon.png,
// a 512x512 transparent PNG used by electron-builder for the .exe and shortcuts.
// Run: npm run icon   (uses Electron's own renderer, no image libraries needed)
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const SIZE = 512;
const svgPath = path.join(__dirname, '..', 'build', 'logo-mark.svg');
const outPath = path.join(__dirname, '..', 'build', 'icon.png');

app.whenReady().then(async () => {
  // Give the SVG an explicit large size (viewBox is 120x112) so it rasterizes sharp and undistorted.
  const svg = fs.readFileSync(svgPath, 'utf8').replace('<svg ', '<svg width="1200" height="1120" ');
  const win = new BrowserWindow({ show: false, width: 100, height: 100 });
  await win.loadURL('data:text/html,<html><body></body></html>');
  const dataUrl = await win.webContents.executeJavaScript(`
    new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const S = ${SIZE}, pad = S * 0.04;
        const c = document.createElement('canvas');
        c.width = c.height = S;
        const ctx = c.getContext('2d');
        // fit the (wider than tall) mascot inside the square, centered
        const scale = Math.min((S - 2 * pad) / img.width, (S - 2 * pad) / img.height);
        const w = img.width * scale, h = img.height * scale;
        ctx.drawImage(img, (S - w) / 2, (S - h) / 2, w, h);
        resolve(c.toDataURL('image/png'));
      };
      img.onerror = () => reject(new Error('SVG failed to load'));
      img.src = 'data:image/svg+xml;base64,' + ${JSON.stringify(Buffer.from(svg).toString('base64'))};    })
  `);
  fs.writeFileSync(outPath, Buffer.from(dataUrl.split(',')[1], 'base64'));
  console.log('✓ wrote', outPath);
  app.quit();
}).catch((e) => { console.error('✗ make-icon:', e.message); app.exit(1); });
