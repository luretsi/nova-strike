// ============================================================================
// test/_preview_check.mjs — one-off PRODUCTION-BUILD smoke check (T5.3)
// ----------------------------------------------------------------------------
// Self-contained: spawns `npm run preview -- --strictPort` (default :4173)
// itself, waits for readiness, and ALWAYS stops the preview server on exit
// (process-group SIGTERM → SIGKILL, SIGINT-safe). Set PREVIEW_URL to test an
// externally-managed server instead — that one is never started or stopped.
// Drives the built bundle through the full loop using ONLY public UI surfaces
// (no DEV handles exist in the build — the script asserts that too):
//   1. page loads, 0 console errors, no __novaStrike/__novaTest on window
//   2. menu visible; localStorage high score renders in the menu
//   3. Enter → playing (menu hidden, in-game HUD live)
//   4. idle until game over (cap 180 s) → Enter (after 0.5 s grace) → playing
//   5. screenshots + result.json → test-runs/_preview/
// Exit 0 = all checks pass.
// ============================================================================

import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'test-runs', '_preview');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const URL = process.env.PREVIEW_URL || 'http://localhost:4173';
const MANAGED = !process.env.PREVIEW_URL; // we own the preview server lifecycle
const PREVIEW_CMD = 'npm run preview -- --strictPort';

mkdirSync(OUT, { recursive: true });

const results = [];
const check = (id, pass, detail = '') => {
  results.push({ id, pass, detail });
  console.log(`  ${pass ? 'PASS' : 'FAIL'} — ${id}${detail ? ` (${detail})` : ''}`);
};

// --- preview server lifecycle (managed mode only) ---------------------------
let previewProc = null;
let previewLog = '';

const startPreview = async () => {
  previewProc = spawn('npm', ['run', 'preview', '--', '--strictPort'], {
    cwd: ROOT,
    detached: true, // own process group → we can kill the whole npm→vite tree
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  previewProc.stdout.on('data', (d) => { previewLog += d; });
  previewProc.stderr.on('data', (d) => { previewLog += d; });
  const t0 = Date.now();
  while (Date.now() - t0 < 30000) {
    if (previewProc.exitCode !== null) {
      throw new Error(`preview server exited early (code ${previewProc.exitCode}):\n${previewLog.slice(-1500)}`);
    }
    try {
      const res = await fetch(URL);
      if (res.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`preview server not ready at ${URL} within 30 s`);
};

const stopPreview = () => {
  if (!previewProc) return;
  const pid = previewProc.pid;
  try { process.kill(-pid, 'SIGTERM'); } catch { return; } // already gone
  setTimeout(() => {
    try { process.kill(-pid, 'SIGKILL'); } catch { /* already gone */ }
  }, 3000).unref();
};

process.on('SIGINT', () => { stopPreview(); process.exit(130); });

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const page = await context.newPage();

const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push(String(e)));

// State detection via HUD classes (the .hud-ingame box has zero height —
// all children are absolutely positioned — so geometry checks mislead).
const state = () =>
  page.evaluate(() => {
    const hud = document.querySelector('#hud');
    if (!hud) return 'no-hud';
    if (hud.classList.contains('is-playing')) return 'playing';
    if (!document.querySelector('#hud-gameover').classList.contains('hidden')) return 'gameover';
    if (!document.querySelector('#hud-menu').classList.contains('hidden')) return 'menu';
    return 'unknown';
  });

console.log(`\n=== production build check: ${URL} ===\n`);

const writeResult = (pass) => {
  const result = {
    timestamp: new Date().toISOString(),
    pass,
    url: URL,
    command: MANAGED ? PREVIEW_CMD : `PREVIEW_URL=${URL} (externally managed — not started/stopped by this script)`,
    consoleErrorCount: consoleErrors.length,
    consoleErrors: consoleErrors.slice(0, 10),
    checks: results.map((r) => ({ name: r.id, pass: r.pass, fail: !r.pass, detail: r.detail })),
  };
  writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(result, null, 2) + '\n');
};

let exitCode = 1;
try {
  if (MANAGED) {
    console.log(`starting preview server: ${PREVIEW_CMD}`);
    await startPreview();
  }

  await page.goto(URL, { waitUntil: 'load', timeout: 30000 });
  await page.waitForSelector('canvas', { timeout: 30000 });
  await page.waitForTimeout(1500);

  // 1. no DEV handles, no console errors so far
  const devHandles = await page.evaluate(
    () => ({ novaStrike: typeof window.__novaStrike, novaTest: typeof window.__novaTest }),
  );
  check('no-dev-handles', devHandles.novaStrike === 'undefined' && devHandles.novaTest === 'undefined',
    `__novaStrike=${devHandles.novaStrike}, __novaTest=${devHandles.novaTest}`);

  // 2. menu visible + high score round-trip
  check('menu-visible', (await state()) === 'menu', `state=${await state()}`);
  await page.evaluate(() => localStorage.setItem('novastrike.highscore', '12345'));
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('canvas', { timeout: 30000 });
  await page.waitForTimeout(1000);
  const menuHigh = await page.evaluate(() => document.querySelector('#hud-menu .hud-highscore')?.textContent ?? '');
  check('highscore-roundtrip', menuHigh.includes('12345'), `menu shows "${menuHigh.trim()}"`);
  await page.screenshot({ path: path.join(OUT, 'menu.png') });

  // 3. Enter → playing
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1200);
  const st = await state();
  check('enter-starts-game', st === 'playing', `state=${st}`);

  // fire a few bursts so the run isn't purely idle
  for (let i = 0; i < 6; i++) {
    await page.mouse.move(640 + (i % 3) * 40 - 40, 360);
    await page.mouse.down();
    await page.waitForTimeout(500);
    await page.mouse.up();
    await page.waitForTimeout(300);
  }
  await page.screenshot({ path: path.join(OUT, 'playing.png') });

  // 4. idle until game over (cap 180 s), then restart
  let goAt = null;
  const t0 = Date.now();
  while (Date.now() - t0 < 180000) {
    if ((await state()) === 'gameover') { goAt = (Date.now() - t0) / 1000; break; }
    await page.waitForTimeout(1000);
  }
  if (goAt === null) {
    check('gameover-reached', false, 'no game over within 180 s (restart path covered by dev restart-loop script)');
  } else {
    check('gameover-reached', true, `after ${goAt.toFixed(0)} s`);
    await page.screenshot({ path: path.join(OUT, 'gameover.png') });
    const goScore = await page.evaluate(() => document.querySelector('#hud-gameover')?.textContent ?? '');
    await page.waitForTimeout(700); // > 0.5 s restartInputDelay grace
    await page.keyboard.press('Enter');
    await page.waitForTimeout(1200);
    const st2 = await state();
    check('restart-after-gameover', st2 === 'playing',
      `state=${st2}; gameover screen had: "${goScore.replace(/\s+/g, ' ').trim().slice(0, 80)}"`);
    await page.screenshot({ path: path.join(OUT, 'restarted.png') });
  }

  // 5. console errors
  check('no-console-errors', consoleErrors.length === 0,
    consoleErrors.length ? consoleErrors.slice(0, 3).join(' | ') : '0 errors');

  const failed = results.filter((r) => !r.pass);
  console.log(`\n=== ${results.length - failed.length}/${results.length} checks passed ===`);
  exitCode = failed.length ? 1 : 0;
} catch (err) {
  console.error(`\npreview check crashed: ${err.message}`);
  if (MANAGED && previewLog) console.error(`--- preview server log ---\n${previewLog.slice(-1500)}`);
} finally {
  await browser.close();
  writeResult(exitCode === 0);
  stopPreview();
  console.log(`artifacts → ${path.relative(ROOT, OUT)}/`);
}
process.exit(exitCode);
