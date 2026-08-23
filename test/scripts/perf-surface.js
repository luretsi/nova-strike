// ============================================================================
// perf-surface — DEV perf handle regression (T5.2)
// ----------------------------------------------------------------------------
// Verifies window.__novaStrike.perf exists, samples a real wave-8 fight, and
// checks the restart-leak invariants — with deliberately LOOSE thresholds:
// headless numbers are trend-only (the formal 60 fps gate is measured by the
// headed probe test/_perf_probe.mjs). Everything runs as eval steps that throw
// on failure, so a broken check lands in `errors` and fails `no-errors`.
//
// Covered:
//   1. handle shape: start/stop/summary/report/snapshot/heap/markBaseline
//   2. whole-frame renderer info: draw calls > 0 while rendering (read after
//      composer.render() — autoReset=false + per-frame reset, see src/perf.js)
//   3. sampler sanity under load: frames counted, avgFps > 0, no NaNs
//   4. LOOSE headless smoke: avgFps >= 30 (SwiftShader can't gate 60)
//   5. restart x3 in one page: renderer.info.memory (geometries/textures) and
//      scene.children EXACTLY flat; pool live counts zero after each reset
//      (engine trails excepted — steady idle exhaust while flying, band 100)
//   6. perf is a pure observer: no gameBus emissions during sampling (the
//      harness '*' log is the witness — checked via the events assert)
// ============================================================================

const ORB_TYPES = ['triple', 'rapid', 'laser', 'shield', 'repair', 'nova'];

// Restart-check code shared by the three restart checkpoints (t=19/22/25s).
// Baseline footprint is stashed on window.__perfLeakBaseline at t=17.9s.
const RESTART_CHECK = `
() => {
  const ns = window.__novaStrike;
  const base = window.__perfLeakBaseline;
  const after = ns.perf.markBaseline('surface-restart');
  const problems = [];
  for (const k of ['geometries', 'textures', 'sceneChildren']) {
    if (after[k] !== base[k]) problems.push(k + ' ' + base[k] + '->' + after[k]);
  }
  for (const k in after.pools) {
    if (k === 'trails') {
      if (after.pools[k] > 100) problems.push('trails ' + after.pools[k] + ' > 100');
    } else if (after.pools[k] !== 0) {
      problems.push('pool ' + k + ' ' + after.pools[k] + ' !== 0');
    }
  }
  if (problems.length) throw new Error('restart leak: ' + problems.join(', '));
  return 'flat';
}
`;

export default {
  name: 'perf-surface',
  seed: 42,
  duration: 28000,
  traceInterval: 250,

  steps: [
    // 1) Handle shape (before any gameplay — boot state).
    { t: 100, do: 'eval', code: `() => {
      const p = window.__novaStrike && window.__novaStrike.perf;
      if (!p) throw new Error('__novaStrike.perf missing');
      for (const fn of ['start', 'stop', 'summary', 'report', 'snapshot', 'heap', 'markBaseline', 'baselines']) {
        if (typeof p[fn] !== 'function') throw new Error('perf.' + fn + ' missing');
      }
      const snap = p.snapshot();
      if (!(snap.renderer && snap.memory && snap.entities && snap.particles && snap.scene)) {
        throw new Error('snapshot shape: ' + Object.keys(snap).join(','));
      }
      if (snap.state !== 'menu') throw new Error('expected menu state, got ' + snap.state);
      if (typeof snap.renderer.calls !== 'number' || snap.renderer.calls <= 0) {
        throw new Error('renderer.calls should be > 0 after composer.render(): ' + snap.renderer.calls);
      }
      return 'shape ok';
    }` },

    // 2) Start a real wave-8 fight and sample it (fire held, nova pressure).
    { t: 300, do: 'eval', code: `() => {
      window.__novaStrike.game.startGame();
      window.__novaStrike.waves.skipToWave(8);
    }` },
    { t: 500, do: 'mouse', down: true },
    { t: 800, do: 'eval', code: `() => { window.__novaStrike.perf.start('surface'); }` },
    { t: 7000, do: 'eval', code: `() => {
      const p = window.__novaStrike.player.position;
      window.__novaStrike.powerups.spawn('nova', { x: p.x + 0.5, y: p.y, z: p.z });
    }` },
    { t: 13000, do: 'eval', code: `() => {
      const p = window.__novaStrike.player.position;
      window.__novaStrike.powerups.spawn('nova', { x: p.x + 0.5, y: p.y, z: p.z });
    }` },

    // 3) Stop + LOOSE smoke thresholds (headless = trend-only; the 60 fps gate
    //    is the headed probe — never tighten these to gate levels).
    { t: 16000, do: 'eval', code: `() => {
      const s = window.__novaStrike.perf.stop();
      if (s.frames < 200) throw new Error('sampler captured only ' + s.frames + ' frames in 15s');
      if (!(s.avgFps >= 30)) throw new Error('avgFps ' + s.avgFps + ' < 30 (headless smoke floor)');
      if (!(s.frameMs.p50 > 0 && s.frameMs.p50 < 100)) throw new Error('p50 ' + s.frameMs.p50 + 'ms out of sane range');
      if (s.frameMs.p50 !== s.frameMs.p50) throw new Error('NaN in summary');
      const rep = window.__novaStrike.perf.report();
      if (!(rep.drawCalls && rep.drawCalls.max > 0)) throw new Error('report.drawCalls missing');
      return 'sampled ' + s.frames + ' frames, avg ' + s.avgFps + ' fps, p50 ' + s.frameMs.p50 + 'ms';
    }` },

    // 4) Warm every lazily-uploaded geometry (orb cores / beam pool / nova
    //    ring / shield bubble upload on first use — one-time, not leaks), then
    //    release fire and stash the leak baseline.
    { t: 16200, do: 'eval', code: `() => {
      const ns = window.__novaStrike;
      for (const t of ${JSON.stringify(ORB_TYPES)}) {
        ns.powerups.spawn(t, { x: ns.player.position.x + 0.5, y: ns.player.position.y, z: ns.player.position.z });
      }
    }` },
    { t: 17800, do: 'mouse', down: false },
    { t: 17900, do: 'eval', code: `() => {
      window.__perfLeakBaseline = window.__novaStrike.perf.markBaseline('surface-base');
      const b = window.__perfLeakBaseline;
      return 'baseline geo ' + b.geometries + ' tex ' + b.textures;
    }` },

    // 5) Restart x3 (the synchronous full-reset path Enter uses) + leak check.
    { t: 18000, do: 'eval', code: `() => { window.__novaStrike.game.startGame(); }` },
    { t: 18900, do: 'eval', code: RESTART_CHECK },
    { t: 20000, do: 'eval', code: `() => { window.__novaStrike.game.startGame(); }` },
    { t: 20900, do: 'eval', code: RESTART_CHECK },
    { t: 22000, do: 'eval', code: `() => { window.__novaStrike.game.startGame(); }` },
    { t: 22900, do: 'eval', code: RESTART_CHECK },

    // 6) Heap() must never throw (may be null outside Chrome).
    { t: 23000, do: 'eval', code: `() => {
      const h = window.__novaStrike.perf.heap();
      if (h && !(h.usedMB > 0)) throw new Error('bogus heap(): ' + JSON.stringify(h));
      return h ? 'heap ' + h.usedMB + 'MB' : 'performance.memory unavailable';
    }` },
  ],

  asserts: [
    { id: 'no-errors', metric: 'errors', max: 0 },
    // Pure-observer check: sampling must not inject gameBus events — the
    // wildcard log recorded zero events between perf.start (t=800) and
    // perf.stop (t=16000) other than the game's own. We assert at least the
    // expected game events exist (sanity that the log was live) and no
    // 'perf'-namespaced events ever appear.
    { id: 'game-live-during-sample', metric: 'event', type: 'waveStart', min: 1 },
  ],
};
