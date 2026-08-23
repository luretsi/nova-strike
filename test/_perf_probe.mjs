// ============================================================================
// test/_perf_probe.mjs — one-off HEADED performance probe (T5.2 evidence)
// ----------------------------------------------------------------------------
// The 60 fps gate must be measured in HEADED Chrome at 1920×1080 — headless
// SwiftShader numbers are trend-only. This probe drives the real game through
// the heaviest waves with continuous fire + periodic novas (multi-kill particle
// peaks), using the DEV `window.__novaStrike.perf` surface for measurement.
//
// Usage:
//   node test/_perf_probe.mjs                # waves 5/8/10 + bloom A/B + restart ×10
//   node test/_perf_probe.mjs --waves 8 10   # subset of wave profiles
//   node test/_perf_probe.mjs --dsf 2        # informational Retina (DPR 2) pass
//   node test/_perf_probe.mjs --restart      # restart-leak phase only
//   node test/_perf_probe.mjs --ab           # bloom on/off A/B only
//   node test/_perf_probe.mjs --sec 30       # seconds per wave profile (default 40)
//   node test/_perf_probe.mjs --sustained 10 # no-nova sustained wave profile
//   node test/_perf_probe.mjs --alloc        # heap attribution: menu vs muted vs sound
//
// Artifacts → test-runs/_perf/: wave<N>-dsf<D>.json, ab-bloom-dsf<D>.json,
// restart-leaks-dsf<D>.json, summary-dsf<D>.json + one PNG per wave.
// Requires the dev server on :5173 and a display (headed Chrome). Leaves no
// state behind (fresh page per phase).
//
// WAVES MUST BE 1..TUNING.WAVES.length (currently 10): skipToWave clamps
// anything above that, so an out-of-range request would silently profile the
// wrong (near-empty) field. The probe validates requested waves against the
// live page's TUNING.WAVES.length and fails loudly before writing artifacts.
// ============================================================================

import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'test-runs', '_perf');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const VIEW = { W: 1920, H: 1080 };

const args = process.argv.slice(2);
const DSF = Number(args.find((a, i) => args[i - 1] === '--dsf') ?? 1);
const SEC = Number(args.find((a, i) => args[i - 1] === '--sec') ?? 40);
const ONLY_RESTART = args.includes('--restart');
const ONLY_AB = args.includes('--ab');
const SUSTAINED = args.includes('--sustained')
  ? Number(args.find((a, i) => args[i - 1] === '--sustained')) || 10
  : null;
const ONLY_ALLOC = args.includes('--alloc');
const wavesIdx = args.indexOf('--waves');
const WAVES = wavesIdx >= 0
  ? args.slice(wavesIdx + 1).reduce((acc, a) => (isNaN(Number(a)) || a.startsWith('--') ? acc : [...acc, Number(a)]), [])
  : [5, 8, 10];

mkdirSync(OUT, { recursive: true });

const r1 = (v) => Math.round(v * 10) / 10;

// ---------------------------------------------------------------------------
// Page helpers
// ---------------------------------------------------------------------------

async function freshPage(browser) {
  const context = await browser.newContext({
    viewport: { width: VIEW.W, height: VIEW.H },
    deviceScaleFactor: DSF,
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log(`  [pageerror] ${e.message}`));
  await page.goto('http://localhost:5173', { waitUntil: 'load' });
  await page.waitForFunction(
    () => window.__novaStrike && window.__novaStrike.perf && window.__novaStrike.game,
    null,
    { timeout: 30000 },
  );
  return { context, page };
}

async function evalNS(page, fn, ...argsArr) {
  return page.evaluate(([src, a]) => {
    const f = new Function('return (' + src + ')')();
    return f(window.__novaStrike, ...a);
  }, [fn.toString(), argsArr]);
}

// Hold fire with a REAL trusted mouse press (resumes audio like a player).
const holdFire = (page) => page.mouse.down();
const releaseFire = (page) => page.mouse.up();

// Gentle strafing so the chase camera + engine trails exercise their paths.
async function strafeLoop(page, ms) {
  const t0 = Date.now();
  let left = true;
  while (Date.now() - t0 < ms) {
    await page.keyboard.down(left ? 'a' : 'd');
    await page.waitForTimeout(1500);
    await page.keyboard.up(left ? 'a' : 'd');
    left = !left;
  }
}

// Anchor the field at wave N: re-skip if a nova cleared it and the flow moved on.
async function anchorWave(page, wave) {
  await evalNS(page, (ns, w) => {
    if (ns.game.state !== 'playing') ns.game.startGame();
    if (ns.waves.current !== w || ns.waves.phase === 'breather' || ns.waves.phase === 'idle') {
      ns.waves.skipToWave(w);
    }
  }, wave);
}

// ---------------------------------------------------------------------------
// Phase 1 — per-wave profile (continuous fire + nova pressure)
// ---------------------------------------------------------------------------

async function waveProfile(browser, wave, { nova = true } = {}) {
  const label = nova ? `wave${wave}` : `wave${wave}-sustained`;
  console.log(`\n=== ${label} profile (${SEC}s, dsf ${DSF}, ${VIEW.W}x${VIEW.H}${nova ? '' : ', NO nova'}) ===`);
  const { context, page } = await freshPage(browser);

  try {
    await evalNS(page, (ns) => ns.game.startGame());
    await anchorWave(page, wave);
    await holdFire(page);

    await evalNS(page, (ns, l) => ns.perf.start(l), label);
    const heapTrend = [];
    const novaTimes = [];
    const t0 = Date.now();
    let nextNova = 7000;

    // Drive: strafe continuously; nova every ~8 s (when enabled); re-anchor
    // the wave whenever the nova's field-clear advanced the flow.
    // strafeLoop returns every ~1.5 s.
    while (Date.now() - t0 < SEC * 1000) {
      await page.keyboard.down(Math.random() < 0.5 ? 'a' : 'd');
      await page.waitForTimeout(1400);
      await page.keyboard.up('a').catch(() => {});
      await page.keyboard.up('d').catch(() => {});
      const el = Date.now() - t0;
      if (nova && el >= nextNova) {
        nextNova += 8000;
        await evalNS(page, (ns) => {
          const p = ns.player;
          ns.powerups.spawn('nova', { x: p.position.x + 0.5, y: p.position.y, z: p.position.z });
        });
        novaTimes.push(el);
      }
      await anchorWave(page, wave);
      const h = await evalNS(page, (ns) => (performance.memory ? performance.memory.usedJSHeapSize : 0));
      heapTrend.push({ t: el, heapMB: r1(h / 1048576) });
    }

    const report = await evalNS(page, (ns) => ns.perf.stop() && ns.perf.report());
    await releaseFire(page);
    const snap = await evalNS(page, (ns) => ns.perf.snapshot());
    await page.screenshot({ path: path.join(OUT, `${label}-dsf${DSF}.png`) });

    const out = {
      wave,
      mode: nova ? 'nova-pressure' : 'sustained',
      config: { viewport: VIEW, deviceScaleFactor: DSF, seconds: SEC },
      novaAt: novaTimes,
      heapTrend,
      report,
      finalSnapshot: snap,
    };
    writeFileSync(path.join(OUT, `${label}-dsf${DSF}.json`), JSON.stringify(out, null, 2));

    const r = report;
    console.log(`  avg ${r.avgFps} fps | frameMs p50 ${r.frameMs.p50} p95 ${r.frameMs.p95} max ${r.frameMs.max}`
      + ` | >33ms ${r.over33}/${r.frames} (${r.over33Pct}%) longest-run ${r.maxOver33Run}`);
    console.log(`  drawCalls avg ${r.drawCalls.avg} p95 ${r.drawCalls.p95} max ${r.drawCalls.max}`
      + ` | tris avg ${r.triangles.avg} max ${r.triangles.max} | peak enemies ${r.peaks.enemies}`);
    console.log(`  pixels: ratio ${snap.pixels.pixelRatio} buffer ${snap.pixels.drawingBuffer.width}x${snap.pixels.drawingBuffer.height}`);
    console.log(`  heap: ${heapTrend[0].heapMB}MB → ${heapTrend[heapTrend.length - 1].heapMB}MB (min ${Math.min(...heapTrend.map((h) => h.heapMB))} max ${Math.max(...heapTrend.map((h) => h.heapMB))})`);
    return out;
  } finally {
    await context.close();
  }
}

// ---------------------------------------------------------------------------
// Phase 2 — bloom on/off A/B (cost attribution, wave 10)
// ---------------------------------------------------------------------------

async function bloomAB(browser) {
  console.log(`\n=== bloom A/B (wave 10, 2x15s, dsf ${DSF}) ===`);
  const { context, page } = await freshPage(browser);
  try {
    await evalNS(page, (ns) => ns.game.startGame());
    await evalNS(page, (ns, w) => ns.waves.skipToWave(w), 10);
    await holdFire(page);

    const run = async (label, bloomOn) => {
      await evalNS(page, (ns, on) => { ns.bloomPass.enabled = on; }, bloomOn);
      await anchorWave(page, 10);
      await evalNS(page, (ns, l) => ns.perf.start(l), label);
      await strafeLoop(page, 15000);
      const s = await evalNS(page, (ns) => ns.perf.stop());
      return s;
    };

    const on = await run('bloom-on', true);
    const off = await run('bloom-off', false);
    await releaseFire(page);
    const delta = r1(on.frameMs.avg - off.frameMs.avg);
    const out = { on, off, avgFrameMsDelta: delta, bloomSharePct: r1((delta / on.frameMs.avg) * 100) };
    writeFileSync(path.join(OUT, `ab-bloom-dsf${DSF}.json`), JSON.stringify(out, null, 2));
    console.log(`  bloom ON  avg ${on.avgFps} fps, p50 ${on.frameMs.p50} ms`);
    console.log(`  bloom OFF avg ${off.avgFps} fps, p50 ${off.frameMs.p50} ms`);
    console.log(`  → bloom ≈ ${delta} ms/frame (${out.bloomSharePct}% of frame budget)`);
    return out;
  } finally {
    await context.close();
  }
}

// ---------------------------------------------------------------------------
// Phase 3 — restart ×10 leak check
// ---------------------------------------------------------------------------

async function restartLeaks(browser) {
  console.log('\n=== restart x10 leak check (wave 8 repopulated between resets) ===');
  const { context, page } = await freshPage(browser);
  const gc = () => evalNS(page, () => { if (window.gc) { window.gc(); window.gc(); } });
  try {
    await evalNS(page, (ns) => ns.game.startGame());
    await evalNS(page, (ns, w) => ns.waves.skipToWave(w), 8);
    await holdFire(page);
    await strafeLoop(page, 8000); // populate: enemies + shots + orbs + trails

    // Warm every lazily-uploaded geometry BEFORE baselining: geometries whose
    // owner is invisible/absent until first use (per-type enemy models, nova
    // ring, shield bubble, the six per-type orb cores, the beam pool's first
    // laser volley) upload to the GPU on first render — one-time +1s in
    // info.memory.geometries that are NOT leaks. Force one of every enemy type
    // and one pickup of every drop type so the baseline sees the fully-warmed
    // world (fire is held → laser/triple/rapid also fire their pool
    // geometries).
    await evalNS(page, (ns) => {
      for (const t of Object.keys(ns.enemies.byType)) ns.enemies.spawn(t);
    });
    await page.waitForTimeout(1500);
    await evalNS(page, (ns) => ns.enemies.clear());
    for (const type of ['triple', 'rapid', 'laser', 'shield', 'repair', 'nova']) {
      await evalNS(page, (ns, t) => {
        const p = ns.player.position;
        ns.powerups.spawn(t, { x: p.x + 0.5, y: p.y, z: p.z });
      }, type);
      await page.waitForTimeout(800);
    }
    await page.waitForTimeout(800);
    // Settle: the geometry counter must be stable (no in-flight first-use
    // uploads) before the baseline is taken.
    for (let k = 0; k < 3; k++) {
      const g1 = await evalNS(page, (ns) => ns.perf.snapshot().memory.geometries);
      await page.waitForTimeout(1500);
      const g2 = await evalNS(page, (ns) => ns.perf.snapshot().memory.geometries);
      if (g1 === g2) break;
    }

    await releaseFire(page);
    // Baseline taken from a POPULATED field so leaks have something to leak:
    // geometries/textures/scene children created-or-left by the live field.
    // (fire released + 700ms so no live shots/trails remain in the baseline.)
    await page.waitForTimeout(700);
    await gc();
    const pre = await evalNS(page, (ns) => ns.perf.markBaseline('pre-restart'));
    console.log(`  baseline: geometries ${pre.geometries} textures ${pre.textures} sceneChildren ${pre.sceneChildren} heap ${pre.heapUsed}MB`);

    const results = [];
    // Engine trails are continuously-emitted cosmetic exhaust while the player
    // flies: after a reset they repopulate to their steady live count within
    // ~0.6 s (idle rate × nozzles × life ≈ 18) — that is correct behavior, not
    // a leak. Leak signature would be unbounded/monotonic growth across the
    // iterations, so trails get a band + flatness check; everything else must
    // be exactly 0.
    const TRAIL_BAND = 100;
    for (let i = 1; i <= 10; i++) {
      // Full synchronous reset — the exact path Enter-restart uses (game.js).
      await evalNS(page, (ns) => ns.game.startGame());
      // 700 ms: fx.reset clears particles on stateChange, the last player
      // bolts expire (life ≤ 1.6 s) — pools then hold zero live records.
      await page.waitForTimeout(700);
      await gc();
      const after = await evalNS(page, (ns) => ns.perf.markBaseline('post-restart'));
      const flat = (k) => after[k] === pre[k];
      const poolsZeroExceptTrails = Object.keys(pre.pools)
        .every((k) => k === 'trails' ? after.pools[k] <= TRAIL_BAND : after.pools[k] === 0);
      const heapDrift = r1(after.heapUsed - pre.heapUsed);
      const pass = flat('geometries') && flat('textures') && flat('sceneChildren') && poolsZeroExceptTrails;
      results.push({ i, ...after, heapDrift, pass });
      console.log(`  #${i}: geo ${after.geometries}(${flat('geometries') ? 'flat' : 'LEAK ' + pre.geometries + '→' + after.geometries})`
        + ` tex ${after.textures}(${flat('textures') ? 'flat' : 'LEAK'})`
        + ` scene ${after.sceneChildren}(${flat('sceneChildren') ? 'flat' : 'LEAK'})`
        + ` pools ${poolsZeroExceptTrails ? `0 except trails ${after.pools.trails}` : JSON.stringify(after.pools)}`
        + ` heap ${after.heapUsed}MB (drift ${heapDrift > 0 ? '+' : ''}${heapDrift}) — ${pass ? 'PASS' : 'FAIL'}`);
      // Repopulate for the next reset (except after the last one).
      if (i < 10) {
        await holdFire(page);
        await evalNS(page, (ns, w) => ns.waves.skipToWave(w), 8);
        await strafeLoop(page, 4000);
        await releaseFire(page);
      }
    }
    const trailCounts = results.map((r) => r.pools.trails);
    const trailsFlat = Math.max(...trailCounts) - Math.min(...trailCounts) <= 10;
    const allFlat = results.every((r) => r.pass) && trailsFlat;
    const final = await evalNS(page, (ns) => ns.perf.markBaseline('final'));
    const out = { baseline: pre, iterations: results, trailCounts, trailsFlat, final, pass: allFlat };
    writeFileSync(path.join(OUT, `restart-leaks-dsf${DSF}.json`), JSON.stringify(out, null, 2));
    console.log(`  trails across iterations: [${trailCounts.join(',')}] ${trailsFlat ? 'flat' : 'GROWING'}`);
    console.log(`  → ${allFlat ? 'ALL FLAT (no leaks)' : 'LEAKS FOUND'}`);
    return out;
  } finally {
    await context.close();
  }
}

// ---------------------------------------------------------------------------
// Phase 4 — heap attribution (menu idle vs playing muted vs playing sound on)
// ---------------------------------------------------------------------------

async function allocAttribution(browser) {
  console.log(`\n=== heap attribution (3x30s: menu idle / wave10 muted / wave10 sound, dsf ${DSF}) ===`);
  const { context, page } = await freshPage(browser);
  const gc = () => evalNS(page, () => { if (window.gc) { window.gc(); window.gc(); } });
  const trend = async (ms) => {
    const pts = [];
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      await page.waitForTimeout(1000);
      const h = await evalNS(page, () => (performance.memory ? performance.memory.usedJSHeapSize : 0));
      pts.push(r1(h / 1048576));
    }
    return pts;
  };
  try {
    // 1) menu idle — starfield + render only, no gameplay, no audio
    await gc();
    const menu = await trend(30000);
    console.log(`  menu idle: ${menu[0]}MB → ${menu[menu.length - 1]}MB (min ${Math.min(...menu)} max ${Math.max(...menu)})`);

    // 2) wave 10 continuous fire, audio MUTED (no WebAudio nodes)
    await evalNS(page, (ns) => { ns.game.startGame(); ns.audio.setMuted(true); ns.waves.skipToWave(10); });
    await holdFire(page);
    await gc();
    const muted = await trend(30000);
    await releaseFire(page);
    console.log(`  wave10 muted: ${muted[0]}MB → ${muted[muted.length - 1]}MB (min ${Math.min(...muted)} max ${Math.max(...muted)})`);

    // 3) wave 10 continuous fire, sound on (real trusted mouse gesture resumed
    //    the AudioContext — per-shot synth nodes are the suspected allocator)
    await evalNS(page, (ns) => { ns.audio.setMuted(false); ns.waves.skipToWave(10); });
    await holdFire(page);
    await gc();
    const sound = await trend(30000);
    await releaseFire(page);
    console.log(`  wave10 sound: ${sound[0]}MB → ${sound[sound.length - 1]}MB (min ${Math.min(...sound)} max ${Math.max(...sound)})`);

    const delta = (a) => r1(a[a.length - 1] - a[0]);
    const out = {
      menuIdle: { trend: menu, deltaMB: delta(menu) },
      wave10Muted: { trend: muted, deltaMB: delta(muted) },
      wave10Sound: { trend: sound, deltaMB: delta(sound) },
    };
    writeFileSync(path.join(OUT, 'alloc-attribution.json'), JSON.stringify(out, null, 2));
    console.log(`  → net growth: menu ${out.menuIdle.deltaMB}MB · muted ${out.wave10Muted.deltaMB}MB · sound ${out.wave10Sound.deltaMB}MB`);
    return out;
  } finally {
    await context.close();
  }
}

// ---------------------------------------------------------------------------

const browser = await chromium.launch({
  channel: 'chrome',
  headless: false,
  executablePath: existsSync(CHROME) ? CHROME : undefined,
  args: ['--js-flags=--expose-gc'], // window.gc() for deterministic heap reads
});

// Guard: every wave this run will touch (profiles + the fixed wave-10 A/B
// and wave-8 restart phases) must be in range, else skipToWave clamps and
// the measurement is meaningless. Fail before any artifact is written.
const requestedWaves = ONLY_ALLOC ? [10]
  : SUSTAINED !== null ? [SUSTAINED]
  : ONLY_RESTART ? [8]
  : ONLY_AB ? [10]
  : [...WAVES, 10, 8];
let guardError = null;
{
  const { context, page } = await freshPage(browser);
  try {
    const maxWave = await evalNS(page, (ns) => ns.tuning.WAVES.length);
    const bad = requestedWaves.filter((w) => !Number.isInteger(w) || w < 1 || w > maxWave);
    if (bad.length) {
      guardError = `invalid wave(s) ${bad.join(', ')}: TUNING.WAVES has ${maxWave} waves (valid 1..${maxWave}); `
        + 'skipToWave would clamp and produce misleading evidence';
    }
  } catch (err) {
    guardError = `wave-range guard failed: ${err.message}`;
  } finally {
    await context.close();
  }
}
if (guardError) {
  await browser.close();
  console.error(`\nFATAL: ${guardError}`);
  process.exit(1);
}

const summary = { config: { viewport: VIEW, deviceScaleFactor: DSF, seconds: SEC }, waves: {}, ab: null, restarts: null, sustained: null, alloc: null };
try {
  if (ONLY_ALLOC) {
    summary.alloc = await allocAttribution(browser);
  } else if (SUSTAINED !== null) {
    summary.sustained = await waveProfile(browser, SUSTAINED, { nova: false });
  } else {
    if (!ONLY_RESTART && !ONLY_AB) {
      for (const w of WAVES) summary.waves[w] = await waveProfile(browser, w);
      summary.ab = await bloomAB(browser);
    }
    if (!ONLY_AB) summary.restarts = await restartLeaks(browser);
  }
} finally {
  await browser.close();
}

// Gate check (dsf 1 only — the formal gate configuration).
if (DSF === 1 && !ONLY_AB && !ONLY_RESTART && !ONLY_ALLOC && SUSTAINED === null) {
  const gate = [];
  for (const [w, r] of Object.entries(summary.waves)) {
    const ok = r.report.avgFps >= 60 && r.report.frameMs.p50 <= 16.7 && r.report.maxOver33Run <= 2;
    gate.push(`wave ${w}: ${ok ? 'PASS' : 'FAIL'} (avg ${r.report.avgFps} fps, p50 ${r.report.frameMs.p50} ms, longest >33ms run ${r.report.maxOver33Run})`);
  }
  summary.gate = gate;
  console.log('\n=== 60fps GATE (headed, 1920x1080, dsf 1) ===\n' + gate.map((g) => '  ' + g).join('\n'));
}

writeFileSync(path.join(OUT, `summary-dsf${DSF}.json`), JSON.stringify(summary, null, 2));
console.log(`\nartifacts → test-runs/_perf/`);
process.exit(0);
