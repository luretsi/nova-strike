# Nova Strike — Scripted Test Harness

The game is real-time and unforgiving: an interactive QA agent cannot plan its
next action before the game has moved on (usually to game-over). The harness
removes the human/agent from the loop — the tester writes a **timeline script**,
the harness executes it **in real time inside the live page** through the
game's real input path, and afterwards the tester inspects three artifacts:

1. **State trace** — object coordinates + gameplay counters sampled at fixed
   intervals (default 100 ms).
2. **Event log** — every game-facing event (player hit, enemy killed, wave
   start, state change…) timestamped relative to the run.
3. **Screenshots** — full-page PNG captures (canvas + DOM HUD) at predefined
   timeline moments. The harness queues each due shot in the render task; the
   runner (test/run.mjs) captures it with Playwright and stamps the actual
   capture time back (`capturedAt`).

Plus a captured **error log** (window `error` + `unhandledrejection` during the
run) and a **final state snapshot**.

Everything is DEV-only: `window.__novaTest` is created when
`import.meta.env.DEV` (Vite replaces the flag; the production bundle contains
no harness code at all).

---

## Script format

A script is a plain serializable object:

```js
{
  name: "wave1-basics",       // required-ish: names test-runs/<name>/
  seed: 1234,                 // optional → rng.setSeed(seed) at run start
  duration: 30000,            // ms, default 30000
  traceInterval: 100,         // ms, default 100 (min 16)
  screenshots: [              // optional; captured at (first frame ≥) t
    { t: 300, id: "menu" },
    { t: 5000, id: "wave1-mid" },
  ],
  steps: [                    // the timeline; fired in order as t crosses them
    { t: 0,    do: "key",   key: "enter", down: true },
    { t: 400,  do: "key",   key: "space", down: true },
    { t: 4000, do: "key",   key: "space", down: false },
    { t: 5000, do: "key",   key: "w",     down: true },
    { t: 6000, do: "key",   key: "w",     down: false },
    { t: 8000, do: "mouse", down: true },
    { t: 9000, do: "mouse", down: false },
    { t: 10000, do: "eval", code: "() => window.__novaStrike.waves.skipToWave(4)" },
  ],
  asserts: [                  // optional; evaluated after the run (see "Asserts")
    { id: "no-errors", metric: "errors", max: 0 },
  ],
}
```

### Step types

| `do`       | fields                | effect                                                                                                                                    |
|------------|-----------------------|-------------------------------------------------------------------------------------------------------------------------------------------|
| `"key"`    | `key`, `down`         | Dispatches a **real** `keydown`/`keyup` on `window` with the proper `KeyboardEvent.code` — `src/input.js` and `src/game.js` see it exactly as if typed. |
| `"mouse"`  | `down`                | Dispatches `mousedown`/`mouseup` (button 0) on the **canvas**, bubbling to `window` — the actual path `input.js`/`game.js` listen on. Note: the game uses mouse-button events, not pointer events, so the harness injects mouse events. |
| `"eval"`   | `code`                | Runs a string in the page. An expression or arrow-function source, e.g. `"() => window.__novaStrike.game.startGame()"`. Throwing evals are recorded in `errors`, not fatal. |

### Key names

Friendly lowercase names are mapped to `KeyboardEvent.code`:

- letters: `'w'` → `KeyW` … (single letter)
- digits: `'1'` → `Digit1` …
- `'space'`, `'enter'`, `'escape'`/`'esc'`, `'tab'`, `'backspace'`, `'delete'`, `'insert'`
- `'shift'` → `ShiftLeft`, `'ctrl'` → `ControlLeft`, `'alt'` → `AltLeft`
- `'arrowleft'`, `'arrowright'`, `'arrowup'`, `'arrowdown'`
- anything else passes through capitalised (already a code, e.g. `'KeyQ'`, `'NumpadEnter'`)

Gameplay bindings (see `TUNING.INPUT`): WASD/arrows move, Space or mouse-0
fires, Enter confirms (menu start / game-over restart).

---

## `window.__novaTest` API

| call                     | returns | notes                                                                                          |
|--------------------------|---------|------------------------------------------------------------------------------------------------|
| `run(script)`            | `runId` | Starts the timeline at the **next frame**. Throws a clear error if a run is already active.    |
| `status()`               | `{ running, runId, name, t, duration }` | Live progress; `t` is ms since run start.                                     |
| `result(runId)`          | results object or `null` | `null` while running or unknown. `screenshots[i].capturedAt` = actual capture time (ms). |
| `wait(runId)`            | `Promise<runId>` | Resolves when the run finishes (naturally, `duration` reached, or `stop`).       |
| `stop(runId)`            | `boolean` | Aborts the running run if the id matches (or is omitted). **Releases every held input first.** |
| `takePendingShot()`      | `{ runId, id, t }` or `null` | Next queued screenshot — drained by test/run.mjs (full-page capture).          |
| `markShotCaptured(runId, id)` | `boolean` | Stamps the actual capture time (`capturedAt`) onto the queued shot.            |
| `bus`                    | emitter  | The `gameBus` itself — for ad-hoc subscriptions during interactive debugging.                  |

### Results object

```js
{
  runId, name, seed, duration, traceInterval, startedAt, endedAt, aborted,
  events:     [ { t, type, data }, … ],
  trace:      [ sample, … ],               // shape below, one per traceInterval
  screenshots:[ { t, id, capturedAt }, … ],// capturedAt = actual capture ms (runner writes the PNG)
  errors:     [ { t, message }, … ],       // window error/unhandledrejection + step/eval failures
  final: { state, score, highScore, hull, wave, kills },
}
```

Trace sample (all numbers rounded to 2 decimals):

```js
{
  t: 5300,
  ft: 5312.4,                                        // actual performance.now() — dt from ft is frame-true
  state: "playing",                                  // menu | playing | gameover
  player: { x, y, z, vx, vy, vz, hull, alive, weapon }, // weapon: default|triple|rapid|laser
  score, combo, kills, highScore,
  wave:  { n, label, phase, remaining },             // phase: idle|banner|active|endDelay|breather
  enemies: [ { type, id, x, y, z, hp }, … ],         // live units only
  shots:  { player: [{x,y,z}…], enemy: [{x,y,z}…], beams: n },
  cam:  { x, y, z, dx, dy, dz },                     // actual camera pose + view direction
  powerups: {                                        // Phase 3 (undefined pre-boot order)
    shield: 2,                                       // charges remaining (0 = none)
    timed: [ { type: "rapid", remaining: 5.4 } ],    // active timed weapon + seconds left
    orbs: [ { type: "repair", x, y, z }, … ],        // live drop orbs (magnet test: watch these converge)
  },
}
```

The `final` snapshot additionally carries `weapon`, `shield`, `activeTimed` and
`orbs` (count) after Phase 3.

---

## Game bus events

All emissions live on `gameBus` (`src/events.js`), payload = one plain object.
Per-system emitters (`waves.onWaveStart`, `combat.on('kill')`, …) are
unchanged — these are additional, game-facing.

| event              | payload                              | emitted from / when                                    |
|--------------------|--------------------------------------|--------------------------------------------------------|
| `stateChange`      | `{ from, to }`                       | `game.js` — `menu→playing`, `playing→gameover`         |
| `restart`          | `{ wave }`                            | `game.js` — a start issued from the game-over screen   |
| `waveStart`        | `{ n, label }`                        | `waves.js` — banner goes up (also via `skipToWave`)    |
| `waveComplete`     | `{ n }`                               | `waves.js` — field cleared + endDelay elapsed          |
| `playerHit`        | `{ dmg, hull, cause }`                | `combat.js` — damage applied (cause: shot/contact…)    |
| `playerDeath`      | `{ score, x, y, z }`                   | `combat.js` — hull reached 0; position for death FX/shake |
| `enemyKilled`      | `{ type, score, combo, x, y, z }`     | `combat.js` — non-exit kill; score = awarded points at the current combo; kill position for proximity FX/shake |
| `comboStep`        | `{ from, to, reason }`                | `combat.js` — multiplier changed; reason: `kill` / `decay` / `hit` |
| `drop`             | `{ type, x, y, z }`                   | `combat.js` — drop rolled on a kill → `powerups.js` spawns an orb |
| `powerupPicked`    | `{ type }`                            | `powerups.js` — orb collected (effect applied)         |
| `powerupExpired`   | `{ type, reason }`                    | `powerups.js` — timed weapon ended; reason `expired` \| `replaced` (a different timed weapon was picked) |
| `shieldHit`        | `{ remaining }`                       | `combat.js` — hit absorbed by a shield charge (hull untouched, no combo reset) |
| `shieldBroken`     | `{}`                                  | `powerups.js` — last shield charge consumed            |
| `enemyChargeTelegraph` | `{ type, x, y, z }`               | `enemies.js` — heavy begins a charge-shot wind-up (glow + rising `chargeTelegraph` SFX for `ENEMIES.heavy.charge.telegraph` s; `type` is always `'heavy'`) |
| `repaired`         | `{ before, after }`                   | `powerups.js` — Repair picked (+30 hull, clamped)      |
| `novaFired`        | `{ kills }`                           | `powerups.js` — Nova picked: all active enemies killed via the normal scoring path + all enemy shots destroyed |

---

## Tester workflow (Playwright glue)

A ready-made runner exists — **`test/run.mjs`** (uses the `playwright-core`
devDependency + local Chrome):

```sh
node test/run.mjs wave1-kills.js          # test/scripts/<name>.js
node test/run.mjs wave1-kills restart-loop boot-menu   # several, one page each
```

It writes `test-runs/<name>/result.json` (events, final, screenshots as file
refs, `metrics`, `asserts`, `pass`), `test-runs/<name>/trace.log` (one line
per trace sample — format below), and `test-runs/<name>/<id>.png` (full page)
for each capture. Process exit code is 0 iff every script passed.

Raw glue, if you roll your own:

```js
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();
await page.goto('http://localhost:5173');
await page.waitForFunction(() => window.__novaStrike && window.__novaStrike.game);

const script = (await import('./test/scripts/wave1-kills.js')).default;
const runId = await page.evaluate((s) => window.__novaTest.run(s), script);

// Completion is awaitable in ONE evaluate round-trip (recommended — polling
// status() in a loop also works):
const result = await page.evaluate(
  (rid) => window.__novaTest.wait(rid).then(() => window.__novaTest.result(rid)),
  runId,
);

// Screenshots: the harness queues due shots; drain + capture full-page:
for (;;) {
  const shot = await page.evaluate(() => window.__novaTest.takePendingShot());
  if (!shot) break;
  await page.screenshot({ path: `${shot.id}.png`, fullPage: true });
  await page.evaluate(
    ({ runId, id }) => window.__novaTest.markShotCaptured(runId, id),
    shot,
  );
}
await browser.close();
```

Rules of thumb:

- **One script per page load** for reproducibility (fresh boot → menu → run).
  For back-to-back runs in one page, start the script with
  `{ t: 0, do: 'eval', code: '() => window.__novaStrike.game.startGame()' }`
  which resets every subsystem deterministically.
- `duration` is wall time of the run; steps scheduled beyond it never fire
  (and are not errors). Screenshots scheduled at/after `duration` are queued
  when the run finishes and captured on the next frame.
- Held inputs (keys still down, mouse) are force-released when the run ends or
  is stopped — the page is never left with a stuck Space.

---

## trace.log format

`result.json` references the trace instead of embedding it (`trace: { file:
"trace.log", samples: N }`) — at 50 ms intervals the trace can be megabytes.
One compact line per sample, 1-decimal numbers:

```
# novaTest trace — <name> (runId <id>)
# seed=<n> duration=<ms> interval=<ms> samples=<n>
# started=<iso> ended=<iso>
# t=nominal ms ft=actual frame ms | state wave hull score kills | player=(x,y,z) cam=(x,y,z)->(dx,dy,dz) | shots=player/enemy
# units: d=drone f=fighter h=heavy a=asteroid  <type><id>(x,y,z,hp)   P(x,y,z)=player shot   E(x,y,z)=enemy shot
t=5300 ft=5312.4 state=playing wave=4 hull=87.5 score=1200 kills=7 player=(2.1,0.0,0.0) cam=(1.9,2.1,7.4)->(-0.02,-0.03,-1.00) shots=3/2 | d12(-4.2,1.1,-38.5,25.0) f21(3.3,0.4,-52.2,40.0) h31(0.0,0.0,-71.9,120.0) a41(8.8,-2.2,-29.4,60.0) P(1.9,1.6,-33.1) E(-3.1,0.9,-21.7)
```

`test/metrics.mjs` exports `parseTraceLog(text)` for one-off probes.

---

## Metrics (built into the runner)

`test/run.mjs` computes `result.json.metrics` after every run, from the trace
+ `src/tuning.js` (imported directly — no mirrored constants):

- **`speeds`** — per `wave|type`: min/p50/p95/max m/s from consecutive
  samples matched by enemy id, dt from `ft` (frame-true). `expected` is the
  tuning-derived range (drone: z-speed + sine-weave peak + homing allowance;
  fighter: approach/exit z + strafe peak + tracking allowance; heavy:
  z-speed; asteroid: speedMin/Max·mul + lateral drift). `anomalies` counts
  below (< 0.5·lo) / above (> 1.5·hi) / fast (> 1.3·hi, informational).
- **`frustum`** — per sample, how many enemies project inside the camera
  frustum (pinhole projection with `TUNING.CAMERA.fov` + the sample's actual
  `cam` pose); aggregate `onScreenPct` + per-type counts.
- **`difficulty`** — firstHitAt, deathAt, ttd, survived, hits, damage, kills,
  maxWave, hull at 10/30/60 s.
- **`contrast`** — per captured screenshot: every on-screen enemy + up to 6
  shots each is projected onto the full-page PNG; a 120×120 px crop around
  each target is measured (mean/max luminance, bright fraction > 140) against
  a background ring; `byType` aggregates min/median/max contrast (0–1) and
  median brightFrac.

---

## Asserts

A script may declare `asserts: [{ id?, metric, … }]`; the runner evaluates
them after the run and records `{ id, pass, detail }` per assert. The script
passes iff every assert passes and `errors` is empty (with no asserts, the
script passes iff `errors` is empty).

| `metric`   | fields                     | passes when                                                        |
|------------|----------------------------|--------------------------------------------------------------------|
| `errors`   | `max` (default 0)          | `errors.length ≤ max`                                              |
| `speed`    | `wave`, `type`             | p50 ≥ 0.5·lo and p95 ≤ 1.1·hi of the expected range (transient catch-up spikes don't fail; sustained 2× speeds do) |
| `contrast` | `type`, `min`              | median contrast for that type ≥ `min`                              |
| `hull`     | `at`, `min`                | hull of the trace sample nearest `at` ≥ `min`                      |
| `ttd`      | `survived?`, `min?`, `max?`| death timing vs the run window (`survived: false` = must die)      |
| `final`    | `field`, `min?`/`max?`/`eq?` | final snapshot field check                                       |
| `event`    | `type`, `min?`/`max?`, `payload?`, `numberFields?`, `minGapMs?` | bus-event guard: counts events of `type` (default min 1 when no bounds), `payload` is a subset match (every key must strictly equal the event data's key), `numberFields` lists payload keys that must be finite numbers (shape check, tolerant of coordinate drift), `minGapMs` fails if any two consecutive events of the type are closer (duplicate-emission guard). Example: `{ metric: 'event', type: 'enemyChargeTelegraph', min: 1, payload: { type: 'heavy' }, numberFields: ['x','y','z'], minGapMs: 1600 }` |

Asserts must tolerate the run-to-run drift described in Determinism — the
built-in metrics already do (ranges, medians, windows; never exact
floats/timestamps).

---

## Determinism

- `seed` in the script calls `rng.setSeed(seed)` at the first frame of the run
  (before the first step, before any gameplay draw).
- **Same seed → same game decisions**: spawn positions, formation jitter,
  phases, asteroid variants/drift/spin, drop rolls, burst lengths all come
  from seeded mulberry32 streams (`src/rng.js`).
- rng.js uses **per-decision-family streams** (`spawnRng`, `dropRng`,
  `burstRng`): the sim runs on real frame dt, so draws from different systems
  can interleave in a slightly different order between runs — separate
  streams keep each family's values stable regardless of interleaving.
  Cosmetic randomness (weapon spread jitter, muzzle-flash spin, starfield)
  lives on never-reseeded streams so it can never shift a gameplay decision.
- Exact **event timestamps may drift** (a marginal kill can land a volley
  earlier/later — weapon jitter is deliberately non-reproducible) and exact
  **coordinates may drift** slightly (variable frame `dt`; no fixed timestep
  by design). Observed drift on identical seeds: kill timing up to ~1 s,
  drop positions up to ~1.4 m (the `compare-drops` checker tolerates 1.5 m
  per axis), everything else frame-tight. Drop assertions compare event
  sequences + positions within that 1.5 m per-axis tolerance; never assert
  on exact floats/timestamps.
- Default (no seed) behaviour is identical to the old `Math.random()` usage:
  streams are seeded from `Date.now()` at load.

---

## Extending

**Add a bus event** — emit at the source next to the existing logic:

```js
import { gameBus } from '../events.js';
gameBus.emit('novaFired', { x, y, z, radius });
```

That's all — the harness subscribes with the `'*'` wildcard and logs any new
event automatically. Add the payload shape to the table above.

**Add a step type** — in `src/test-harness.js`, add a case to `execStep`:

```js
case 'pointerMove':
  canvas.dispatchEvent(new PointerEvent('pointermove', { clientX: step.x, clientY: step.y, bubbles: true }));
  break;
```

then document it in the step-type table (and, if it holds input state, release
it in `releaseHeld`).

**Reference scripts** live in `test/scripts/`: `boot-menu.js` (load → menu →
Enter), `wave1-kills.js` (fire + strafe + forced hit/combo reset; T5.1 also
asserts tutorial survivability, kill count, and a hull floor),
`restart-loop.js` (death → game-over → restart ×2), `wave4-telegraphs.js`
(skipToWave(4), screenshots timed to fighter/heavy telegraphs; T5.0 follow-up
asserts the live `enemyChargeTelegraph` event — payload shape + no duplicate
per wind-up — by releasing fire before sustained DPS kills the heavy),
`powerups-basic.js` (all 6 pickups, shield absorbs, magnet, timers, reset),
`powerups-nova.js` (nova clears a live wave → waveComplete),
`powerups-drops-a/b.js` (same seed twice → identical drop rolls),
`playfeel-speed.js` (wave-4 speed audit with speed asserts),
`playfeel-visibility.js` (frustum + contrast audit with contrast asserts),
`difficulty-passive.js` / `difficulty-active.js` (same seed, do-nothing vs
strate — TTD + hull-band asserts encoding the T5.1 balance arc),
`audio-surface.js` (audio regression: handle shape,
state(), mute persistence + M key, every SFX play-safe, no gameBus
emissions, soundtrack lifecycle — checks run as eval steps that throw on
failure, so a failed check lands in `errors` and fails `no-errors`),
`perf-surface.js` (T5.2 perf-handle regression: handle shape, whole-frame
draw calls > 0, LOOSE headless smoke avgFps ≥ 30, restart ×3 leaves
`renderer.info.memory` + scene children exactly flat — see
[Performance surface](#performance-surface-t52)).
`_*.js` files (e.g. `_w3-probe.js`, `_w5-probe.js`) are one-off T5.1 balance
probes, not part of the suite.

Debug handle for `eval` steps: `window.__novaStrike` exposes `game`, `combat`,
`player`, `projectiles`, `enemies`, `waves`, `powerups`, `hud`, `shake`, `fx`,
`audio`, `camera`, `tuning`, `perf`, `composer`, `bloomPass` — e.g.
`combat.damagePlayer(50)`, `combat.debugKillAll()`, `waves.skipToWave(4)`,
`projectiles.setPlayerWeaponMode('laser')`, `enemies.activeCount()`,
`powerups.spawn('shield', { x: 3, y: 0, z: -8 })` (force a drop orb; it drifts
and magnetizes like a real one), `powerups.shieldCharges`,
`powerups.activeTimed`, `powerups.activeOrbCount()`.

Audio: `window.__novaStrike.audio` —
`state()` → `{ supported, ctxState, muted, musicPlaying, musicTrack }`, where
`musicTrack` is `'menu'`, `1`–`10`, or `'gameOver'`,
`setMuted(bool)` (persists in localStorage `novastrike.muted`, mirrors the
state onto the persistent HUD mute chip `hud.setMuted`), `toggleMute()`, and
`play(name, opt?)` — a safe test hook that never throws (e.g.
`audio.play('explosion')`, `audio.play('pickup', { type: 'nova' })`).
The generated soundtrack crossfades between menu, per-wave, and game-over
tracks. Generated SFX use the existing event/private-hook catalogue with synth
fallbacks while assets load or if decoding fails. Audio is a pure observer (gameBus subscriptions + private hooks on
projectiles/combat — it emits no bus events, so event logs and determinism are
unaffected). Synthetic harness events are not trusted user gestures, so in
headless runs the AudioContext usually stays `suspended` and `play()` is a
silent no-op — assert on `state()`, not on audible output. The canonical audio
regression is `test/scripts/audio-surface.js`.

---

## Performance surface (T5.2)

`window.__novaStrike.perf` (module `src/perf.js`, installed by `main.js` in
DEV builds only) is a frame sampler + renderer/entity snapshot + restart-leak
baselines. Same tree-shaking pattern as the harness: `createPerf()` is guarded
by `import.meta.env.DEV`, so the module — and every `"__novaStrike"` string in
it — is absent from `dist/` (verify: `rg __novaStrike dist/` → nothing).

### Whole-frame `renderer.info` (the subtle part)

three resets `renderer.info` at the **start** of every `renderer.render()`
call, and `EffectComposer` issues one render **per pass** (scene → bloom mips
→ output). Reading `info` after `composer.render()` would show only the final
copy quad. So in DEV `perf` sets `renderer.info.autoReset = false` and the
main loop calls `perf.beforeRender()` (which does `info.reset()`) once per
frame **before** the composer, then `perf.afterRender(now)` **after** — the
read is whole-frame: every draw call, triangle and point of all passes.
`info.reset()` never touches `info.memory` (geometries/textures are
create/dispose counters), so restart-leak baselines stay exact.

### API

| call                     | returns | notes                                                                                          |
|--------------------------|---------|------------------------------------------------------------------------------------------------|
| `start(label?)`          | `{ label, startedAt }` | Begin frame sampling (resets the preallocated rings).                    |
| `stop()`                 | summary or `null` | End sampling; data stays available via `summary()`/`report()`.          |
| `summary()`              | `{ sampling, label, frames, ms, avgFps, frameMs: {avg,p50,p95,p99,max}, over16, over33, over16Pct, over33Pct, maxOver33Run }` | Frame-time stats of the last/active sample. `maxOver33Run` = longest run of **consecutive** >33 ms frames (the sustained-stretch guard). |
| `report()`               | summary + `drawCalls`/`triangles` stats (avg/p50/p95/p99/max) + `peaks` (enemies, triangles, drawCalls) + live `snapshot()` | The per-wave profile payload.                     |
| `snapshot()`             | `{ frameMs, renderer: {calls, triangles, points, lines, programs}, memory: {geometries, textures}, entities: {enemies, playerShots, beams, enemyShots, orbs}, particles: {particles, trails, rings, lights}, scene: {children}, pixels: {pixelRatio, drawingBuffer, composerPasses}, state }` | Instantaneous post-render state.               |
| `heap()`                 | `{ usedMB, totalMB, limitMB }` or `null` | `performance.memory` (Chrome only).                                     |
| `markBaseline(label?)`   | `{ geometries, textures, sceneChildren, pools: {enemies, playerShots, beams, enemyShots, orbs, particles, trails, rings, lights}, heapUsed }` | Record a restart-leak checkpoint (max 24 kept, FIFO). |
| `baselines()`            | `Map` of all recorded baselines | Keyed `label#n`.                                                        |

### Guarantees

- **Pure observer** — reads `performance.now()` and `renderer.info` only; no
  rng stream, no gameBus emission, no gameplay mutation. Seeded runs and drop
  determinism are unaffected by sampling.
- **Zero-cost when idle** — when not sampling, `afterRender` stores 7 numbers
  (frameMs, calls, triangles, points, lines, geometries, textures) and
  returns. While sampling, everything lands in preallocated
  `Float32Array` rings (7200 frames ≈ 2 min at 60 fps) — the sampler itself
  allocates nothing per frame, so it never perturbs the allocation profile it
  measures.

### Formal 60 fps gate (headed probe)

`node test/_perf_probe.mjs` — headed Chrome, 1920×1080, `deviceScaleFactor: 1`
(override with `--dsf 2` for a Retina reference). Phases:

1. **Per-wave profiles** — waves 5/8/10 via `skipToWave`, fire held, a nova
   dropped every 8 s. **Gate: avg ≥ 60 fps, p50 frame ≤ 16.7 ms, longest
   consecutive >33 ms run ≤ 2.** Artifacts: `test-runs/_perf/wave<N>-dsf<D>.json`
   + PNG.
2. **Bloom A/B** — same wave, bloom on vs off (`bloomPass.enabled`), reports
   `avgFrameMsDelta` + `bloomSharePct` → `ab-bloom-dsf<D>.json`.
3. **Restart-leak loop** — ×10 full game restarts on a populated field.
   `renderer.info.memory` (geometries/textures) and `scene.children` must stay
   exactly flat; pool live counts must return to 0 (engine **trails excepted**
   — steady idle exhaust while flying, band 100) → `restart-leaks-dsf<D>.json`.
4. **Sustained** — wave 10, no nova, 60 s → `wave10-sustained-dsf1.json`.
5. **Heap attribution** — menu idle vs wave-10 muted vs wave-10 sound
   (`alloc-attribution.json`) — evidence for the no-per-frame-allocation
   criterion (bounded per-event garbage, no growth trend).

**Headless numbers are trend-only, not evidence for the 60 fps gate** — the
gate is measured headed on the dev machine.

**Lazy uploads are not leaks.** Geometries upload on first visible use (per
enemy type, nova ring, shield bubble, the six per-type orb cores, the beam
pool on first laser). A one-time +1 in `info.memory.geometries` that then
stays flat is a lazy upload. The probe therefore warms **all** lazy assets
(spawns one of every enemy type + all six drop types) and settles (two
`snapshot()` reads 1.5 s apart must agree, up to 3 rounds) **before** taking
the restart baseline. A leak is monotonic growth, not a one-time step.

### Permanent regression (loose, headless)

`test/scripts/perf-surface.js` (in the standard suite) — deliberately loose:
handle shape, whole-frame draw calls > 0 after `composer.render()`, sampler
sanity under a real wave-8 fight (frames counted, no NaNs), `avgFps ≥ 30`
headless smoke floor (SwiftShader cannot gate 60), restart ×3 in one page with
`renderer.info.memory` + `scene.children` exactly flat and pools at 0 (trails
band 100), and pure-observer check (no `perf`-namespaced bus events). Never
tighten these to gate levels — the gate lives in the headed probe.
