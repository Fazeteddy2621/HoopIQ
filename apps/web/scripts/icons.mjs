// Renders PWA / Apple touch icons from the SVG mark using the local Chromium.
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const pub = fileURLToPath(new URL('../public/', import.meta.url));
const mark = readFileSync(pub + 'logo-mark.svg', 'utf8');
const targets = [
  { file: 'icon-192.png', size: 192, pad: 0.12, radius: 0.22 },
  { file: 'icon-512.png', size: 512, pad: 0.12, radius: 0.22 },
  { file: 'icon-maskable-512.png', size: 512, pad: 0.2, radius: 0 },
  { file: 'apple-touch-icon.png', size: 180, pad: 0.13, radius: 0 },
];
const browser = await chromium.launch();
const page = await browser.newPage();
for (const t of targets) {
  const inner = Math.round(t.size * (1 - t.pad * 2));
  const h = Math.round(inner * 595 / 1040);
  await page.setViewportSize({ width: t.size, height: t.size });
  await page.setContent(`<html><body style="margin:0;background:transparent">
    <div style="width:${t.size}px;height:${t.size}px;background:#0B0B0E;border-radius:${t.radius * t.size}px;display:grid;place-items:center">
      <div style="width:${inner}px;height:${h}px">${mark.replace('<svg ', '<svg width="100%" height="100%" ')}</div>
    </div></body></html>`);
  await page.screenshot({ path: pub + t.file, omitBackground: true });
}
await browser.close();
console.log('icons written');
