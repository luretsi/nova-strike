#!/usr/bin/env node
// ============================================================================
// test/_visibility-contrast.mjs — one-shot probe (NOT part of the suite)
// ----------------------------------------------------------------------------
// Visual half of the contrast check: takes a run's screenshot, projects every
// on-screen object from the nearest trace sample (using the sample's ACTUAL
// camera pose — no chase-camera model), and saves 120×120 px crops for
// inspection. The numeric half (contrast/brightFrac per type) is built into
// the runner now — see metrics.contrast in result.json.
//
// Usage: node test/_visibility-contrast.mjs [run-name] [screenshot-id]
//   default: playfeel-visibility vis-4
// Reads test-runs/<run-name>/trace.log + <id>.png.
// Writes crops to test-runs/<run-name>/crops-<shotId>/ and prints a table.
// ============================================================================

import { chromium } from 'playwright-core';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTraceLog, projectToScreen, nearestSample } from './metrics.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runName = process.argv[2] || 'playfeel-visibility';
const shotId = process.argv[3] || 'vis-4';
const runDir = path.join(ROOT, 'test-runs', runName);

const run = JSON.parse(readFileSync(path.join(runDir, 'result.json'), 'utf8'));
const shot = run.screenshots.find((s) => s.id === shotId);
if (!shot) { console.error(`screenshot "${shotId}" not in ${runName}`); process.exit(1); }
const pngPath = path.join(runDir, `${shotId}.png`);
const b64 = readFileSync(pngPath).toString('base64');

// --- gather on-screen objects from the nearest trace sample ---------------------
const trace = parseTraceLog(readFileSync(path.join(runDir, 'trace.log'), 'utf8'));
const sample = nearestSample(trace, shot.capturedAt ?? shot.t);
if (!sample || !sample.cam) { console.error('no trace sample with a camera pose'); process.exit(1); }
const targets = [];
for (const e of sample.enemies) {
  const pr = projectToScreen(sample.cam, e.x, e.y, e.z, 1280, 720);
  if (pr) targets.push({ label: `${e.type}-${e.id}`, ...pr });
}
for (let i = 0; i < sample.shots.enemy.length; i++) {
  const s = sample.shots.enemy[i];
  const pr = projectToScreen(sample.cam, s.x, s.y, s.z, 1280, 720);
  if (pr) targets.push({ label: `enemyShot-${i}`, ...pr });
}
for (let i = 0; i < Math.min(sample.shots.player.length, 6); i++) {
  const s = sample.shots.player[i];
  const pr = projectToScreen(sample.cam, s.x, s.y, s.z, 1280, 720);
  if (pr) targets.push({ label: `playerShot-${i}`, ...pr });
}
console.log(`sample t=${sample.t}ms (shot ${shotId} @ ${shot.capturedAt ?? shot.t}ms) — ${targets.length} on-screen objects projected`);

// --- crop + contrast via a page canvas ------------------------------------------
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const page = await browser.newPage();
await page.goto('about:blank');

const results = await page.evaluate(async ({ b64, targets }) => {
  const img = new Image();
  img.src = 'data:image/png;base64,' + b64;
  await img.decode();
  const W = img.width, H = img.height;
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);

  const lum = (d, i) => (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;

  const out = [];
  for (const t of targets) {
    const x0 = Math.max(0, Math.round(t.px - 60)), y0 = Math.max(0, Math.round(t.py - 60));
    const x1 = Math.min(W, x0 + 120), y1 = Math.min(H, y0 + 120);
    const { data } = ctx.getImageData(x0, y0, x1 - x0, y1 - y0);
    let sum = 0, max = 0, bright = 0;
    const n = data.length / 4;
    for (let i = 0; i < n; i++) {
      const L = lum(data, i * 4);
      sum += L; if (L > max) max = L; if (L > 0.35) bright++;
    }
    // background = ring of 4 patches around the crop
    let bgSum = 0, bgN = 0;
    for (const [bx, by] of [[x0 - 100, y0], [x1 + 10, y0], [x0, y0 - 100], [x0, y1 + 10]]) {
      if (bx < 0 || by < 0 || bx + 20 > W || by + 20 > H) continue;
      const bg = ctx.getImageData(bx, by, 20, 20).data;
      for (let i = 0; i < bg.length / 4; i++) { bgSum += lum(bg, i * 4); bgN++; }
    }
    const bg = bgN ? bgSum / bgN : 0;
    out.push({
      label: t.label, px: Math.round(t.px), py: Math.round(t.py), depth: Math.round(t.depth),
      mean: +(sum / n).toFixed(3), max: +max.toFixed(3), bg: +bg.toFixed(3),
      contrast: +(max - bg).toFixed(3), brightFrac: +(bright / n).toFixed(3),
    });
    // save the crop for inspection
    const c2 = document.createElement('canvas');
    c2.width = x1 - x0; c2.height = y1 - y0;
    c2.getContext('2d').drawImage(canvas, x0, y0, x1 - x0, y1 - y0, 0, 0, x1 - x0, y1 - y0);
    out[out.length - 1].crop = c2.toDataURL('image/png');
  }
  return out;
}, { b64, targets });
await browser.close();

const outDir = path.join(runDir, `crops-${shotId}`);
mkdirSync(outDir, { recursive: true });

console.log('\n  label            px,py      depth  mean   max    bg    contrast  brightPx');
for (const r of results) {
  writeFileSync(path.join(outDir, `${r.label}.png`), Buffer.from(r.crop.split(',')[1], 'base64'));
  console.log(
    `  ${r.label.padEnd(15)} ${String(r.px).padStart(4)},${String(r.py).padStart(3)}   ${String(r.depth).padStart(3)}m  `
    + `${r.mean.toFixed(2).padStart(5)}  ${r.max.toFixed(2).padStart(5)}  ${r.bg.toFixed(2).padStart(5)}  ${r.contrast.toFixed(2).padStart(8)}  ${r.brightFrac.toFixed(2).padStart(7)}`,
  );
}
console.log(`\ncrops → ${path.relative(ROOT, outDir)}/`);
