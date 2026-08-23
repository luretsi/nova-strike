// ============================================================================
// Nova Strike — scripted test runner
// ----------------------------------------------------------------------------
// Usage:  node test/run.mjs <script.js> [more.js …]
//         (script paths relative to test/scripts/, or absolute)
//
// Each script is a JS module default-exporting:
//   { name, seed?, duration (ms), traceInterval? (ms, default 100),
//     screenshots?: [{ t, id }],
//     steps: [{ t, do, … }],
//     asserts?: [{ id?, metric, … }] }
//
// For each script the runner:
//   1. loads a FRESH page (one script per page load = reproducible),
//   2. injects the script, starts the run,
//   3. drains the harness's pending-shot queue, capturing FULL-PAGE PNGs
//      (canvas + DOM HUD) via Playwright,
//   4. collects the result (events / trace / errors / final),
//   5. writes test-runs/<name>/:
//        result.json   — events, final, metrics, asserts, pass
//        trace.log     — one compact line per trace sample (see header)
//        <id>.png      — full-page screenshots
//   6. computes metrics (speeds / frustum / difficulty / contrast) from
//      src/tuning.js + the trace, and evaluates the script's asserts.
//
// Exit code: 0 if every script passes, 1 otherwise.
//
// NOTE: real-time game — same seed ⇒ same decisions, but exact timestamps
// and coordinates drift run to run. Asserts must tolerate that (the built-in
// metrics already do; never assert exact floats or timestamps).
// ============================================================================

import { chromium } from 'playwright-core';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  computeSpeeds,
  computeFrustum,
  computeDifficulty,
  measureContrast,
  aggregateContrast,
  projectToScreen,
  nearestSample,
  evaluateAsserts,
} from './metrics.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SCRIPTS_DIR = path.join(__dirname, 'scripts');
const OUT_DIR = path.join(ROOT, 'test-runs');
const VIEW = { W: 1280, H: 720 };
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const f1 = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : 0);
const r1 = (v) => Math.round(v * 10) / 10;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- trace.log writer ----------------------------------------------------------
// One line per sample; see the header legend. Positions 1 decimal.

function writeTraceLog(runDir, name, runId, seed, duration, traceInterval, trace, startedAt, endedAt) {
  const lines = [
    `# novaTest trace — ${name} (runId ${runId})`,
    `# seed=${seed} duration=${duration}ms interval=${traceInterval}ms samples=${trace.length}`,
    `# started=${startedAt} ended=${endedAt}`,
    `# t=nominal ms ft=actual frame ms | state wave hull score kills | player=(x,y,z) cam=(x,y,z)->(dx,dy,dz) | shots=player/enemy`,
    `# units: d=drone f=fighter h=heavy a=asteroid  <type><id>(x,y,z,hp)   P(x,y,z)=player shot   E(x,y,z)=enemy shot`,
  ];
  const INIT = { drone: 'd', fighter: 'f', heavy: 'h', asteroid: 'a' };
  for (const s of trace) {
    const cam = s.cam
      ? `cam=(${f1(s.cam.x)},${f1(s.cam.y)},${f1(s.cam.z)})->(${f1(s.cam.dx)},${f1(s.cam.dy)},${f1(s.cam.dz)})`
      : 'cam=-';
    const units = s.enemies.map((e) => `${INIT[e.type] || '?'}${e.id}(${f1(e.x)},${f1(e.y)},${f1(e.z)},${f1(e.hp)})`).join(' ');
    const shots = [...s.shots.player.map((p) => `P(${f1(p.x)},${f1(p.y)},${f1(p.z)})`),
      ...s.shots.enemy.map((p) => `E(${f1(p.x)},${f1(p.y)},${f1(p.z)})`)].join(' ');
    lines.push(
      `t=${s.t} ft=${f1(s.ft)} state=${s.state} wave=${s.wave.n} hull=${f1(s.player.hull)} score=${s.score} kills=${s.kills ?? 0} ` +
        `player=(${f1(s.player.x)},${f1(s.player.y)},${f1(s.player.z)}) ${cam} shots=${s.shots.player.length}/${s.shots.enemy.length} | ${units} ${shots}`.trimEnd(),
    );
  }
  writeFileSync(path.join(runDir, 'trace.log'), lines.join('\n') + '\n');
}

// --- Screenshot drain ------------------------------------------------------------
// The harness queues due shots in afterRender; we capture them here with a
// full-page screenshot (canvas + DOM HUD) and stamp the capture time back.

async function drainShots(page, runId, runDir, shotLog) {
  for (;;) {
    const shot = await page.evaluate(() => window.__novaTest.takePendingShot());
    if (!shot) return;
    if (shot.runId !== runId) continue; // stale (shouldn't happen — fresh page)
    const file = path.join(runDir, `${shot.id}.png`);
    await page.screenshot({ path: file, fullPage: true });
    const bytes = existsSync(file) ? readFileSync(file).length : 0;
    await page.evaluate(({ runId, id }) => window.__novaTest.markShotCaptured(runId, id), { runId, id: shot.id });
    shotLog.push({ t: shot.t, id: shot.id, file: `${shot.id}.png`, bytes });
  }
}

// --- Contrast pass ------------------------------------------------------------------
// For each captured screenshot: find the nearest trace sample, project all
// enemies + up to 6 shots each onto the image, and measure luminance contrast
// of a 120×120 px crop against a background ring (page-side pixel pass).

async function runContrast(page, runDir, trace, screenshots, shotLog) {
  const perShot = [];
  for (const shot of screenshots) {
    if (shot.capturedAt === null) continue; // never captured
    const f = shotLog.find((x) => x.id === shot.id);
    if (!f) continue;
    const file = path.join(runDir, f.file);
    if (!existsSync(file)) continue;
    const b64 = readFileSync(file).toString('base64');
    const s = nearestSample(trace, shot.capturedAt ?? shot.t);
    if (!s || !s.cam) continue;
    const targets = [];
    for (const e of s.enemies) {
      const p = projectToScreen(s.cam, e.x, e.y, e.z, VIEW.W, VIEW.H);
      if (p) targets.push({ label: `${e.type}-${e.id}`, type: e.type, ...p });
    }
    s.shots.player.slice(0, 6).forEach((p, i) => {
      const q = projectToScreen(s.cam, p.x, p.y, p.z, VIEW.W, VIEW.H);
      if (q) targets.push({ label: `playerShot-${i + 1}`, type: 'playerShot', ...q });
    });
    s.shots.enemy.slice(0, 6).forEach((p, i) => {
      const q = projectToScreen(s.cam, p.x, p.y, p.z, VIEW.W, VIEW.H);
      if (q) targets.push({ label: `enemyShot-${i + 1}`, type: 'enemyShot', ...q });
    });
    if (!targets.length) continue;
    const measured = await measureContrast(page, b64, targets, VIEW.W, VIEW.H);
    perShot.push({ id: shot.id, t: shot.t, capturedAt: shot.capturedAt, targets: measured });
  }
  return { perShot, byType: aggregateContrast(perShot) };
}

// --- Main -----------------------------------------------------------------------------

async function runScript(browser, scriptPath) {
  const script = (await import(pathToFile(scriptPath))).default;
  const name = script.name || path.basename(scriptPath, '.js');
  const seed = script.seed ?? 1;
  const duration = script.duration;
  const traceInterval = script.traceInterval ?? 100;
  if (!duration || !Array.isArray(script.steps)) throw new Error(`script ${name}: needs duration + steps[]`);

  const runDir = path.join(OUT_DIR, name);
  mkdirSync(runDir, { recursive: true });

  const page = await browser.newPage({ viewport: { width: VIEW.W, height: VIEW.H } });
  const startedAt = new Date().toISOString();

  try {
    await page.goto('http://localhost:5173', { waitUntil: 'load' });
    // __novaTest exists at module load; __novaStrike only after model preload.
    await page.waitForFunction(() => window.__novaTest && window.__novaStrike, null, { timeout: 30000 });
    const runId = await page.evaluate((s) => window.__novaTest.run(s), script);

    // Drive the run: drain screenshots as they come due.
    const shotLog = [];
    let running = true;
    while (running) {
      await drainShots(page, runId, runDir, shotLog);
      running = await page.evaluate(() => window.__novaTest.status().running);
      await sleep(10);
    }
    // finish() queues shots scheduled at/after duration — drain those too.
    await page.waitForTimeout(120);
    await drainShots(page, runId, runDir, shotLog);

    const result = await page.evaluate((id) => window.__novaTest.result(id), runId);
    const endedAt = new Date().toISOString();

    if (result.aborted) throw new Error(`run aborted: ${JSON.stringify(result.errors.slice(-5))}`);

    // trace.log (kept out of result.json — it can be megabytes at 50 ms).
    writeTraceLog(runDir, name, runId, seed, duration, traceInterval, result.trace, startedAt, endedAt);

    // Metrics.
    const metrics = {
      speeds: computeSpeeds(result.trace),
      frustum: computeFrustum(result.trace, VIEW.W, VIEW.H),
      difficulty: computeDifficulty(result.trace, result.events, duration),
    };
    metrics.contrast = await runContrast(page, runDir, result.trace, result.screenshots, shotLog);

    // Asserts.
    const asserts = evaluateAsserts(script.asserts, {
      errors: result.errors,
      metrics,
      trace: result.trace,
      events: result.events,
      final: result.final,
      duration,
    });
    const pass = asserts.length
      ? asserts.every((a) => a.pass) && result.errors.length === 0
      : result.errors.length === 0;

    // Screenshots: join the runner's file log with the harness's capture times.
    const screenshots = result.screenshots.map((s) => {
      const f = shotLog.find((x) => x.id === s.id);
      return { t: s.t, id: s.id, file: f ? f.file : null, bytes: f ? f.bytes : 0, capturedAt: s.capturedAt };
    });

    const out = {
      runId,
      name,
      seed,
      duration,
      traceInterval,
      startedAt,
      endedAt,
      aborted: result.aborted,
      trace: { file: 'trace.log', samples: result.trace.length },
      events: result.events,
      screenshots,
      errors: result.errors,
      final: result.final,
      metrics,
      asserts,
      pass,
    };
    writeFileSync(path.join(runDir, 'result.json'), JSON.stringify(out, null, 2));

    console.log(`\n=== ${name} (seed ${seed}, ${duration}ms, ${result.trace.length} samples) — ${pass ? 'PASS' : 'FAIL'} ===`);
    console.log(`  state=${result.final.state} wave=${result.final.wave} hull=${result.final.hull} score=${result.final.score} kills=${result.final.kills} errors=${result.errors.length}`);
    const d = metrics.difficulty;
    console.log(`  firstHit=${d.firstHitAt ?? '—'} death=${d.deathAt ?? '—'} (ttd ${d.ttd}ms) hits=${d.hits} dmg=${d.damage} maxWave=${d.maxWave}`);
    for (const [key, m] of Object.entries(metrics.speeds)) {
      console.log(`  speed ${key}: p50=${m.p50} p95=${m.p95} max=${m.max} expected=${m.expected[0]}–${m.expected[1]} anomalies=${JSON.stringify(m.anomalies)}`);
    }
    console.log(`  frustum: ${metrics.frustum.onScreenPct}% of ${metrics.frustum.samples} sample-units on screen (avg ${metrics.frustum.avgOnScreen}/${metrics.frustum.avgTotal})`);
    for (const [type, c] of Object.entries(metrics.contrast.byType)) {
      console.log(`  contrast ${type}: median=${c.contrastMedian} min=${c.contrastMin} max=${c.contrastMax} brightFrac=${c.brightFracMedian} (n=${c.n})`);
    }
    for (const a of asserts) console.log(`  assert ${a.id}: ${a.pass ? 'PASS' : 'FAIL'} — ${a.detail}`);
    if (result.errors.length) console.log(`  errors: ${result.errors.map((e) => `${e.t}ms ${e.message}`).join(' | ')}`);
    console.log(`  artifacts: test-runs/${name}/ (result.json, trace.log, ${screenshots.length} png)`);
    return pass;
  } finally {
    await page.close();
  }
}

function pathToFile(p) {
  return path.isAbsolute(p) ? 'file://' + p : 'file://' + path.join(SCRIPTS_DIR, p);
}

const args = process.argv.slice(2);
if (!args.length) {
  console.error('usage: node test/run.mjs <script.js> [more.js …]');
  process.exit(2);
}

const browser = await chromium.launch({ channel: 'chrome', executablePath: existsSync(CHROME) ? CHROME : undefined });
let allPass = true;
for (const arg of args) {
  const p = path.isAbsolute(arg) ? arg : path.join(SCRIPTS_DIR, arg);
  if (!existsSync(p)) {
    console.error(`script not found: ${p}`);
    allPass = false;
    continue;
  }
  try {
    const pass = await runScript(browser, p);
    allPass = allPass && pass;
  } catch (err) {
    console.error(`\n=== ${path.basename(p, '.js')} — ERROR ===\n${err.stack || err.message}`);
    allPass = false;
  }
}
await browser.close();
process.exit(allPass ? 0 : 1);
