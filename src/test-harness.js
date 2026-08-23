// ============================================================================
// TEST HARNESS — scripted timeline runner + trace/events/screenshots (DEV ONLY)
// ----------------------------------------------------------------------------
// The QA tester cannot play the game interactively (by the time the next
// action is planned, the game has moved on). This harness lets a script drive
// the REAL game in real time and collects artifacts for offline inspection:
//
//   window.__novaTest.run(script)   → runId    (starts at the next frame)
//   window.__novaTest.status()      → { running, runId, name, t, duration }
//   window.__novaTest.result(runId) → full results object (null until finished)
//   window.__novaTest.wait(runId)   → Promise<runId> when the run finishes
//   window.__novaTest.stop(runId)   → abort (releases ALL held inputs)
//
// A script is a timeline of steps ({t, do:'key'|'mouse'|'eval', …}); the
// harness injects REAL DOM events (window keydown/keyup with proper `code`,
// canvas mousedown/mouseup bubbling to window) so the game's actual input
// path (src/input.js, src/game.js) is exercised. While the timeline runs it:
//   • samples a state TRACE every traceInterval ms (positions, hull, wave…)
//   • logs every gameBus event as {t, type, data} (src/events.js gameBus)
//   • QUEUES screenshots in an afterRender hook (same JS task as the render);
//     the external runner (test/run.mjs) drains the queue and captures
//     FULL-PAGE PNGs (canvas + DOM HUD) via Playwright, then stamps the
//     actual capture time back with markShotCaptured()
//   • records window 'error' + 'unhandledrejection' as {t, message}
//
// Design rules:
//   • OBSERVER + injector only — no gameplay logic changes.
//   • Zero per-frame cost when idle: main.js calls frame()/afterRender(),
//     each begins with a single `active` check and returns.
//   • DEV-only: main.js guards instantiation with import.meta.env.DEV, which
//     Vite replaces with `false` in production builds — the module is then
//     tree-shaken out entirely (verify: grep __novaTest dist/ → no matches).
//
// Full documentation: docs/TESTING.md
// ============================================================================

import * as THREE from 'three';
import { setSeed } from './rng.js';
import { gameBus } from './events.js';

// --- Friendly key name → KeyboardEvent.code -----------------------------------
const KEY_NAMES = {
  space: 'Space', enter: 'Enter', escape: 'Escape', esc: 'Escape', tab: 'Tab',
  backspace: 'Backspace', delete: 'Delete', insert: 'Insert',
  shift: 'ShiftLeft', leftshift: 'ShiftLeft', ctrl: 'ControlLeft',
  control: 'ControlLeft', alt: 'AltLeft', capslock: 'CapsLock',
  arrowup: 'ArrowUp', arrowdown: 'ArrowDown',
  arrowleft: 'ArrowLeft', arrowright: 'ArrowRight',
};

function codeFor(name) {
  const k = String(name).toLowerCase();
  if (KEY_NAMES[k]) return KEY_NAMES[k];
  if (/^[a-z]$/.test(k)) return 'Key' + k.toUpperCase();
  if (/^[0-9]$/.test(k)) return 'Digit' + k;
  // Already code-ish ('KeyW', 'Digit1', 'ArrowLeft', 'NumpadEnter'…)
  return k.charAt(0).toUpperCase() + k.slice(1);
}

const r2 = (v) => Math.round(v * 100) / 100;

export function initHarness({ renderer } = {}) {
  // Belt-and-braces: even if a stale reference keeps this module in a prod
  // bundle, refuse to install the debug handle.
  if (!import.meta.env.DEV) return null;

  const canvas = renderer ? renderer.domElement : null;
  let active = null;          // the one live run (or null)
  let counter = 0;            // runId source
  const archive = new Map();  // runId → run record (finished or active)
  const ARCHIVE_MAX = 16;

  // --- Error capture (always installed in dev; only recorded during a run) -----
  function onError(e) {
    if (active) active.errors.push({ t: Math.round(active.curT), message: `error: ${e.message}` });
  }
  function onRejection(e) {
    const reason = e.reason && e.reason.message ? e.reason.message : String(e.reason);
    if (active) active.errors.push({ t: Math.round(active.curT), message: `unhandledrejection: ${reason}` });
  }
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);

  // --- State sampling (reads live state via window.__novaStrike) ----------------
  const _camDir = new THREE.Vector3();
  function sample(ns, t, now) {
    const { game, combat, player, projectiles, enemies, waves, powerups } = ns;
    const sample = {
      t,
      ft: r2(now), // actual performance.now() — dt from ft is frame-true (t is the nominal boundary)
      state: game.state,
      player: {
        x: r2(player.position.x), y: r2(player.position.y), z: r2(player.position.z),
        vx: r2(player.velocity.x), vy: r2(player.velocity.y), vz: r2(player.velocity.z),
        hull: r2(player.hull), alive: player.alive,
        weapon: projectiles.getPlayerWeaponMode(),
      },
      score: combat.score,
      combo: combat.comboMultiplier,
      kills: combat.killsTotal,
      highScore: game.highScore,
      wave: { n: waves.current, label: waves.label, phase: waves.phase, remaining: waves.remaining() },
      enemies: [],
      shots: { player: [], enemy: [], beams: 0 },
    };

    // Actual camera pose + view direction → exact frustum/contrast projection
    // in offline analysis (no model of the chase camera needed).
    if (ns.camera) {
      const c = ns.camera;
      c.getWorldDirection(_camDir);
      sample.cam = {
        x: r2(c.position.x), y: r2(c.position.y), z: r2(c.position.z),
        dx: r2(_camDir.x), dy: r2(_camDir.y), dz: r2(_camDir.z),
      };
    }

    // Phase 3: shield charges, timed power-up remaining, live orb positions
    if (powerups) sample.powerups = powerups.traceState();

    for (const type in enemies.byType) {
      const list = enemies.byType[type];
      for (let i = 0; i < list.length; i++) {
        const rec = list[i];
        if (!rec.active) continue;
        sample.enemies.push({
          type, id: rec.id,
          x: r2(rec.position.x), y: r2(rec.position.y), z: r2(rec.position.z), hp: r2(rec.hp),
        });
      }
    }
    const shotsInto = (pool, out) => {
      for (let i = 0; i < pool.length; i++) {
        const s = pool[i];
        if (!s.active) continue;
        out.push({ x: r2(s.position.x), y: r2(s.position.y), z: r2(s.position.z) });
      }
    };
    shotsInto(projectiles.playerShots, sample.shots.player);
    shotsInto(projectiles.enemyShots, sample.shots.enemy);
    for (let i = 0; i < projectiles.beams.length; i++) {
      if (projectiles.beams[i].active) sample.shots.beams++;
    }
    return sample;
  }

  function finalSnapshot(ns) {
    const { game, combat, player, waves, projectiles, powerups } = ns;
    return {
      state: game.state,
      score: combat.score,
      highScore: game.highScore,
      hull: r2(player.hull),
      wave: waves.current,
      kills: combat.killsTotal,
      weapon: projectiles.getPlayerWeaponMode(),
      shield: powerups ? powerups.shieldCharges : 0,
      activeTimed: powerups && powerups.activeTimed ? powerups.activeTimed.type : null,
      orbs: powerups ? powerups.activeOrbCount() : 0,
    };
  }

  // --- Event payload clone (rounds floats, survives Vector3 via toJSON) ---------
  function cloneData(v) {
    try {
      return JSON.parse(JSON.stringify(v, (k, val) => (typeof val === 'number' ? r2(val) : val)));
    } catch {
      return { repr: String(v) };
    }
  }

  // --- Input injection (real DOM events through the game's own listeners) -------
  function pressKey(run, key, down) {
    const code = codeFor(key);
    window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', {
      code, key: String(key), bubbles: true, cancelable: true,
    }));
    if (down) run.heldKeys.add(code);
    else run.heldKeys.delete(code);
  }

  function pressMouse(run, down) {
    if (!canvas) throw new Error('no renderer canvas — mouse steps need initHarness({ renderer })');
    // input.js/game.js listen for mousedown/mouseup on window; dispatch on the
    // CANVAS with bubbles:true so the event travels the real DOM path upward.
    canvas.dispatchEvent(new MouseEvent(down ? 'mousedown' : 'mouseup', {
      button: 0, bubbles: true, cancelable: true,
    }));
    run.heldMouse = down;
  }

  function evalCode(codeStr) {
    // Accepts an expression / arrow-function source, e.g.
    //   "() => window.__novaStrike.waves.skipToWave(4)"
    //   "window.__novaStrike.game.startGame()"
    try {
      const fn = new Function(`return (${codeStr});`);
      const value = fn();
      return typeof value === 'function' ? value() : value;
    } catch (err) {
      if (err instanceof SyntaxError) return new Function(codeStr)();
      throw err;
    }
  }

  function execStep(run, step, t) {
    switch (step.do) {
      case 'key':
        if (typeof step.key !== 'string') throw new Error('key step needs a `key` string');
        if (typeof step.down !== 'boolean') throw new Error('key step needs `down: true|false`');
        pressKey(run, step.key, step.down);
        break;
      case 'mouse':
        if (typeof step.down !== 'boolean') throw new Error('mouse step needs `down: true|false`');
        pressMouse(run, step.down);
        break;
      case 'eval':
        if (typeof step.code !== 'string') throw new Error('eval step needs a `code` string');
        evalCode(step.code);
        break;
      default:
        throw new Error(`unknown step type do: ${JSON.stringify(step.do)}`);
    }
  }

  // --- Held-input release (stop() and natural finish both funnel here) ----------
  function releaseHeld(run) {
    for (const code of run.heldKeys) {
      window.dispatchEvent(new KeyboardEvent('keyup', {
        code, key: code, bubbles: true, cancelable: true,
      }));
    }
    run.heldKeys.clear();
    if (run.heldMouse) {
      run.heldMouse = false;
      try {
        canvas && canvas.dispatchEvent(new MouseEvent('mouseup', {
          button: 0, bubbles: true, cancelable: true,
        }));
      } catch { /* canvas gone — nothing held anymore */ }
    }
  }

  // --- Run lifecycle --------------------------------------------------------------
  function finish(aborted) {
    const run = active;
    if (!run) return;
    active = null;
    releaseHeld(run);
    run.offBus();
    // Queue any shots that never came due (scheduled at/after duration):
    // afterRender() will no longer run for this run, so they must be queued
    // here or they would be lost. The runner captures them on the next frame.
    for (let i = run.nextShot; i < run.shotQueue.length; i++) queueShot(run, run.shotQueue[i]);
    run.endedAt = new Date().toISOString();
    run.aborted = !!aborted;
    const ns = window.__novaStrike;
    run.final = ns ? finalSnapshot(ns) : null;
    console.info(
      `[novaTest] run ${run.runId} "${run.name}" ${aborted ? 'ABORTED' : 'finished'}`
      + ` — ${run.trace.length} trace samples, ${run.events.length} events,`
      + ` ${run.screenshots.length} screenshots, ${run.errors.length} errors`,
    );
    run.resolveWait(run.runId);
  }

  function validate(script) {
    if (!script || typeof script !== 'object') throw new Error('run(script): script must be an object');
    if (script.steps !== undefined && !Array.isArray(script.steps)) throw new Error('script.steps must be an array');
    if (script.screenshots !== undefined && !Array.isArray(script.screenshots)) throw new Error('script.screenshots must be an array');
    for (const s of script.steps || []) {
      if (typeof s.t !== 'number') throw new Error(`step missing numeric t: ${JSON.stringify(s)}`);
    }
    for (const s of script.screenshots || []) {
      if (typeof s.t !== 'number') throw new Error(`screenshot missing numeric t: ${JSON.stringify(s)}`);
    }
  }

  function run(script) {
    if (active) {
      throw new Error(
        `[novaTest] run "${active.name}" (${active.runId}) is still running — `
        + `call stop("${active.runId}") first, or wait for it to finish`,
      );
    }
    validate(script);
    if (!window.__novaStrike || !window.__novaStrike.game) {
      throw new Error('[novaTest] game not booted yet — wait for window.__novaStrike');
    }

    const runId = `run-${++counter}`;
    const record = {
      runId,
      name: typeof script.name === 'string' && script.name ? script.name : runId,
      seed: typeof script.seed === 'number' ? script.seed : null,
      duration: typeof script.duration === 'number' && script.duration > 0 ? script.duration : 30000,
      traceInterval: typeof script.traceInterval === 'number' && script.traceInterval >= 16 ? script.traceInterval : 100,
      steps: (script.steps || []).map((s) => ({ ...s })).sort((a, b) => a.t - b.t),
      shotQueue: (script.screenshots || [])
        .map((s, i) => ({ t: s.t, id: typeof s.id === 'string' && s.id ? s.id : `shot-${i + 1}` }))
        .sort((a, b) => a.t - b.t),
      events: [],
      trace: [],
      screenshots: [],
      errors: [],
      startedAt: null,
      endedAt: null,
      aborted: false,
      final: null,
      // timeline cursor state
      started: false,
      startNow: 0,
      curT: 0,
      nextStep: 0,
      nextTrace: 0,
      nextShot: 0,
      heldKeys: new Set(),
      heldMouse: false,
      offBus: null,
      resolveWait: null,
    };
    record.wait = new Promise((resolve) => { record.resolveWait = resolve; });

    // Global bus → timestamped log ('*' sees every gameBus emit).
    record.offBus = gameBus.on('*', (type, data) => {
      record.events.push({ t: Math.round(record.curT), type, data: cloneData(data) });
    });

    active = record;
    archive.set(runId, record);
    if (archive.size > ARCHIVE_MAX) {
      // Drop the oldest FINISHED record (never the active one).
      for (const key of archive.keys()) {
        if (key !== active.runId) { archive.delete(key); break; }
      }
    }
    console.info(`[novaTest] run ${runId} "${record.name}" starting (${record.duration}ms, seed ${record.seed ?? 'none'})`);
    return runId;
  }

  function status() {
    if (!active) return { running: false, runId: null, name: null, t: null, duration: null };
    return {
      running: true,
      runId: active.runId,
      name: active.name,
      t: Math.round(active.curT),
      duration: active.duration,
    };
  }

  function result(runId) {
    const record = archive.get(runId);
    if (!record || record === active) return null; // unknown or unfinished
    return {
      runId: record.runId,
      name: record.name,
      seed: record.seed,
      duration: record.duration,
      traceInterval: record.traceInterval,
      startedAt: record.startedAt,
      endedAt: record.endedAt,
      aborted: record.aborted,
      events: record.events,
      trace: record.trace,
      screenshots: record.screenshots,
      errors: record.errors,
      final: record.final,
    };
  }

  function wait(runId) {
    const record = archive.get(runId);
    if (!record) return Promise.reject(new Error(`[novaTest] unknown runId ${runId}`));
    return record.wait;
  }

  function stop(runId) {
    if (!active) return false;
    if (runId !== undefined && runId !== active.runId) return false;
    finish(true);
    return true;
  }

  // --- Frame hooks (called from the main loop; zero cost when idle) ---------------
  function frame(_dt, now) {
    const run = active;
    if (!run) return;

    if (!run.started) {
      run.started = true;
      run.startNow = now;
      run.startedAt = new Date().toISOString();
      // Seed BEFORE the first step executes so a t=0 startGame step (and every
      // gameplay decision after it) is reproducible.
      if (run.seed !== null) setSeed(run.seed);
    }
    const t = now - run.startNow;
    run.curT = t;

    // Steps fire in order as t crosses their timestamp. Dispatch is
    // synchronous, so a keydown injected here is seen by this frame's
    // game.update() (harness.frame runs BEFORE the game systems in the loop).
    while (run.nextStep < run.steps.length && run.steps[run.nextStep].t <= t) {
      const step = run.steps[run.nextStep++];
      try {
        execStep(run, step, t);
      } catch (err) {
        run.errors.push({ t: Math.round(t), message: `step ${step.do}@${step.t}ms: ${err && err.message}` });
      }
    }

    // Trace: sample on each traceInterval boundary the run has crossed.
    while (run.nextTrace <= t && run.nextTrace <= run.duration) {
      run.trace.push(sample(window.__novaStrike, run.nextTrace, now));
      run.nextTrace += run.traceInterval;
    }

    if (t >= run.duration) finish(false);
  }

  // --- Screenshot queue -----------------------------------------------------------
  // The in-page canvas.toDataURL() only captures the WebGL canvas — the DOM
  // HUD overlay is lost. Instead we QUEUE each due shot here (same JS task as
  // the render, so the frame it refers to is unambiguous) and the external
  // runner (test/run.mjs) drains the queue and takes a FULL-PAGE screenshot
  // with Playwright, stamping the real capture time back via
  // markShotCaptured().
  const pendingShots = []; // { runId, id, t } — FIFO, drained by the runner

  function queueShot(run, shot) {
    run.screenshots.push({ t: shot.t, id: shot.id, capturedAt: null });
    pendingShots.push({ runId: run.runId, id: shot.id, t: shot.t });
  }

  function takePendingShot() {
    return pendingShots.shift() || null;
  }

  function markShotCaptured(runId, id) {
    const record = archive.get(runId);
    const shot = record && record.screenshots.find((s) => s.id === id);
    if (!record || !shot) return false;
    shot.capturedAt = r2(performance.now() - record.startNow);
    return true;
  }

  function afterRender(now) {
    const run = active;
    if (!run || !run.started) return;
    const t = now - run.startNow;

    while (run.nextShot < run.shotQueue.length && run.shotQueue[run.nextShot].t <= t) {
      queueShot(run, run.shotQueue[run.nextShot++]);
    }
  }

  window.__novaTest = {
    run, status, result, wait, stop,
    takePendingShot, markShotCaptured, // screenshot queue (drained by test/run.mjs)
    bus: gameBus,
  };
  console.info('[novaTest] harness ready — window.__novaTest (see docs/TESTING.md)');

  return { frame, afterRender };
}
