# REQUIREMENTS — Nova Strike

## 1. Overview

A 3D wave-based space shooter that runs in the browser. The player pilots a
fighter ship, destroys waves of enemies and asteroids, collects power-ups,
and tries to beat their high score.

## 2. Platform & technical constraints

| ID | Requirement |
|---|---|
| TC-1 | Runs in modern evergreen browsers (Chrome, Firefox, Safari, Edge) via WebGL2 |
| TC-2 | Built with **Vite + three.js** (ES modules). No game engine, no other runtime deps |
| TC-3 | Dev: `npm run dev`. Production: `npm run build` → static site, deployable anywhere |
| TC-4 | All 3D models authored in **MoGen DSL** (`.mog`), exported to `.glb` |
| TC-5 | All PBR textures generated via the **remote MoGen texture API** (albedo, normal, metallic-roughness, AO) |
| TC-6 | All audio **synthesized with WebAudio** — no audio asset files |
| TC-7 | Asset pipeline is deterministic (explicit seeds) and re-runnable |

## 3. Functional requirements

### 3.1 Game states (FR-1)

- **Menu** — title, controls summary, "press to start", high score
- **Playing** — the game loop
- **Game over** — final score, high score, instant restart (key or click)
- State transitions must be instant; no loading screens between restarts

### 3.2 Player (FR-2)

- Chase camera behind the ship, smoothed follow
- Movement in the X/Y plane via **WASD / arrow keys**
- **Inertia-based movement**: acceleration + drag, no instant velocity changes
- **Banking/tilt** proportional to lateral movement (visual only)
- Ship stays within a bounded play area (soft clamp)
- **Hull integrity (HP)**: starts at 100, damaged by enemy shots, enemy
  collisions, and asteroid collisions
- HP ≤ 0 → big explosion → game over

### 3.3 Weapons (FR-3)

- Default: hold **Space** to fire twin lasers forward (-Z)
- Muzzle flash + additive light trail on every shot
- Fire rate and damage defined in `tuning.js`
- Weapon power-ups (see FR-6) modify the default weapon:
  - **Triple** — 3-way spread
  - **Rapid** — 2.5× fire rate
  - **Laser** — piercing beam (single projectile type that passes through enemies)

### 3.4 Enemies (FR-4)

| Type | Behavior | Notes |
|---|---|---|
| **Drone** | Enters from -Z, fast, sine-weaving X motion, kamikaze | No weapons; dies on contact with player |
| **Fighter** | Approaches to a hold distance, strafes in X, fires aimed 1–3 shot bursts | Bursts telegraphed by a brief glow |
| **Heavy** | Slow forward drift, high HP, fires 5-way spread; periodically fires a slow **charge shot** | Charge shot telegraphed by growing glow + rising tone |
| **Asteroid** | Drifts from -Z, spins, random size | Destructible (2 HP), no weapons, contact damage |

- All enemy behaviors parameterized in `tuning.js` (speeds, HP, fire
  rates, patterns)
- Enemy models: distinct silhouettes; red/orange emissive accents

### 3.5 Waves & difficulty (FR-5)

- Wave-based spawning: a wave is a table of enemy types/counts/entry
  timing, defined in `tuning.js`
- Wave N+1 escalates: more enemies, faster, higher HP, meaner mix
  (drone-heavy early → heavies appear from wave 3–4)
- Brief breather + "WAVE N" banner between waves
- A wave is complete when all its enemies are destroyed or exited
- Asteroids spawn as ambient hazards, scaling with wave number

### 3.6 Power-ups (FR-6)

- Drop from destroyed enemies with a configurable probability (~12%)
- Drift slowly toward the player; **magnetize** (accelerate) when within
  a pickup radius
- Each is a glowing orb with a distinct color and icon; collection
  triggers a particle burst, color flash, floating label, and a unique
  audio cue

| Power-up | Color | Effect | Duration |
|---|---|---|---|
| Triple | cyan | 3-way spread shot | 10 s |
| Rapid | yellow | 2.5× fire rate | 8 s |
| Laser | orange | piercing beam | 8 s |
| Shield | blue | absorbs 3 hits; visible energy bubble | until broken |
| Repair | green | +30 hull (capped at max) | instant |
| Nova | magenta | one-shot screen-clearing shockwave | instant |

- Timed power-ups show as HUD icons with draining timer bars
- Stacking: re-collecting refreshes/extends the timer; shield hits stack

### 3.7 Scoring & combo (FR-7)

- Points per kill by enemy type (drone < fighter < heavy < asteroid)
- **Combo multiplier** ×1 → ×8, increases on kills, resets when the
  player takes a hit
- Score = base points × multiplier
- High score persisted in `localStorage`

### 3.8 Combat feedback (FR-8)

- Enemies flash (emissive pulse) when hit
- Death: particle explosion + expanding shockwave ring + light flash
- **Screen shake**: small on player hit, scaled by explosion proximity
- Player hit: red vignette flash + shake + combo reset
- Nova: expanding shockwave sphere, white flash, large shake

### 3.9 HUD (FR-9)

DOM overlay, futuristic styling (neon, scanline accents):

- Score (top-left) + combo multiplier with pulse on increase
- Hull bar (bottom-left) with damage color shift
- Wave indicator (top-center)
- Active power-up icons + timer bars (bottom-right)
- Wave banner ("WAVE N") with glitch animation
- Floating combat text (e.g. "+150", "TRIPLE")
- Menu / game-over overlays

### 3.10 Audio (FR-10)

All synthesized via WebAudio (no files):

- Laser fire (short pew), enemy shot (lower pew)
- Explosion (noise burst + low thump), big explosion for player death
- Power-up collect (rising arpeggio, pitch per type)
- Shield hit (metallic ping), shield break (crack)
- Player damage (low thud + alarm blip)
- Wave start (sweep), nova (deep boom + riser)
- Optional stretch: minimal synthwave bass loop during play

### 3.11 Visuals & atmosphere (FR-11)

- **Bloom** post-processing (UnrealBloomPass) on all emissive materials
- 3-layer parallax star field (different speeds/sizes)
- 2–3 large **nebula sprites** (albedo textures from the remote texture API)
- Subtle fog for depth
- Engine trail particles on the player ship, reacting to thrust
- Emissive materials stay saturated (no white clipping)

### 3.12 Assets (FR-12)

| Asset | Source | Materials |
|---|---|---|
| Player ship | `art/models/player.mog` | `hull_dark` (PBR), cyan/magenta emissive |
| Drone | `art/models/enemy_drone.mog` | `hull_gunmetal` (PBR), red emissive |
| Fighter | `art/models/enemy_fighter.mog` | `hull_gunmetal` (PBR), orange emissive |
| Heavy | `art/models/enemy_heavy.mog` | `hull_dark` (PBR), red emissive |
| Asteroid | `art/models/asteroid.mog` | `rock` (PBR) |
| Nebula backdrop | remote API albedo (2 variants) | sprite textures |

- Every model: `mogen check` clean, `mogen build` clean, thumbnail
  visual QA (front + ¾ view) passed before use
- All models loaded, re-centered, and normalized to reference scale in code

## 4. Non-functional requirements

| ID | Requirement |
|---|---|
| NF-1 | **60 fps** target on mid-range hardware (integrated GPU ok at 1080p) |
| NF-2 | Object pooling for projectiles and particles — no per-frame allocation in the hot loop |
| NF-3 | Sphere-based collision (bounding spheres), no per-triangle tests |
| NF-4 | All gameplay constants in `src/tuning.js` — no magic numbers in game code |
| NF-5 | Game restarts in < 1 s with no memory leaks (dispose on reset) |
| NF-6 | No console errors; graceful WebGL-unsupported message |
| NF-7 | Keyboard-only playability (mouse optional for menus) |

## 5. Out of scope

- Multiplayer / networking
- Save files, profiles, achievements (only `localStorage` high score)
- Campaign/story content, bosses, multiple ship types
- Mobile/touch controls (desktop keyboard is the target)
- Physics engine (sphere collisions are hand-rolled)
- Music production (synth loop is stretch, not required)

## 6. Definition of done

1. `npm run dev` → playable game, menu → waves → game over → instant restart
2. All 6 power-ups work with their collect effects and HUD bars
3. All 4 enemy types + asteroids behave per FR-4
4. Waves 1–10 playable with a fair, escalating difficulty curve
5. 60 fps with bloom + particles on a mid-range laptop
6. `npm run build && npm run preview` → identical playable static build
7. All assets built through the documented MoGen + remote-texture pipeline
