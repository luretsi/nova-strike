// Throwaway visual-verifier: loads each PNG in a headless page, counts pixels
// per color bucket (evidence for bubble/orb/flash/HUD claims). Not part of the
// shipped test suite — analysis for the Phase-3 report.
import { chromium } from 'playwright-core';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const files = process.argv.slice(2);

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();
await page.setContent('<canvas></canvas>');

for (const rel of files) {
  const buf = await readFile(path.join(ROOT, rel));
  const dataUrl = `data:image/png;base64,${buf.toString('base64')}`;
  const stats = await page.evaluate(async (url) => {
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const buckets = {
      cyan: 0,    // triple / player accents  g,b high, r low
      yellow: 0,  // rapid orb + HUD bar
      orange: 0,  // laser / enemy shots
      blue: 0,    // shield bubble + pips
      green: 0,   // repair
      magenta: 0, // nova
      bright: 0,  // white flash (all channels > 235)
    };
    let lumSum = 0, lumMax = 0;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      lumSum += lum; if (lum > lumMax) lumMax = lum;
      if (r > 235 && g > 235 && b > 235) { buckets.bright++; continue; }
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      if (mx < 60 || mx - mn < 40) continue; // dark/desaturated skip
      if (b > 150 && g > 120 && r < 120) buckets.cyan++;
      else if (r > 180 && g > 150 && b < 110) buckets.yellow++;
      else if (r > 180 && g > 80 && g < 170 && b < 90) buckets.orange++;
      else if (b > 150 && b > r + 30 && g < 150) buckets.blue++;
      else if (g > 150 && r < 130 && b < 150) buckets.green++;
      else if (r > 150 && b > 110 && g < 120) buckets.magenta++;
    }
    const px = d.length / 4;
    return { w: c.width, h: c.height, avgLum: (lumSum / px).toFixed(1), lumMax,
             ...Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, v])) };
  }, dataUrl);
  console.log(path.basename(path.dirname(rel)) + '/' + path.basename(rel), JSON.stringify(stats));
}
await browser.close();
