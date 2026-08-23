// ============================================================================
// TUNING — Nova Strike (T2.1)
// ----------------------------------------------------------------------------
// Single source of truth for EVERY gameplay constant. Game modules import
// TUNING and destructure the section they need; no gameplay number may be
// hardcoded elsewhere (NF-4). Feel tweaks happen HERE, never in logic.
//
// Conventions:
//   - distances in metres, speeds in m/s, accelerations in m/s², time in s
//   - angles in degrees are suffixed `Deg`; code converts with degToRad()
//   - exponential smoothing/rates are "1/s", applied frame-rate independently
//     as `k = 1 - Math.exp(-rate * dt)`
//   - forward is -Z (all models authored that way; see src/assets.js)
// ============================================================================

export const TUNING = {

  // --- Input mapping (consumed by src/input.js; reuse everywhere) -----------
  INPUT: {
    up: ['KeyW', 'ArrowUp'],
    down: ['KeyS', 'ArrowDown'],
    left: ['KeyA', 'ArrowLeft'],
    right: ['KeyD', 'ArrowRight'],
    fire: ['Space'],          // hold to fire; mouse button 0 also fires
    // Keys the game swallows so the page never scrolls / re-triggers buttons
    swallow: ['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'],
  },

  // --- World layout — the play field ----------------------------------------
  WORLD: {
    playZ: 0,      // player's flight plane (X/Y movement; enemies come from -Z)
    spawnZ: -130,  // where enemies/asteroids enter
    exitZ: 26,     // past this (+Z) an enemy/asteroid has left the field
  },

  // --- Model registry (T1.7) — consumed by src/assets.js --------------------
  //   referenceSize   = the model's LARGEST bounding-box dimension after the
  //                     loader's uniform normalization (wingspan for ships)
  //   collisionRadius = gameplay sphere radius at reference scale (NF-3)
  // All GLBs are authored forward = -Z, centered at origin (the loader
  // re-centers defensively anyway).
  MODELS: {
    player:   { path: 'assets/models/player.glb',        referenceSize: 4.0, collisionRadius: 1.5 },
    drone:    { path: 'assets/models/enemy_drone.glb',   referenceSize: 1.5, collisionRadius: 0.85 },
    fighter:  { path: 'assets/models/enemy_fighter.glb', referenceSize: 3.0, collisionRadius: 1.6 },
    heavy:    { path: 'assets/models/enemy_heavy.glb',   referenceSize: 7.0, collisionRadius: 3.4 },
    asteroid: { path: 'assets/models/asteroid.glb',      referenceSize: 3.2, collisionRadius: 1.6 },
  },

  // --- Chase camera (T2.2) ---------------------------------------------------
  // Smoothed partial follow so the ship drifts on screen while the world
  // parallaxes. Sits above/behind the ship so the engine nozzle mouths stay
  // visible from the rear (QA note: engine glow lives inside the bells).
  CAMERA: {
    fov: 62,
    chase: { x: 0, y: 2.1, z: 7.4 },     // base offset from the flight-plane origin
    followFactor: { x: 0.7, y: 0.6 },    // camera moves this fraction of player X/Y
    followRate: 7,                       // position smoothing (1/s)
    lookFactor: { x: 0.85, y: 0.7 },     // look target follows player a bit more
    lookAhead: { x: 0, y: 0.2, z: -16 }, // aim point ahead of the ship
    lookRate: 10,                        // look-target smoothing (1/s)
  },

  // --- Player ship (T2.2 + FR-2) ---------------------------------------------
  // Inertia model: v += a·dt, v *= e^(-drag·dt), clamped to maxSpeed.
  // Equilibrium speed = accel/drag ≈ 27.5, so the 26 clamp is reachable only
  // at full hold — top speed feels earned.
  PLAYER: {
    maxSpeed: 26,
    accel: 110,
    drag: 4.0,
    hullMax: 100,        // FR-2; combat (T2.6) applies damage
    hitInvulnTime: 1.2,  // grace period after taking a hit (T2.6)
    // Soft bounds: the ship may overshoot an edge by up to hardMargin, then a
    // spring (returnRate) pulls it back while outward velocity is damped
    // (dampRate). A hard wall at hardMargin guarantees it never leaves play.
    bounds: {
      halfWidth: 22,
      halfHeight: 12,
      hardMargin: 2.5,
      returnRate: 10,
      dampRate: 14,
    },
    // Banking (visual only): radians of roll/pitch per m/s of lateral /
    // vertical velocity, exponentially smoothed. ~30° roll at full strafe.
    bank: {
      rollPerSpeed: 0.02,
      pitchPerSpeed: 0.01,
      smoothing: 9,
    },
  },

  // --- Weapons (FR-3) ---------------------------------------------------------
  // Modes: 'default' | 'triple' | 'rapid' | 'laser' (set via projectiles.js).
  // Durations feed the Phase-3 power-up timers (seconds; 0 = until switched).
  // Muzzle offsets are in ship-local space (metres; wingspan is 4 m).
  WEAPONS: {
    default: {
      fireInterval: 0.16,     // seconds between volleys, hold-to-fire
      projectileSpeed: 120,
      damage: 1,              // per bolt (drone HP is 1 → one bolt kills)
      spreadJitterDeg: 0.35,  // tiny randomness so bolts don't read laser-straight
      muzzles: [              // twin wing cannons
        [-0.85, -0.05, -1.6],
        [0.85, -0.05, -1.6],
      ],
    },
    triple: {                 // 3-way spread from a centre muzzle
      duration: 10,
      spreadDeg: 10,          // half-angle each side of forward
      damage: 1,
      muzzle: [0, -0.1, -1.8],
    },
    rapid: {                  // same twin bolts, 2.5× fire rate
      duration: 8,
      fireRateMul: 2.5,
    },
    laser: {                  // piercing beam (passes through enemies)
      duration: 8,
      fireInterval: 0.24,
      projectileSpeed: 150,
      damage: 3,
      pierce: true,
      muzzle: [0, -0.1, -1.8],
    },
  },

  // --- Projectiles (T2.3) — pooled, zero allocation in hot paths -------------
  // Visual sizes are metres; radius is the gameplay collision sphere (NF-3).
  // Pool sizes support 300+ simultaneous projectiles (T2.3 acceptance).
  PROJECTILES: {
    pools: { player: 256, beam: 64, enemy: 320, muzzleFlash: 48 },
    playerShot: {
      length: 2.2, width: 0.13, glow: 0.9,
      tailLength: 5, tailOpacity: 0.5,
      coreColor: 0x59f2ff, coreIntensity: 5,
      glowColor: 0x59f2ff, glowIntensity: 2.4,
      radius: 0.35, life: 1.6,
    },
    beam: {                   // piercing laser power-up variant
      length: 4.6, width: 0.32, glow: 1.7,
      tailLength: 9, tailOpacity: 0.6,
      coreColor: 0xffa640, coreIntensity: 6,
      glowColor: 0xff8a20, glowIntensity: 3,
      radius: 0.55, life: 1.2,
    },
    enemyShot: {              // defaults for spawnEnemyShot() without opts
      length: 1.5, width: 0.2, glow: 0.8,
      tailLength: 3.2, tailOpacity: 0.45,
      coreColor: 0xffa040, coreIntensity: 4,
      glowColor: 0xff7020, glowIntensity: 2,
      radius: 0.4, life: 6, speed: 30, damage: 10,
      charge: {               // heavy's slow charge shot (bigger, red)
        scale: 2.6,
        coreColor: 0xff4030, coreIntensity: 6,
        glowColor: 0xff2810, glowIntensity: 3,
        tailOpacity: 0.55,    // geometry sizes come from enemyShot above
        radius: 1.0, life: 8, speed: 13, damage: 30,
      },
    },
    muzzleFlash: {
      size: 1.25, life: 0.07,
      color: 0x9ffbff, intensity: 4,
    },
    despawn: { zMin: -180, zMax: 30, xLimit: 90, yLimit: 60 },
  },

  // --- Enemies (FR-4) — behaviours implemented in T2.4 against these tables ---
  // Per-wave multipliers (WAVES[n].speedMul / hpMul / fireMul) scale these.
  ENEMIES: {
    // Pool capacities per type (pre-allocated at boot; sized for wave 10's
    // maximum concurrent units with headroom — exhausted pools steal the
    // oldest active record, like the projectile pools).
    pools: { drone: 24, fighter: 14, heavy: 8, asteroid: 16 },

    // Spawn geometry (T2.4/T2.5): how formation hints map to entry positions
    // and where enemies may fly. All enemies enter at WORLD.spawnZ (deep -Z,
    // far past the play field) and fly in — nothing pops inside the view.
    spawn: {
      fieldHalfWidth: 26, // enemy entry/strafe X extent (wider than PLAYER bounds)
      spawnYHalf: 7,      // vertical spread of entry points (±)
      entryJitterX: 1.6,  // random X jitter so formations never read as columns
      exitMargin: 40,     // lateral bound past fieldHalfWidth → unit released
      // X offsets (m) cycled per spawn of a wave-table entry, by formation:
      formOffsets: {
        stream: [0], center: [0],
        pairs: [-5, 5], sides: [-16, 16],
        vee: [-10, -5, 0, 5, 10], line: [-12, -6, 0, 6, 12],
      },
    },

    // Telegraph visuals (FR-4 readability): per-instance emissive boost plus a
    // growing glow sprite at the model nose during a wind-up. Heavy also
    // swells slightly (windupScale) while charging its cannon.
    telegraphFx: {
      fighter: { glowColor: 0xffa040, glowSize: 2.6, emissiveBoost: 1.6 },
      heavy:   { glowColor: 0xff3220, glowSize: 4.2, emissiveBoost: 2.2, windupScale: 1.07 },
    },

    drone: {
      hp: 1, speed: 17, score: 100, contactDamage: 15,
      weave: { amplitude: 5.5, frequency: 1.6 }, // sine X motion while closing
      homing: { rate: 0.9 },                    // 1/s ease of the weave base toward the player (kamikaze)
    },
    fighter: {
      hp: 4, speed: 11, score: 250, contactDamage: 20,
      approach: { holdDistance: 36, holdTime: 11, exitSpeed: 24, trackRate: 1.5 }, // breaks away after holdTime; trackRate eases X/Y toward the player
      strafe: { speed: 7, range: 10, aimBias: 0.5 }, // X oscillation while holding; aimBias = how much the strafe centre follows the player's X
      attack: {
        interval: 2.2,                          // between bursts
        telegraph: 0.55,                        // glow warning before a burst (FR-4)
        burstShotsMin: 2, burstShotsMax: 3,     // aimed at the player
        burstInterval: 0.22,                    // between shots inside a burst
        shotSpeed: 30, shotDamage: 10, shotRadius: 0.4,
      },
    },
    heavy: {
      hp: 18, speed: 3.5, score: 600, contactDamage: 35,
      attack: {                                 // 5-way forward spread
        interval: 3.4, spreadCount: 5, spreadDeg: 55,
        range: 95,                              // only fires within this distance of the player
        shotSpeed: 22, shotDamage: 8, shotRadius: 0.4,
      },
      charge: {                                 // periodic slow big shot
        interval: 9, telegraph: 1.6,            // growing glow + rising tone
        range: 85,                              // charge cycle only starts in range
        speed: 13, damage: 30, radius: 1.0,
      },
    },
    asteroid: {
      hp: 2, score: 50, contactDamage: 20,
      ramDamage: 1,                             // HP the asteroid itself loses per player ram (FR-7: 1/hit)
      speedMin: 10, speedMax: 17,               // drift speed toward +Z (fast enough that slow rocks never linger)
      lateralDrift: 3,                          // max random X/Y drift
      spinMinDeg: 15, spinMaxDeg: 70,           // per-second tumble
      scaleVariants: [0.65, 1.0, 1.45],         // ~2–5 m at referenceSize 3.2
      collisionRadiusBase: 1.6,                 // × scaleVariant (== MODELS.asteroid at 1.0)
    },
  },

  // --- Waves 1–10 (FR-5) — consumed by the wave system (T2.5) -----------------
  // Each wave: multipliers + ambient asteroid schedule + spawn entries.
  //   spawns[] entry: { type, count, start, interval, formation }
  //     start     = seconds after the wave banner clears
  //     interval  = seconds between spawns of this entry
  //     formation = hint string the spawner interprets:
  //       'stream' single file centre · 'pairs' two abreast · 'sides' edge
  //       entries · 'vee' wedge · 'line' horizontal row · 'center' mid-field
  // Curve: drone-heavy tutorial → fighters wave 3 (previewed by a lone scout
  // late in wave 2) → heavies wave 4 → survival pressure wave 5+ → climax at 10.
  WAVES: [
    { label: 'FIRST CONTACT', speedMul: 1.0, hpMul: 1.0, fireMul: 1.0,
      asteroids: { count: 2, interval: 6 },
      spawns: [
        { type: 'drone', count: 6, start: 1.5, interval: 1.8, formation: 'stream' },
      ] },
    { label: 'SCOUT PACK', speedMul: 1.05, hpMul: 1.0, fireMul: 1.0,
      asteroids: { count: 4, interval: 7 },
      spawns: [
        { type: 'drone', count: 6, start: 1.0, interval: 2.0, formation: 'pairs' },
        { type: 'drone', count: 4, start: 14, interval: 1.5, formation: 'sides' },
        { type: 'fighter', count: 1, start: 8, interval: 0, formation: 'center' },
      ] },
    { label: 'GUNSHIPS', speedMul: 1.1, hpMul: 1.05, fireMul: 1.0,
      asteroids: { count: 3, interval: 7 },
      spawns: [
        { type: 'drone', count: 8, start: 1.0, interval: 1.2, formation: 'stream' },
        { type: 'fighter', count: 3, start: 6.0, interval: 5.0, formation: 'line' },
      ] },
    { label: 'HEAVY METAL', speedMul: 1.15, hpMul: 1.1, fireMul: 1.05,
      asteroids: { count: 4, interval: 6 },
      spawns: [
        { type: 'drone', count: 6, start: 1.0, interval: 1.2, formation: 'sides' },
        { type: 'fighter', count: 4, start: 5.0, interval: 4.0, formation: 'vee' },
        { type: 'heavy', count: 1, start: 14, interval: 0, formation: 'center' },
      ] },
    { label: 'THE MAW', speedMul: 1.2, hpMul: 1.15, fireMul: 1.05,
      asteroids: { count: 4, interval: 5.5 },
      spawns: [
        { type: 'drone', count: 10, start: 1.0, interval: 1.0, formation: 'vee' },
        { type: 'fighter', count: 5, start: 6.0, interval: 3.5, formation: 'line' },
        { type: 'heavy', count: 2, start: 16, interval: 8, formation: 'center' },
      ] },
    { label: 'SWARM', speedMul: 1.25, hpMul: 1.2, fireMul: 1.1,
      asteroids: { count: 5, interval: 5 },
      spawns: [
        { type: 'drone', count: 12, start: 1.0, interval: 0.9, formation: 'pairs' },
        { type: 'drone', count: 6, start: 12, interval: 0.8, formation: 'sides' },
        { type: 'fighter', count: 6, start: 5.0, interval: 3.5, formation: 'line' },
        { type: 'heavy', count: 2, start: 18, interval: 9, formation: 'center' },
      ] },
    { label: 'ESCORT', speedMul: 1.3, hpMul: 1.25, fireMul: 1.15,
      asteroids: { count: 5, interval: 4.5 },
      spawns: [
        { type: 'drone', count: 8, start: 1.0, interval: 1.0, formation: 'stream' },
        { type: 'fighter', count: 8, start: 4.0, interval: 3.0, formation: 'vee' },
        { type: 'heavy', count: 3, start: 10, interval: 7, formation: 'center' },
      ] },
    { label: 'THE GAUNTLET', speedMul: 1.38, hpMul: 1.3, fireMul: 1.2,
      asteroids: { count: 6, interval: 4 },
      spawns: [
        { type: 'drone', count: 14, start: 0.5, interval: 0.8, formation: 'pairs' },
        { type: 'fighter', count: 8, start: 4.0, interval: 2.8, formation: 'sides' },
        { type: 'heavy', count: 3, start: 12, interval: 7, formation: 'center' },
      ] },
    { label: 'OVERLOAD', speedMul: 1.46, hpMul: 1.4, fireMul: 1.28,
      asteroids: { count: 6, interval: 3.5 },
      spawns: [
        { type: 'drone', count: 10, start: 0.5, interval: 0.9, formation: 'vee' },
        { type: 'fighter', count: 10, start: 3.0, interval: 2.6, formation: 'line' },
        { type: 'heavy', count: 4, start: 10, interval: 7, formation: 'center' },
      ] },
    { label: 'NOVA STRIKE', speedMul: 1.55, hpMul: 1.5, fireMul: 1.35,
      asteroids: { count: 7, interval: 3 },
      spawns: [
        { type: 'drone', count: 16, start: 0.5, interval: 0.7, formation: 'stream' },
        { type: 'fighter', count: 10, start: 3.0, interval: 2.4, formation: 'sides' },
        { type: 'heavy', count: 5, start: 8, interval: 7, formation: 'center' },
      ] },
  ],

  // --- Game states (T2.7, FR-1/FR-9) — consumed by src/game.js ---------------
  GAME: {
    deathDelay: 1.0,          // seconds between hull 0 and the game-over screen
    restartInputDelay: 0.5,   // game-over grace before restart input is accepted
    highScoreKey: 'novastrike.highscore', // localStorage key (FR-7)
    hullColorMinDeg: 0,       // hue at 0% hull (red) — HUD damage shift
    hullColorMaxDeg: 120,     // hue at 100% hull (green)
  },

  // Wave-flow pacing (banner → spawns → clear → breather → next banner)
  WAVE_FLOW: {
    bannerDuration: 2.0,   // "WAVE N" glitch banner on screen
    breatherDuration: 3.0, // calm gap between waves
    endDelay: 1.2,         // beat after the last enemy dies before wave "completes"
  },

  // --- Power-up drops (FR-6, T3.1) — orbs consumed by src/powerups.js ---------
  // combat.js rolls chance+weights per kill and emits gameBus 'drop' {type,x,y,z};
  // powerups.js spawns the orb. Orb velocity starts as a slow +Z drift (the
  // drop event carries no killer velocity; enemies overwhelmingly fly +Z, so
  // driftSpeed approximates inherited momentum).
  DROPS: {
    chance: 0.12,                        // ~12% per kill (FR-6)
    weights: { triple: 1.0, rapid: 1.1, laser: 1.0, shield: 1.2, repair: 1.1, nova: 0.55 },
    driftSpeed: 3,                       // slow drift toward +Z / the player
    driftRate: 1,                        // 1/s easing of orb velocity onto the drift
    magnetRadius: 9,                     // within this the orb accelerates
    magnetAccel: 45,
    magnetDamp: 3.5,                     // velocity damping while magnetizing
                                           // (terminal homing speed ≈ accel/damp ≈ 13 m/s)
    collectRadius: 2.2,                  // pickup distance from ship centre
    lifetime: 14,                        // orb despawn time
    radius: 0.8,                         // orb visual/collision radius
    colors: {
      triple: 0x2ee6ff, rapid: 0xffe23a, laser: 0xff8a20,
      shield: 0x3a8cff, repair: 0x3aff7a, nova: 0xff3ad4,
    },
    // Orb presentation (T3.1): distinct core geometry per type + HDR glow so
    // colors stay readable against the starfield and bloom picks them up.
    pool: 10,                            // concurrent orbs (exhausted → steal oldest)
    coreIntensity: 4,                    // HDR core color multiplier (→ bloom)
    glowIntensity: 1.5,                  // glow sprite HDR multiplier
    glowSize: 2.6,                       // glow sprite scale (m)
    coreSize: 0.42,                      // core geometry radius (m)
    bob: { amplitude: 0.35, speed: 2.4 },// gentle visual bob (physics position unaffected)
    spinSpeed: 2.2,                      // rad/s core spin
    fadeTime: 1.5,                       // fade out over the last seconds of lifetime
    burst: { life: 0.45, scale: 4 },     // collect burst sprite anim
  },

  // --- Power-up effects (FR-6, T3.2–T3.5) — applied by src/powerups.js ---------
  // Timed weapon durations live in WEAPONS.<mode>.duration (projectiles.js is
  // the other consumer); everything else about effects is here.
  //
  // Stacking rules (FR-6 "re-collecting refreshes/extends the timer; shield
  // hits stack"):
  //   • same timed weapon re-collected → timer REFRESHED to full duration
  //   • different timed weapon while one is active → REPLACES it (the weapon
  //     pipeline has a single mode; 'powerupExpired' {reason:'replaced'} fires)
  //   • shield re-collected → charges set to max (3), i.e. a full refresh
  POWERUPS: {
    shield: {
      charges: 3,                        // hits absorbed per pickup (FR-6)
      maxCharges: 3,                     // cap
      radius: 2.9,                       // bubble radius around the ship (m)
      color: 0x3a8cff,                   // same blue as the drop orb
      intensity: 2.2,                    // HDR multiplier (→ bloom)
      baseOpacity: 0.16,
      pulseSpeed: 2.2,                   // idle breathing (rad/s)
      pulseAmount: 0.05,
      hitFlashTime: 0.3,                 // brighten + swell on absorb
      hitOpacity: 0.55,
      hitScale: 1.18,
      scaleRate: 14,                     // 1/s smoothing of the swell/pulse scale
      breakTime: 0.35,                   // last-charge pop: expand + fade
      breakScale: 1.55,
      wireSegments: 24,                  // sphere geometry resolution
    },
    repair: {
      hull: 30,                          // +hull, clamped at PLAYER.hullMax
    },
    nova: {
      startRadius: 1.5,                  // shockwave visual start (m)
      endRadius: 14,                     // visual sweep only — the nova kill/clear
                                         // is instant and covers ALL active units
      life: 0.45,                        // visual ring lifetime (s)
      ringWidth: 0.12,                   // expanding ring thickness (fraction of radius)
      baseOpacity: 0.85,
      color: 0xff3ad4,                   // same magenta as the drop orb
      intensity: 3,
      flashOpacity: 0.5,                 // HUD white flash peak
    },
    collectFlash: { opacity: 0.22, life: 0.3 }, // HUD color flash on pickup
  },

  // --- Scoring combo (FR-7) — combat system (T2.6) applies these --------------
  COMBO: {
    max: 8,              // ×1 → ×8
    killsPerStep: 5,     // kills at a given step to reach the next one
    decayAfter: 5,       // seconds without a kill before decay starts
    decayInterval: 2.5,  // one step down per interval while decaying
    resetOnPlayerHit: true,
  },

  // --- Screen shake (FR-8) — system lands in T4.1, magnitudes live here -------
  // Units: metres of camera offset at peak, before the decay rate eats it.
  SCREEN_SHAKE: {
    playerHit: 0.35,
    explosionBase: 0.15,     // at zero distance from an explosion
    explosionMax: 0.8,       // clamp
    explosionFalloff: 45,    // metres over which shake fades to zero
    nova: 1.0,
    playerDeath: 1.4,
    decayRate: 3.2,          // exponential decay (1/s)
    maxOffset: 1.6,          // hard clamp so shake never breaks the frame
  },

  // --- FX parameters (FR-8 / FR-11) — consumed by Phase 4 polish --------------
  FX: {
    hitFlashTime: 0.08,      // enemy emissive pulse on hit
    hitFlashBoost: 2.5,      // emissiveIntensity added at peak hit flash
    hitFlashColor: 0xffffff, // emissive color blended in at peak hit flash
    particlePool: 512,       // shared burst particle budget
    ringPool: 8,             // shared shockwave ring budget
    lightPool: 4,            // shared point-light flash budget
    explosion: {
      particles: 42, particleSpeedMin: 6, particleSpeedMax: 18,
      particleLife: 0.9, particleSize: 0.28, particleIntensity: 2,
      ringStart: 0.5, ringEnd: 7, ringLife: 0.5,   // expanding shockwave ring
      ringWidth: 0.12, ringOpacity: 0.8,
      flashIntensity: 8, flashLife: 0.12, flashDistance: 35,
      color: 0xffa050,
    },
    bigExplosion: {          // player death / heavy kill
      particles: 120, particleLife: 1.4, ringEnd: 14,
      color: 0xff5030,
    },
    playerDeath: {
      slowMoDuration: 0.9,   // seconds of scaled time after hull reaches 0
      slowMoFactor: 0.35,    // world dt multiplier during the death beat
      color: 0xff7040,
    },
    nova: { radius: 90, life: 0.7, flashLife: 0.25 },
    powerupBurst: { particles: 26, speed: 10, life: 0.6 },
    floatingText: { life: 0.9, riseSpeed: 3, sizePx: 18 },
    engineTrail: {           // T4.3 thrust-reactive trail
      pool: 256,
      nozzles: [
        [-0.16, 0, 1.9],
        [0.16, 0, 1.9],
      ],
      idleRatePerNozzle: 16,
      thrustRatePerNozzle: 75,
      speed: 7.5,
      life: 0.55,
      size: 0.3,
      color: 0xff70e0,
      idleIntensity: 0.5,
      thrustIntensity: 1.5,
      jitter: 0.6,
      velocityCoupling: 0.7,
    },
  },

  // --- Render budget (T5.2) — consumed by src/main.js ---------------------------
  // Presentation/perf clamp, not gameplay: the bloom chain's cost scales with
  // the square of the drawing buffer, and devicePixelRatio 2 (Retina) at a
  // 1080p window means rendering 4× the gate pixels. 1.5 keeps crispness on
  // high-DPI displays at ~56% of those pixels.
  RENDER: {
    maxPixelRatio: 1.5,
  },

  // --- Atmosphere (FR-11, T4.6) — nebula backdrop + final atmosphere pass ----
  // Consumed by src/main.js (background/fog/bloom), src/starfield.js (layer
  // tables) and src/nebula.js (backdrop sprites). Pure presentation: nothing
  // here touches gameplay, and all backdrop motion is time-based — the seeded
  // RNG streams are never read, so determinism is unaffected by construction.
  ATMOSPHERE: {
    background: 0x03040a,   // deep-space clear colour; the fog matches it
    fog: { density: 0.0018 }, // FogExp2 — depth cue on distant GEOMETRY only
                              // (stars + nebulae render fog-free by design)
    bloom: { strength: 0.9, radius: 0.55, threshold: 0.85 }, // only bright emissives glow
    starfield: {
      depth: 520,           // m of star-filled space in front of the camera
      wrapMargin: 20,       // m behind the camera before a star recycles
      layers: [
        { // Far: dim carpet — thinned slightly (T4.6) so the nebulae read through
          count: 1200, spread: 300, size: 1.1, speed: 3, opacity: 0.5,
          tints: [0xffffff, 0xcdd8ff, 0xffffff, 0xdfe8ff],
        },
        { // Mid: moderate — carries most of the parallax feel
          count: 550, spread: 180, size: 1.9, speed: 10, opacity: 0.8,
          tints: [0xffffff, 0xaecbff, 0xffffff, 0x7df9ff],
        },
        { // Near: sparse, fast palette accents (cyan / magenta)
          count: 160, spread: 100, size: 3.2, speed: 24, opacity: 0.95,
          tints: [0xffffff, 0x7df9ff, 0xff4fd8, 0xbfcfff],
        },
      ],
    },
    // Nebula backdrop (T4.6): additive sprites using the existing T1.6 albedo
    // PNGs — no new art. Off-centre placement + low opacity keep the central
    // combat corridor dark (enemy/projectile readability); additive blending
    // can only add light and the luminance stays under the bloom threshold.
    //   size/position in m · rotationDeg = initial in-screen rotation
    //   parallax       = fraction of chase-camera X/Y the sheet follows
    //                    (smaller = feels further away)
    //   drift          = slow rotation (deg/s) + Y sway (amp m, speed Hz)
    //   renderOrder    = negative → draws before the starfield (backdrop)
    nebula: {
      layers: [
        {
          texture: 'assets/textures/nebula_purple.png',
          size: 640,
          position: { x: -160, y: 85, z: -580 }, // upper-left violet wash
          rotationDeg: 24,
          opacity: 0.32,
          tint: 0xa882ff,
          parallax: 0.05,
          drift: { rotDegPerSec: 0.3, swayAmp: 7, swaySpeed: 0.045 },
          renderOrder: -3,
        },
        {
          texture: 'assets/textures/nebula_cyan.png',
          size: 470,
          position: { x: 175, y: -95, z: -440 }, // lower-right cyan counterpoint
          rotationDeg: -38,
          opacity: 0.26,
          tint: 0x6fd8ff,
          parallax: 0.08,
          drift: { rotDegPerSec: -0.22, swayAmp: 9, swaySpeed: 0.06 },
          renderOrder: -2,
        },
        {
          texture: 'assets/textures/nebula_purple.png', // same PNG rotated 90°+
          size: 720,                                     // → reads as a third shape
          position: { x: 40, y: -40, z: -700 },
          rotationDeg: -105,
          opacity: 0.16,
          tint: 0xff7ad0,            // magenta undertone behind everything
          parallax: 0.035,
          drift: { rotDegPerSec: 0.12, swayAmp: 5, swaySpeed: 0.03 },
          renderOrder: -4,
        },
      ],
    },
  },

  // --- HUD presentation (FR-9, T4.5) — consumed by src/hud.js -----------------
  // Feel-related durations/opacities for HUD feedback (NF-4 spirit); pure
  // chrome (fonts, sizes, borders, gradients) lives in the hud.js CSS.
  HUD: {
    hull: { warnFrac: 0.55, critFrac: 0.28 },   // staged bar/label/vignette (frac of max)
    damageFlash: { opacity: 0.55, life: 0.45 },  // red vignette on playerHit
    critVignette: { peakOpacity: 0.22, pulseSec: 1.2 }, // persistent low-hull warning
    bannerGlitchSec: 0.5,    // wave-banner glitch entrance duration
    comboPulseSec: 0.35,     // combo chip pop duration on increase
    killPopup: { windowSec: 0.12, color: '#7fe9ff', sizePx: 15 }, // aggregated "+N [×k]"
  },

  // --- Audio (FR-10 / TC-6, T4.4) — consumed by src/audio.js ------------------
  // Generated OGG assets provide the primary soundtrack and effects. The synth
  // specs remain as resilient fallbacks while a sample loads or if decoding is
  // unavailable. Every volume, transition time, path, and fallback knob lives
  // here.
  //
  //   tone layer   { wave, freq0, freq1?, dur, gain, filterFreq?, filterQ?,
  //                  detuneHz?, at? (delay s), count?, spacing? }
  //   noise layer  { gain, filter, freq0, freq1?, dur, q?, at? }
  //   swell layer  rising variant used by chargeTelegraph: tone/noise layers
  //                whose freq AND filter sweep up while the gain swells
  //                floor→peak across the whole dur (vs. the decay envelope
  //                the regular layers get); tone swell adds filterFreq0/1
  //   cooldown     min seconds between triggers of this SFX (rapid fire /
  //                nova multi-kills / laser per-hit spam are throttled)
  // Gains are linear multipliers into masterVolume; frequencies exponential.
  AUDIO: {
    enabled: true,                  // master kill-switch (false = fully silent)
    masterVolume: 0.5,
    muteKey: 'KeyM',                // keyboard mute toggle
    mutedKey: 'novastrike.muted',   // localStorage persistence ('1' | '0')
    attack: 0.008,                  // gain-envelope attack (anti-click, s)

    files: {
      music: {
        menu: 'assets/audio/music/menu_4100.ogg',
        gameOver: 'assets/audio/music/game_over_4111.ogg',
        waves: [
          'assets/audio/music/wave_01_4101.ogg',
          'assets/audio/music/wave_02_4102.ogg',
          'assets/audio/music/wave_03_4103.ogg',
          'assets/audio/music/wave_04_4104.ogg',
          'assets/audio/music/wave_05_4105.ogg',
          'assets/audio/music/wave_06_4106.ogg',
          'assets/audio/music/wave_07_4107.ogg',
          'assets/audio/music/wave_08_4108.ogg',
          'assets/audio/music/wave_09_4109.ogg',
          'assets/audio/music/wave_10_4110.ogg',
        ],
      },
      sfx: {
        playerShot: 'assets/audio/sfx/player_shot_5100.ogg',
        enemyShot: 'assets/audio/sfx/enemy_shot_5101.ogg',
        enemyCharge: 'assets/audio/sfx/enemy_charge_5102.ogg',
        chargeTelegraph: 'assets/audio/sfx/charge_telegraph_5103.ogg',
        enemyHit: 'assets/audio/sfx/enemy_hit_5104.ogg',
        explosion: 'assets/audio/sfx/explosion_5105.ogg',
        bigExplosion: 'assets/audio/sfx/big_explosion_5106.ogg',
        playerDeath: 'assets/audio/sfx/player_death_5107.ogg',
        playerHit: 'assets/audio/sfx/player_hit_5108.ogg',
        shieldHit: 'assets/audio/sfx/shield_hit_5109.ogg',
        shieldBreak: 'assets/audio/sfx/shield_break_5110.ogg',
        pickup: 'assets/audio/sfx/pickup_5111.ogg',
        nova: 'assets/audio/sfx/nova_5112.ogg',
        waveStart: 'assets/audio/sfx/wave_start_5113.ogg',
        waveComplete: 'assets/audio/sfx/wave_complete_5114.ogg',
        uiStart: 'assets/audio/sfx/ui_start_5115.ogg',
        gameOver: 'assets/audio/sfx/game_over_5116.ogg',
      },
    },

    sfx: {
      // FR-10 "laser fire (short pew)" / "enemy shot (lower pew)"
      playerShot:  { wave: 'square',   freq0: 880, freq1: 190, dur: 0.09, gain: 0.1, sampleGain: 0.16, cooldown: 0.03 },
      enemyShot:   { wave: 'triangle', freq0: 380, freq1: 95,  dur: 0.12, gain: 0.08, sampleGain: 0.14, cooldown: 0.05 },
      enemyCharge: { wave: 'sawtooth', freq0: 230, freq1: 48,  dur: 0.26, gain: 0.12, sampleGain: 0.3, cooldown: 0.1 }, // heavy's big red bolt
      // FR-4 heavy charge telegraph (T5.0): RISING wind-up tone while the
      // glow grows, handing off to the descending `enemyCharge` release sweep
      // at fire time. Swell layers (freq + filter sweep up, gain floor→peak
      // across `dur`, then a fast `release` cut). `dur` is only the fallback —
      // the live trigger passes ENEMIES.heavy.charge.telegraph so feel tweaks
      // to the wind-up length are followed automatically.
      chargeTelegraph: {
        cooldown: 0.2,
        sampleGain: 0.24,
        dur: 1.6,
        release: 0.06,
        growl: { wave: 'sawtooth', freq0: 48, freq1: 165, gain: 0.18,   // revving motor
                 filterFreq0: 220, filterFreq1: 1300, filterQ: 3.5 },
        whine: { wave: 'square', freq0: 180, freq1: 740, gain: 0.055, detuneHz: 7 }, // beating turbine
        hiss:  { gain: 0.045, filter: 'lowpass', freq0: 500, freq1: 3200, q: 0.8 },  // air intake
      },
      // Enemy took a non-fatal hit (blip + high tick)
      enemyHit: {
        cooldown: 0.045,
        sampleGain: 0.12,
        blip: { wave: 'square', freq0: 520, freq1: 300, dur: 0.05, gain: 0.06 },
        tick: { gain: 0.05, filter: 'highpass', freq0: 2600, freq1: 1800, dur: 0.05, q: 0.7 },
      },
      // FR-10 "explosion (noise burst + low thump)"; big = heavy kills
      explosion: {
        cooldown: 0.06,
        sampleGain: 0.28,
        noise: { gain: 0.26, filter: 'lowpass', freq0: 2600, freq1: 130, dur: 0.5, q: 0.8 },
        thump: { wave: 'sine', freq0: 130, freq1: 40, dur: 0.35, gain: 0.32 },
      },
      bigExplosion: {
        cooldown: 0.08,
        sampleGain: 0.36,
        noise: { gain: 0.36, filter: 'lowpass', freq0: 3200, freq1: 60, dur: 0.9, q: 0.9 },
        thump: { wave: 'sine', freq0: 95, freq1: 26, dur: 0.8, gain: 0.44 },
      },
      // FR-10 "big explosion for player death" (boom + descending tail)
      playerDeath: {
        sampleGain: 0.48,
        noise: { gain: 0.3, filter: 'lowpass', freq0: 3400, freq1: 45, dur: 1.0, q: 0.9 },
        thump: { wave: 'sine', freq0: 80, freq1: 22, dur: 0.95, gain: 0.5 },
        tail:  { wave: 'sawtooth', freq0: 420, freq1: 55, dur: 0.8, gain: 0.14 },
      },
      // FR-10 "player damage (low thud + alarm blip)"
      playerHit: {
        cooldown: 0.05,
        sampleGain: 0.34,
        thump: { wave: 'sine', freq0: 150, freq1: 45, dur: 0.22, gain: 0.34 },
        alarm: { wave: 'square', freq0: 780, freq1: 780, dur: 0.07, gain: 0.1, count: 2, spacing: 0.11 },
      },
      // FR-10 "shield hit (metallic ping)" — detuned pair beats like metal
      shieldHit: {
        cooldown: 0.04,
        sampleGain: 0.2,
        ping:    { wave: 'triangle', freq0: 1318, freq1: 1318, dur: 0.16, gain: 0.14, detuneHz: 9 },
        sparkle: { gain: 0.05, filter: 'highpass', freq0: 3200, freq1: 3200, dur: 0.05, q: 0.7 },
      },
      // FR-10 "shield break (crack)"
      shieldBreak: {
        sampleGain: 0.3,
        crack: { gain: 0.24, filter: 'bandpass', freq0: 1800, freq1: 240, dur: 0.28, q: 1.2 },
        drop:  { wave: 'square', freq0: 620, freq1: 130, dur: 0.2, gain: 0.14 },
      },
      // FR-10 "power-up collect (rising arpeggio, pitch per type)"
      pickup: {
        wave: 'triangle', gain: 0.14, sampleGain: 0.22, dur: 0.1, spacing: 0.07,
        semitones: [0, 4, 7],        // ascending major triad
        baseDefault: 523,
        base: { triple: 523, rapid: 587, laser: 659, shield: 440, repair: 392, nova: 330 },
      },
      // FR-10 "nova (deep boom + riser)"
      nova: {
        sampleGain: 0.5,
        riser: { wave: 'sawtooth', freq0: 150, freq1: 900, dur: 0.16, gain: 0.13 },
        noise: { gain: 0.4, filter: 'lowpass', freq0: 2400, freq1: 45, dur: 0.85, q: 0.9 },
        thump: { wave: 'sine', freq0: 60, freq1: 24, dur: 0.95, gain: 0.5 },
      },
      // FR-10 "wave start (sweep)"
      waveStart: { wave: 'sawtooth', freq0: 170, freq1: 690, dur: 0.45, gain: 0.12, sampleGain: 0.25, filterFreq: 1500, filterQ: 1 },
      waveComplete: { wave: 'triangle', gain: 0.13, sampleGain: 0.22, dur: 0.12, spacing: 0.12, notes: [523, 659] },
      uiStart:   { wave: 'square', freq0: 660, freq1: 880, dur: 0.1, gain: 0.1, sampleGain: 0.2 }, // confirm / game start
      gameOver:  { wave: 'triangle', gain: 0.14, sampleGain: 0.25, dur: 0.2, spacing: 0.17, notes: [440, 330, 220] },
    },

    // Generated soundtrack: menu + one track per wave + game-over requiem.
    // Transitions run through overlapping GainNodes for equal-duration fades.
    music: {
      enabled: true,
      gain: 0.42,
      crossfade: 2.25,
      stopPadding: 0.1,
    },
  },
};
