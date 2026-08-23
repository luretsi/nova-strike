// ============================================================================
// PERF — DEV-gated performance measurement surface (T5.2)
// ----------------------------------------------------------------------------
// Provides `window.__novaStrike.perf` (installed by main.js in DEV builds
// only): a frame sampler + renderer/entity snapshot + restart-leak baselines.
//
// WHY A SEPARATE MODULE: same tree-shaking pattern as src/test-harness.js —
// main.js guards the call with `import.meta.env.DEV`, which Vite replaces with
// `false` in production, so this module (and every string in it, including
// "__novaStrike") is dropped from dist/ (verify: rg __novaStrike dist/ empty).
// Belt-and-braces: createPerf() itself refuses to run outside DEV.
//
// renderer.info ACROSS COMPOSER PASSES: three resets info at the START of
// every renderer.render() call, and EffectComposer issues one render per pass
// (scene → bloom mips → output). Reading info after composer.render() would
// show only the final copy quad. So in DEV this module sets
// `renderer.info.autoReset = false` and resets it once per frame BEFORE the
// composer runs (beforeRender hook); the afterRender hook then reads the
// WHOLE-FRAME totals: every draw call, triangle and point of all passes.
// info.reset() never touches info.memory (geometries/textures are
// create/dispose counters), so the restart-leak baselines stay exact.
//
// DETERMINISM: the sampler is a pure observer. It reads performance.now() and
// renderer.info only — no rng stream, no gameBus emission, no gameplay state
// mutation — so seeded runs and drop determinism are unaffected by sampling.
//
// ZERO-COST GUARANTEE: when not sampling, afterRender stores 7 numbers
// (frameMs, calls, triangles, points, lines, geometries, textures) and
// returns (no allocation, no arrays). While sampling, everything lands in
// preallocated Float32Array rings — the sampler itself allocates nothing per
// frame, so it never perturbs the allocation profile it measures.
//
// API (window.__novaStrike.perf):
//   start(label?)        — begin frame sampling (resets rings)
//   stop()               — end sampling (summary/report keep the data)
//   summary()            — frame-time stats of the last/active sample
//                          { sampling, label, frames, ms, avgFps, frameMs:
//                          {min,p50,p95,p99,max}, over16, over33, maxOver33Run }
//   report()             — summary + render/entity profile over the sample
//                          window (avg/p50/p95/max draw calls & triangles,
//                          peak enemies/shots/orbs/particles) + a live snapshot
//   snapshot()           — instantaneous post-render renderer.info + live
//                          entity/particle/orb counts + scene/pixel info
//   heap()               — performance.memory snapshot (Chrome) or null
//   markBaseline(label?) — record {geometries, textures, sceneChildren, pool
//                          live counts, heapUsed} for restart-leak comparison
//   baselines()          — all recorded baselines
//
// Hooks (called from the main loop in main.js, guarded by the caller):
//   beforeRender()  — once per frame, immediately BEFORE composer.render()
//   afterRender(now)— once per frame, immediately AFTER composer.render()
// ============================================================================

const RING = 7200; // 2 min at 60 fps — enough for a full wave profile
const BASELINE_MAX = 24;

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.floor(p * sorted.length));
  return sorted[i];
}

export function createPerf({ renderer, composer, scene }) {
  if (!import.meta.env.DEV) return null; // never install in production bundles

  // Whole-frame renderer totals need manual resets (see header).
  renderer.info.autoReset = false;

  // --- Preallocated rings (allocation hygiene: sampling allocates nothing) ---
  const frameMs = new Float32Array(RING);
  const calls = new Float32Array(RING);
  const tris = new Float32Array(RING);
  const points = new Float32Array(RING);
  const enemiesPerFrame = new Float32Array(RING);

  let sampling = false;
  let sampleLabel = '';
  let sampleStart = 0;
  let sampleEnd = 0;
  let n = 0; // frames captured in the current/last sample

  // Post-render stats of the most recent frame (the snapshot() source).
  const last = {
    frameMs: 0,
    calls: 0,
    triangles: 0,
    points: 0,
    lines: 0,
    geometries: 0,
    textures: 0,
    enemies: 0,
    playerShots: 0,
    beams: 0,
    enemyShots: 0,
    orbs: 0,
    particles: 0,
    trails: 0,
    rings: 0,
    lights: 0,
  };

  // --- Live counts (reads the DEV handle lazily; present after boot) ----------
  // Iterates pool arrays directly (no closures) so it stays allocation-free —
  // it runs every frame while sampling.
  function countActive(records) {
    let c = 0;
    for (let i = 0; i < records.length; i++) if (records[i].active) c++;
    return c;
  }

  function readCounts() {
    const ns = window.__novaStrike;
    const byType = ns && ns.enemies ? ns.enemies.byType : null;
    let enemies = 0;
    if (byType) {
      for (const type in byType) enemies += countActive(byType[type]);
    }
    const p = ns && ns.projectiles;
    last.enemies = enemies;
    last.playerShots = p ? countActive(p.playerShots) : 0;
    last.beams = p ? countActive(p.beams) : 0;
    last.enemyShots = p ? countActive(p.enemyShots) : 0;
    last.orbs = ns && ns.powerups ? ns.powerups.activeOrbCount() : 0;
    const fxCounts = ns && ns.fx ? ns.fx.liveCounts() : null;
    if (fxCounts) {
      last.particles = fxCounts.particles;
      last.trails = fxCounts.trails;
      last.rings = fxCounts.rings;
      last.lights = fxCounts.lights;
    }
  }

  // --- Baselines (restart-leak checks) ------------------------------------------
  const baselines = new Map();

  function memoryFootprint() {
    readCounts();
    return {
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
      sceneChildren: scene.children.length,
      pools: {
        enemies: last.enemies,
        playerShots: last.playerShots,
        beams: last.beams,
        enemyShots: last.enemyShots,
        orbs: last.orbs,
        particles: last.particles,
        trails: last.trails,
        rings: last.rings,
        lights: last.lights,
      },
      heapUsed: heap().usedMB,
    };
  }

  function heap() {
    const m = performance.memory;
    if (!m) return null;
    return {
      usedMB: Math.round(m.usedJSHeapSize / 1048576 * 10) / 10,
      totalMB: Math.round(m.totalJSHeapSize / 1048576 * 10) / 10,
      limitMB: Math.round(m.jsHeapSizeLimit / 1048576 * 10) / 10,
    };
  }

  // --- Frame hooks ---------------------------------------------------------------

  function beforeRender() {
    renderer.info.reset(); // whole-frame accumulation starts here (header)
  }

  let lastNow = 0;
  let over33Run = 0;
  let maxOver33Run = 0;

  function afterRender(now) {
    const dt = now - lastNow;
    lastNow = now;
    if (dt <= 0 || dt > 1000) return; // first frame / tab-switch gap
    last.frameMs = Math.round(dt * 100) / 100;
    last.calls = renderer.info.render.calls;
    last.triangles = Math.round(renderer.info.render.triangles);
    last.points = renderer.info.render.points;
    last.lines = renderer.info.render.lines;
    last.geometries = renderer.info.memory.geometries;
    last.textures = renderer.info.memory.textures;
    if (!sampling) return;
    readCounts(); // refresh live counts so per-frame rings see this frame's field

    const i = n < RING ? n : RING - 1;
    frameMs[i] = dt;
    calls[i] = last.calls;
    tris[i] = last.triangles;
    points[i] = last.points;
    enemiesPerFrame[i] = last.enemies;
    if (dt > 33.34) {
      over33Run++;
      if (over33Run > maxOver33Run) maxOver33Run = over33Run;
    } else {
      over33Run = 0;
    }
    if (n < RING) n++;
  }

  // --- Sampling API --------------------------------------------------------------

  function start(label = 'sample') {
    sampling = true;
    sampleLabel = label;
    sampleStart = performance.now();
    sampleEnd = 0;
    n = 0;
    over33Run = 0;
    maxOver33Run = 0;
    return { label: sampleLabel, startedAt: sampleStart };
  }

  function stop() {
    if (!sampling) return null;
    sampling = false;
    sampleEnd = performance.now();
    return summary();
  }

  function statsFrom(ring, count) {
    const out = new Array(count);
    for (let i = 0; i < count; i++) out[i] = ring[i];
    out.sort((a, b) => a - b);
    return {
      avg: Math.round((out.reduce((s, v) => s + v, 0) / count) * 10) / 10,
      p50: Math.round(percentile(out, 0.5) * 10) / 10,
      p95: Math.round(percentile(out, 0.95) * 10) / 10,
      p99: Math.round(percentile(out, 0.99) * 10) / 10,
      max: Math.round(out[count - 1] * 10) / 10,
    };
  }

  function summary() {
    const count = n;
    const ms = Math.round(((sampleEnd || performance.now()) - sampleStart));
    const frames = count;
    let countOver16 = 0;
    let countOver33 = 0;
    for (let i = 0; i < count; i++) {
      if (frameMs[i] > 16.9) countOver16++;
      if (frameMs[i] > 33.34) countOver33++;
    }
    const frameStats = count ? statsFrom(frameMs, count) : null;
    return {
      sampling,
      label: sampleLabel,
      frames,
      ms,
      avgFps: ms > 0 ? Math.round((frames / ms) * 1000 * 10) / 10 : 0,
      frameMs: frameStats,
      over16: countOver16,
      over33: countOver33,
      over16Pct: frames ? Math.round((countOver16 / frames) * 1000) / 10 : 0,
      over33Pct: frames ? Math.round((countOver33 / frames) * 1000) / 10 : 0,
      maxOver33Run, // longest run of CONSECUTIVE >33ms frames (sustained-stretch guard)
    };
  }

  function snapshot() {
    readCounts();
    const buf = renderer.getContext().drawingBufferWidth
      ? {
        width: renderer.getContext().drawingBufferWidth,
        height: renderer.getContext().drawingBufferHeight,
      }
      : null;
    return {
      frameMs: last.frameMs,
      renderer: {
        calls: last.calls,
        triangles: last.triangles,
        points: last.points,
        lines: last.lines,
        programs: renderer.info.programs ? renderer.info.programs.length : 0,
      },
      memory: { geometries: last.geometries, textures: last.textures },
      entities: {
        enemies: last.enemies,
        playerShots: last.playerShots,
        beams: last.beams,
        enemyShots: last.enemyShots,
        orbs: last.orbs,
      },
      particles: {
        particles: last.particles,
        trails: last.trails,
        rings: last.rings,
        lights: last.lights,
      },
      scene: { children: scene.children.length },
      pixels: {
        pixelRatio: renderer.getPixelRatio(),
        drawingBuffer: buf,
        composerPasses: composer ? composer.passes.length : 0,
      },
      state: window.__novaStrike && window.__novaStrike.game
        ? window.__novaStrike.game.state
        : 'boot',
    };
  }

  function report() {
    const base = summary();
    if (!n) return { ...base, drawCalls: null, triangles: null, peaks: null, snapshot: snapshot() };
    return {
      ...base,
      drawCalls: statsFrom(calls, n),
      triangles: statsFrom(tris, n),
      peaks: {
        enemies: Math.round(Math.max(...enemiesPerFrame.slice(0, n))),
        triangles: Math.round(Math.max(...tris.slice(0, n))),
        drawCalls: Math.round(Math.max(...calls.slice(0, n))),
      },
      snapshot: snapshot(),
    };
  }

  function markBaseline(label = 'baseline') {
    const stamped = `${label}#${baselines.size + 1}`;
    baselines.set(stamped, memoryFootprint());
    if (baselines.size > BASELINE_MAX) baselines.delete(baselines.keys().next().value);
    return baselines.get(stamped);
  }

  const api = {
    start,
    stop,
    summary,
    report,
    snapshot,
    heap,
    markBaseline,
    baselines: () => baselines,
  };

  return { beforeRender, afterRender, api };
}
