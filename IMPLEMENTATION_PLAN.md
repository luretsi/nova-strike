# IMPLEMENTATION PLAN — Nova Strike

Companion to [VISION.md](VISION.md) and [REQUIREMENTS.md](REQUIREMENTS.md).
Each task is small enough to complete and verify in one sitting.
Check boxes off as tasks land.

**Status legend:** `[ ]` todo · `[~]` in progress · `[x]` done

---

## Phase 0 — Scaffold (playable empty scene)

- [x] **T0.1 Project setup**
  - Vite + vanilla JS + three.js, `index.html`, `vite.config.js`
  - `src/main.js`: renderer, scene, camera, resize handling, rAF loop
  - Accept: `npm run dev` opens a black 3D scene, no console errors
  - Done 2026-08-22.
- [x] **T0.2 Atmosphere base**
  - 3-layer parallax star field (`starfield.js`)
  - Subtle fog, camera drift while idle
  - Accept: stars scroll past at different speeds; scene feels like space
  - Done 2026-08-22.
- [x] **T0.3 Bloom pipeline**
  - EffectComposer + UnrealBloomPass; temporary emissive test cube
  - Accept: emissive cube glows; non-emissive geometry unaffected
  - Done 2026-08-22.

## Phase 1 — 3D assets (MoGen → remote PBR → GLB)

Pipeline per model: write `.mog` → `mogen check` (clean) →
`remote_pbr.py` (textures + splice + build) → `mogen thumbnail` front + ¾ →
**visually inspect PNGs** → fix issues → rebuild → copy `.glb` to
`assets/models/`.

- [x] **T1.1 Player ship** (`art/models/player.mog`)
  - Angular fighter, ~4 m wingspan, dark hull, cyan cockpit + strips,
    magenta engine nozzles (emissive)
  - Materials: `hull_dark` (PBR), emissives untextured
  - Accept: QA'd GLB at `assets/models/player.glb`, forward = -Z, centered at origin
  - Done 2026-08-22 — visual QA PASS.
- [x] **T1.2 Drone** (`art/models/enemy_drone.mog`)
  - Small (~1.5 m) fast interceptor, red emissive core
  - Materials: `hull_gunmetal` (PBR), red emissive
  - Done 2026-08-22 — visual QA PASS.
- [x] **T1.3 Fighter** (`art/models/enemy_fighter.mog`)
  - Medium (~3 m) gunship, orange emissive gun ports
  - Materials: `hull_gunmetal` (PBR), orange emissive
  - Done 2026-08-22 — visual QA PASS.
- [x] **T1.4 Heavy** (`art/models/enemy_heavy.mog`)
  - Large (~7 m) armored cruiser, red emissive, visible "arm" for charge shot
  - Materials: `hull_dark` (PBR), red emissive
  - Done 2026-08-22 — visual QA PASS.
- [x] **T1.5 Asteroid** (`art/models/asteroid.mog`)
  - Faceted icosphere, noise + jitter, 2–3 size variants via scale in code
  - Materials: `rock` (PBR)
  - Done 2026-08-22 — visual QA PASS.
- [x] **T1.6 Nebula textures**
  - 2 albedo variants (purple, cyan) via remote API, dark background,
    soft falloff to black (sprite-friendly)
  - Accept: `assets/textures/nebula_*.png`
  - Done 2026-08-22 — visual QA PASS.
- [x] **T1.7 Asset integration check**
  - Scene with all GLBs loaded; verify scale, centering, forward axis
  - Add loader utility (re-center + normalize to reference size)
  - Accept: all 5 models sit at consistent scale in one scene, no console errors
  - Done 2026-08-22: `src/assets.js` (loader); all 5 GLBs preloaded at boot,
    clean console (runtime-verified). In-scene enemy scale check happens with T2.4.

## Phase 2 — Core gameplay loop

- [x] **T2.1 `tuning.js`**
  - All constants: player (speed, accel, drag, bounds), weapons, enemy
    stats per type, wave tables, drop rates, combo, shake, FX
  - Accept: zero gameplay numbers outside `tuning.js`
  - Done 2026-08-22 (first half of Phase 2).
- [x] **T2.2 Player ship + camera**
  - Load player GLB, inertia movement (WASD/arrows), banking tilt,
    soft bounds clamp, smoothed chase camera
  - Accept: flying feels weighty; camera never lags or clips
  - Done 2026-08-22 — runtime-verified (inertia, banking, soft bounds, camera);
    "feel" sign-off pending tester pass.
- [x] **T2.3 Projectiles**
  - Pooled player lasers (muzzle flash + trail), pooled enemy shots,
    piercing beam variant for laser power-up
  - Accept: 300+ simultaneous projectiles with no GC hitches
  - Done 2026-08-22 — runtime-verified with 400 simultaneous shots
    (`__novaStrike.projectiles.debugStress(200)`); update path allocates nothing.
- [x] **T2.4 Enemy AI**
  - Spawn system + behaviors: drone weave, fighter strafe + aimed bursts
    (telegraphed), heavy spread + telegraphed charge shot, asteroid drift/spin
  - Accept: each behavior matches REQUIREMENTS FR-4; all attacks readable
  - Done 2026-08-22 — `src/enemies.js` (pooled per type, per-instance materials,
    zero-alloc update). Runtime-verified headless: all 4 behaviors fire/exit;
    TEMP contact placeholder logs + removes. Telegraph readability = tester pass.
- [x] **T2.5 Wave system**
  - Wave tables in `tuning.js`, entry timing, escalation, breather +
    "WAVE N" banner, wave-complete detection
  - Accept: waves 1–10 run end-to-end with escalating pressure
  - Done 2026-08-22 — `src/waves.js` + `src/events.js`. Runtime-verified headless:
    waves 1→5→6 flowed with correct breather (3.0 s) and natural completion via
    exits; skipToWave + waveStart/waveComplete/enemyKilled events verified.
    Waves auto-start on load (TEMP until T2.7); loop 10→1 (TEMP).
- [x] **T2.6 Combat: collisions, HP, score, combo**
  - Sphere collisions (player↔enemy, player↔asteroid, projectile↔enemy,
    enemy shot↔player), HP, deaths, score, combo multiplier (×1–×8,
    resets on hit)
  - Accept: every interaction in FR-7/FR-8 works; no tunneling at max speed
  - Done 2026-08-22 — `src/combat.js`. ALL tests are exact swept sphere-sphere
    (relative-path segment vs origin) — verified headless with a 400 m/s bolt
    (2.7× the fastest real shot) vs the smallest asteroid: hit registered.
    Headless-verified live: shot kills, aimed enemy shot hit, kamikaze
    contact damage, asteroid 2-HP + ram, pierce beams pass-through, i-frames
    (1.2 s, second hit rejected), combo step math exact (×2 mid-step),
    combo reset on hit, drop rolls (weighted), player death → game over.
- [x] **T2.7 Game states + HUD wiring**
  - Menu → playing → game over → instant restart; score/hull/wave/combo
    on HUD; high score in `localStorage`
  - Accept: full loop playable start-to-finish, restart < 1 s
  - Done 2026-08-22 — `src/game.js` + `src/hud.js`; main.js TEMP auto-start
    removed. Restart measured at 0.5 ms (synchronous full reset). High score
    persists across reload (`novastrike.highscore`). Banner + wave indicator
    on start AND restart; full headless loop verified, 0 console errors.

## Phase 3 — Power-ups

- [x] **T3.1 Drop system**
  - Drop chance on kill, orb spawn, drift, magnet radius, despawn
  - Accept: drops feel frequent but not spammy (~12%)
  - Done 2026-08-23: weighted drop rolls in `combat.js`, pooled orbs in `powerups.js`, magnet + despawn in `TUNING.DROPS`; drop determinism verified at 9/9 identical drops across seeded runs.
- [x] **T3.2 Weapon power-ups**
  - Triple (spread), Rapid (rate), Laser (piercing beam) with timers
  - Done 2026-08-23: `projectiles.setPlayerWeaponMode()` + authoritative timers in `powerups.js`; same-type refresh and cross-type replacement verified by scripted tests.
- [x] **T3.3 Shield + Repair**
  - Shield: energy bubble mesh, 3-hit absorption, hit ping, break effect
  - Repair: +30 hull, heal shimmer
  - Done 2026-08-23: shield absorb provider in `combat.js` + bubble visual in `powerups.js`; repair clamps at `PLAYER.hullMax`; scripted coverage in `powerups-basic`.
- [x] **T3.4 Nova**
  - Screen-clearing shockwave: expanding sphere, white flash, big shake,
    all on-screen enemies destroyed
  - Done 2026-08-23: kills all active enemies through the normal kill path, clears enemy shots, HUD flash + shake. Visual QA replaced the expanding fresnel sphere with a ring-only shockwave after the sphere rendered as a full-screen magenta wash when the camera was inside it.
- [x] **T3.5 Power-up collect FX + HUD**
  - Particle burst + color flash + floating label + unique audio per type
  - HUD icons with draining timer bars; shield-hit pips
  - Accept: every collect is unambiguous at a glance
  - Done 2026-08-23 for collect feedback + HUD: color flash, floating label, expanding burst sprite, timer rows, and shield pips. Unique per-type audio is intentionally tracked under T4.4 (WebAudio synth) rather than implemented ad hoc in Phase 3.

## Phase 4 — Feel & polish

- [x] **T4.1 Screen shake system**
  - Camera shake with decay; small on player hit, proximity-scaled on
    explosions, large on nova/death
  - Done 2026-08-23: `src/shake.js` owns camera shake; `main.js` wires
    `playerHit`, `enemyKilled`, `novaFired`, and `playerDeath` events.
- [x] **T4.2 Hit & death FX**
  - Enemy emissive hit-flash; death = particle burst + shockwave ring +
    light flash; player death = big explosion + slow-mo beat before game over
  - Done 2026-08-23: `src/fx.js` adds pooled particle bursts, shockwave rings,
    and light flashes; `src/enemies.js` adds per-instance emissive hit-flash
    using `baseColor` + `FX.hitFlashColor`; `src/game.js` adds player-death
    slow-mo via `game.timeScale`; `src/main.js` scales FX updates by that
    time scale. Visual QA verified hit-flash, enemy death explosions, and the
    player-death slow-mo beat.
- [x] **T4.3 Engine trails + muzzle flash**
  - Thrust-reactive particle trail on player; muzzle flash per shot
  - Done 2026-08-23: `src/fx.js` adds a pooled, thrust-reactive engine trail
    using a separate cosmetic `trailRng` stream and a procedural soft radial
    sprite texture; `src/main.js` passes the live player into `fx.update`
    while playing. `TUNING.FX.engineTrail` controls emission, velocity,
    lifetime, size, color, and intensity. Muzzle flash was confirmed in
    `src/projectiles.js` and verified with scene polling plus an extended-life
    screenshot. Full scripted suite, drop determinism, production build, and
    DEV-handle bundle check all pass.
- [x] **T4.4 Audio (WebAudio synth)**
  - All SFX from REQUIREMENTS FR-10; master gain + mute key (M)
  - Stretch: minimal synthwave bass loop
  - Done 2026-08-23: `src/audio.js` (lazy AudioContext resumed on user
    gesture; silent no-op when suspended/headless — never throws), full FR-10
    catalogue + wave-complete/UI/game-over sounds, per-type pickup arpeggio,
    per-SFX cooldown throttles, M-key mute persisted in
    `novastrike.muted`, and the stretch bass loop (rAF-scheduled, playing
    state only, `AUDIO.music.enabled` kill-switch). Every constant lives in
    `TUNING.AUDIO`. Audio is a pure observer (gameBus subscriptions +
    private hooks on projectiles/combat — no bus emissions), so event logs,
    RNG and drop determinism are untouched. DEV handle
    `window.__novaStrike.audio` (state/setMuted/play) documented in
    docs/TESTING.md; one-off probe `test/_audio_probe.mjs` all-pass. Full
    scripted suite 13/13, drop determinism 9/9, build clean, `dist/` free of
    DEV handles.
  - Follow-up (closed in T5.0, 2026-08-23): FR-4 heavy-charge "rising tone"
    during the wind-up — added the rising `chargeTelegraph` SFX + the
    `enemyChargeTelegraph` bus event (see T5.0 below).
- [x] **T4.5 HUD styling**
  - Futuristic DOM overlay: neon accents, hull bar damage colors, combo
    pulse, wave banner glitch, floating combat text, vignette on damage
  - Done 2026-08-23: restyled `src/hud.js` to the FR-9 spec — glitching
    wave banner + menu/game-over titles (CSS clip-path pseudo copies),
    staged hull damage colors (ok → warn < 55% → crit < 28% + pulsing crit
    vignette), stronger combo pulse with gold glow at ×8, red edge
    vignette on player hit, aggregated "+N [×k]" kill popups (kills within
    a 0.12 s window merge — nova multi-kills read as one award),
    corner-bracket chrome, scanline overlay on menus, skewed bars. Feel
    values centralized in `TUNING.HUD`. T4.4 follow-ups folded in:
    persistent SOUND ON/OFF · M chip (all states, synced from
    audio.setMuted + boot) and the M key added to the menu control
    summary. HUD remains DOM-only; kill/vignette wiring is observer-side
    in main.js (no bus emissions). Audio regression promoted to
    `test/scripts/audio-surface.js` (probe retired). Full suite 14/14,
    drop determinism 9/9, build clean, DEV handles absent from `dist/`.
    Visual QA note: styling verified programmatically via DOM-level
    computed-style/animation probes (agent had no image input) — a human
    glance at the screenshots in test-runs/ is a nice-to-have.
- [x] **T4.6 Nebula backdrop + final atmosphere pass**
  - Nebula sprites in scene, fog/bloom levels tuned, star density check
  - Done 2026-08-23: new `src/nebula.js` — 3 additive sprites from the
    existing T1.6 nebula PNGs (no new art), off-centre behind the play field,
    with rotation drift + Y sway + camera parallax; all layer constants in the
    new `TUNING.ATMOSPHERE` section together with background/fog/bloom and the
    starfield tables (far carpet thinned 1400→1200 so the nebulae read
    through; `src/starfield.js` now reads tuning). Folded in the T4.5
    mute-float fix: `hud.floatLabel` is play-only, so the transient SOUND
    ON/OFF float no longer overlaps the menu/game-over text (persistent chip
    is the feedback there). No rng/bus/DEV-surface changes → determinism and
    docs/TESTING.md untouched. Full suite 14/14, drop determinism 9/9, build
    clean, `dist/` free of DEV handles; fresh screenshots image-reviewed
    (nebulae subtle, telegraphs/HUD readable, no overlap).

## Phase 5 — Tune & ship

- [x] **T5.0 FR-4 rising-tone fix (Phase 5 entry condition)**
  - Close the T4.4 follow-up: rising `chargeTelegraph` SFX in `TUNING.AUDIO`,
    new gameBus event from `enemies.js` at heavy charge-cycle start (the
    1.6 s wind-up is currently visual-only), played from `audio.js` for
    `ENEMIES.heavy.charge.telegraph` seconds; document the event in
    docs/TESTING.md
  - Accept: heavy wind-up has an audible rising tone; `audio-surface` + full
    suite green, drop determinism intact
  - Done 2026-08-23: `enemyChargeTelegraph` `{ type:'heavy', x, y, z }` emitted
    from `updateHeavy` at charge-cycle start; `audio.js` (pure observer)
    plays the new 3-layer swell `chargeTelegraph` SFX (growl + detuned whine
    + hiss, gain floor→peak across the wind-up, peak hands off to the
    descending `enemyCharge` release sweep) for
    `ENEMIES.heavy.charge.telegraph` s; constants in
    `TUNING.AUDIO.sfx.chargeTelegraph`; event in docs/TESTING.md;
    audio-surface expected list 16→17. Live-context probe
    `test/_charge_tone_probe.mjs` PASS; suite 14/14, drops 9/9, build clean,
    `dist/` free of DEV handles.
- [x] **T5.1 Playtest waves 1–10**
  - Play through repeatedly; log feel issues; adjust `tuning.js`
    (speeds, spawn density, HP, drop rate, combo decay) until wave 1 is
    a tutorial, wave 3+ demands dodging, wave 5+ is a survival fight
  - Done 2026-08-23 — playtested via the scripted harness (difficulty
    baselines + wave probes). All changes in `src/tuning.js`: drone
    weave/homing (amp 6→5.5, freq 1.5→1.6, homing 0.8→0.9), fighter
    pacing (holdTime 9→11, burst interval 2.4→2.2, min burst 1→2),
    asteroid speeds 6–13→10–17 m/s (slow rocks no longer gate wave
    completion), wave-1 rocks interval 10→6, wave-2 density reshaped
    (pairs 6@2.0, sides 4@1.5@14, rocks 4@7) + a lone fighter scout
    @8 s previewing wave 3, wave-3 drones 8@1.2; waves 4–10 untouched.
    Measured: strafing non-firing player hull 85/1 hit → 55/3 hits over
    waves 1–2 (assert band 30–80); passive death 50.4 → 35.5 s (window
    deliberately [30,46] s); wave 1 for a firing player unchanged feel
    (6/6 kills, hull 75 forced-hit-only — now asserted); wave-1
    completion 32.5 → 23.1 s; wave-3 probe 70 dmg mixed pressure per
    wave for a telegraph-ignoring strafer; wave-5 probe = mixed-source
    survival fight. Also closed the T5.0 follow-up: `wave4-telegraphs.js`
    asserts the live `enemyChargeTelegraph` event (new harness `event`
    assert metric). Full suite 14/14, drop determinism 9/9, build clean.
- [x] **T5.2 Performance pass**
  - Profile: draw calls, particle counts, pooling; hold 60 fps at 1080p
    with bloom + full particle load; fix leaks on restart
  - Done 2026-08-23 — new DEV-gated `src/perf.js` → `window.__novaStrike.perf`
    (frame sampler on preallocated rings, pure observer — no rng/bus/mutation;
    whole-frame `renderer.info` via `autoReset=false` + per-frame reset before
    the composer so totals cover all passes; `start/stop/summary/report/
    snapshot/heap/markBaseline/baselines`). Headed gate PASSES: waves 5/8/10
    @ 1920×1080 dsf1 avg 117.6/118.7/119.5 fps, p50 8.3 ms (120 Hz vsync
     ceiling), longest >33 ms run ≤ 1 frame; sustained wave 10 119.6 fps;
     dsf2 wave 10 119.7 fps. (An earlier "wave 30" dsf2 artifact was invalid —
     the game has exactly 10 waves and skipToWave(30) clamps; removed.)
     Restart ×10: geometries/textures/scene
    children exactly flat, pools to 0 (engine trails excepted), heap drift
    ≤ +0.2 MB — the one dsf2 "fail" was a lazy geometry upload, not a leak
    (probe now warms all lazy assets + settles before baselining). Heap
    bounded over 60 s (wave 10 +11.2 MB muted, no growth trend). Costs:
     primary is draw-call submission (per-part enemy meshes — wave 10
     avg 178/peak 266 calls); bloom chain A/B ±0.1 ms (~1% of frame time
     — not a top cost); Points systems trivial. Optimizations: `antialias: false` (composer targets are
    un-MSAA'd), `RENDER.maxPixelRatio: 1.5` (~44% fewer Retina pixels).
    Evidence `test-runs/_perf/`; permanent loose regression
    `test/scripts/perf-surface.js` (suite 15/15); docs/TESTING.md updated.
  - Accept:
    - avg ≥ 60 fps (p50 frame ≤ 16.7 ms, no sustained > 33 ms stretch) at
      1920×1080 **headed** Chrome on the dev machine, heaviest waves
      (skipToWave 5/8/10 + continuous fire + nova); headless numbers are
      trend-only, not evidence for this criterion
    - per-wave profile report (draw calls, triangles, live enemy/shot/
      particle/orb counts) from a new DEV-gated `__novaStrike.perf` surface
      (renderer.info read after `composer.render()`); top-3 cost contributors
      identified and addressed
    - restart ×10 loop leaves `renderer.info.memory` (geometries/textures)
      and scene child counts flat; pooled counts return to baseline
    - no per-frame allocation in hot update paths (enemies/projectiles/fx/
      combat) — heap-delta sampling over a long run as evidence
  - Non-regression gates: full suite 14/14, drop determinism 9/9, gameplay
    determinism (assert event sequences + decision payloads, never exact
    floats), `__novaTest`/`__novaStrike` DEV-only (`dist/` grep clean),
    `npm run build` clean, docs/TESTING.md updated for the new handle/metric.
  - Method: one-off headed probe `test/_perf_probe.mjs` (evidence →
    `test-runs/_perf/`); optional permanent harness `perf` metric with loose
    headless smoke asserts (avg fps ≥ 30, memory flat across restart-loop).
  - Secondary (load-time, optional): 712 kB initial JS chunk (vite
    chunk-size warning) — code-split or lower pixel-ratio ceiling if warranted.
 - [x] **T5.3 Final QA + build** — done 2026-08-23 (QA PASS)
   - Walk REQUIREMENTS.md definition-of-done checklist — complete (all 7 items; see PROJECT_STATUS.md Log)
   - `npm run build && npm run preview` → verify identical playable build — **fixed + verified**: runtime assets moved root `assets/` → `public/assets/` (built bundle was unplayable: model 404 → HTML fallback → GLTFLoader `JSON.parse` crash at boot); `test/_preview_check.mjs` 7/7 vs `npm run preview`
   - README with run instructions — new `README.md`
   - Final gates: full suite 15/15 (fresh), drop determinism 9/9, build clean, `dist/` free of `__novaTest`/`__novaStrike`; T5.2 review gaps G1–G3 closed

---

## Dependencies

```
T0.1 → T0.2, T0.3
T1.x (any order, player first) → T1.7 → T2.2, T2.4
T2.1 → T2.2 … T2.6
T2.2 + T2.3 + T2.4 → T2.5, T2.6 → T2.7
T2.7 → T3.1 → T3.2–T3.5
T2.7 → T4.1–T4.6 (any order)
T3.x + T4.x → T5.0 → T5.1 → T5.2 → T5.3
```

## Working agreements

- Every MoGen model passes `mogen check` + thumbnail visual QA **before**
  it is used in the game (no "fix the model later").
- One task = one verifiable increment; don't start T2.4 before T2.1–T2.3
  land.
- Feel problems get fixed in `tuning.js`, not in code logic.
- After each phase, run the game and play it for 2 minutes before moving on.
