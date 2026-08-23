// ============================================================================
// PROJECTILES — pooled player lasers, enemy shots, piercing beam (T2.3, FR-3)
// ----------------------------------------------------------------------------
// Everything that flies is pooled: player bolts, piercing beams, enemy shots
// and muzzle flashes. Pools are fully pre-allocated at creation; the update
// path performs ZERO allocations (no `new`, no array growth) — scratch
// vectors/matrices are module-level. If a pool is exhausted the oldest active
// shot is silently recycled, so spawning can never fail or GC-hitch.
//
// Visual per bolt: bright additive core box + two crossed gradient tail
// planes (the streak) + a camera-facing glow sprite (reads from dead astern).
// HDR colors (intensity > 1) push past the bloom threshold.
//
// API for other systems:
//   createProjectiles(scene)            → system (below)
//   system.update(dt, player)           → fire control + movement + culling
//   system.setPlayerWeaponMode(mode, duration?)
//     mode: 'default' | 'triple' | 'rapid' | 'laser'
//     duration defaults to the tuning value; 0 = until switched. Phase 3
//     power-ups call this; the built-in timer reverts to 'default'.
//   system.spawnEnemyShot(pos, dir, opts?) → enemy shot record
//     opts: { speed, damage, radius, life, scale, variant: 'charge' }
//   system.spawnPlayerShot(pos, dir, opts?) → player bolt / beam record
//   Collision (T2.6): iterate system.playerShots / system.enemyShots, check
//   rec.active, then rec.position / rec.radius / rec.damage / rec.pierce.
//   On hit call system.killPlayerShot(rec) — unless rec.pierce, in which case
//   the shot survives (that's the laser power-up's whole trick).
//   system.reset() clears everything (instant restart, NF-5).
// ============================================================================

import * as THREE from 'three';
import { TUNING } from './tuning.js';
import { isFiring } from './input.js';
import { weaponRng } from './rng.js';

const { PROJECTILES, WEAPONS } = TUNING;
const degToRad = THREE.MathUtils.degToRad;

// --- Scratch objects (hot-path reuse; never allocate in update) ---------------
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const FORWARD_Z = new THREE.Vector3(0, 0, 1); // bolts orient +Z along velocity

// --- Shared FX textures (canvas-generated once) --------------------------------
function makeTailTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  // Top of image maps to v=1 (far tail end): transparent → opaque at the bolt
  const grad = ctx.createLinearGradient(0, 0, 0, 128);
  grad.addColorStop(0, 'rgba(255,255,255,0)');
  grad.addColorStop(1, 'rgba(255,255,255,1)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 16, 128);
  return new THREE.CanvasTexture(canvas);
}

function makeGlowTexture() {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.25, 'rgba(255,255,255,0.6)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(canvas);
}

const tailTexture = makeTailTexture();
const glowTexture = makeGlowTexture();

// --- Material / geometry builders (init-time only) ------------------------------
function hdr(hex, intensity) {
  return new THREE.Color(hex).multiplyScalar(intensity);
}

function coreMaterial(spec) {
  return new THREE.MeshBasicMaterial({
    color: hdr(spec.coreColor, spec.coreIntensity),
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
    fog: false,
  });
}

function tailMaterial(spec) {
  return new THREE.MeshBasicMaterial({
    map: tailTexture,
    blending: THREE.AdditiveBlending,
    transparent: true,
    opacity: spec.tailOpacity,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
  });
}

function glowMaterial(spec) {
  return new THREE.SpriteMaterial({
    map: glowTexture,
    color: hdr(spec.glowColor, spec.glowIntensity),
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  });
}

// One bolt = core box + two crossed tail planes + glow sprite. Child order is
// deterministic ([tailA, tailB, glow]) — enemy variants swap materials by index.
function makeBoltFactory(spec) {
  const coreGeo = new THREE.BoxGeometry(spec.width, spec.width, spec.length);
  const tailGeoA = new THREE.PlaneGeometry(spec.width * 2.4, spec.tailLength);
  tailGeoA.rotateX(-Math.PI / 2); // plane into XZ; v=0 edge ends up at +Z (bolt end)
  const tailGeoB = tailGeoA.clone();
  tailGeoB.rotateZ(Math.PI / 2); // crossed 90° so the streak reads from any side
  const coreMat = coreMaterial(spec);
  const tailMat = tailMaterial(spec);
  const glowMat = glowMaterial(spec);
  const tailZ = -(spec.length / 2 + spec.tailLength / 2);

  return function buildBolt() {
    const core = new THREE.Mesh(coreGeo, coreMat);
    const tailA = new THREE.Mesh(tailGeoA, tailMat);
    tailA.position.z = tailZ;
    const tailB = new THREE.Mesh(tailGeoB, tailMat);
    tailB.position.z = tailZ;
    const glow = new THREE.Sprite(glowMat);
    glow.scale.setScalar(spec.glow);
    core.add(tailA, tailB, glow);
    return core;
  };
}

// Enemy shots swap between "normal" (orange) and "charge" (big red) material
// sets at spawn time — sets prebuilt, swap is 4 reference assignments.
function makeEnemyMaterialSets() {
  const base = PROJECTILES.enemyShot;
  const charge = base.charge;
  return {
    normal: { core: coreMaterial(base), tail: tailMaterial(base), glow: glowMaterial(base) },
    charge: { core: coreMaterial(charge), tail: tailMaterial(charge), glow: glowMaterial(charge) },
  };
}

// --- Pool factory ----------------------------------------------------------------
// records: fixed array, `active` flag; free: index stack for O(1) spawn; when
// empty, a round-robin cursor steals the oldest-ish active record.
function createPool(scene, size, meshFactory, kind) {
  const group = new THREE.Group();
  group.name = `pool:${kind}`;
  scene.add(group);
  const records = new Array(size);
  const free = [];
  for (let i = 0; i < size; i++) {
    const mesh = meshFactory();
    mesh.visible = false;
    group.add(mesh);
    records[i] = {
      idx: i,
      active: false,
      kind,
      mesh,
      position: mesh.position, // alias — zero-copy access for collision code
      vel: new THREE.Vector3(),
      life: 0,
      damage: 0,
      radius: 0,
      pierce: false,
    };
    free.push(i);
  }
  return { records, free, group, cursor: 0, kind };
}

function acquire(pool) {
  const rec = pool.free.length > 0
    ? pool.records[pool.free.pop()]
    : pool.records[pool.cursor++ % pool.records.length]; // steal: spawn never fails
  rec.active = true;
  rec.mesh.visible = true;
  return rec;
}

function release(pool, rec) {
  if (!rec.active) return;
  rec.active = false;
  rec.mesh.visible = false;
  pool.free.push(rec.idx);
}

// --- Weapon geometry derived once from tuning -------------------------------------
// Muzzle offsets as Vector3s (ship-local space).
const DEFAULT_MUZZLES = WEAPONS.default.muzzles.map((m) => new THREE.Vector3(m[0], m[1], m[2]));
const TRIPLE_MUZZLE = new THREE.Vector3(...WEAPONS.triple.muzzle);
const LASER_MUZZLE = new THREE.Vector3(...WEAPONS.laser.muzzle);

// Triple spread: precomputed unit dirs, ±spreadDeg around forward (-Z).
const TRIPLE_DIRS = [-WEAPONS.triple.spreadDeg, 0, WEAPONS.triple.spreadDeg].map((deg) => {
  const dir = new THREE.Vector3(0, 0, -1);
  dir.applyAxisAngle(new THREE.Vector3(0, 1, 0), degToRad(deg));
  return dir.normalize();
});

const JITTER_RAD = degToRad(WEAPONS.default.spreadJitterDeg);
const FIRE_FORWARD = new THREE.Vector3(0, 0, -1);
const _muzzleA = new THREE.Vector3(); // muzzle world positions (fire path)
const _muzzleB = new THREE.Vector3();
const _jitterDir = new THREE.Vector3();

// Precomputed fire descriptors — the fire path allocates nothing per shot.
const EMPTY_OPTS = {}; // shared "no overrides" (spawnInto never mutates opts)
const PLAYER_FIRE_SPEC = {
  speed: WEAPONS.default.projectileSpeed, damage: WEAPONS.default.damage,
  radius: PROJECTILES.playerShot.radius, life: PROJECTILES.playerShot.life,
};
const TRIPLE_FIRE_SPEC = {
  speed: WEAPONS.default.projectileSpeed, damage: WEAPONS.triple.damage,
  radius: PROJECTILES.playerShot.radius, life: PROJECTILES.playerShot.life,
};
const LASER_FIRE_SPEC = {
  speed: WEAPONS.laser.projectileSpeed, damage: WEAPONS.laser.damage,
  radius: PROJECTILES.beam.radius, life: PROJECTILES.beam.life,
};
const LASER_FIRE_OPTS = { pierce: WEAPONS.laser.pierce };
const ENEMY_SPECS = {
  normal: { speed: PROJECTILES.enemyShot.speed, damage: PROJECTILES.enemyShot.damage,
            radius: PROJECTILES.enemyShot.radius, life: PROJECTILES.enemyShot.life },
  charge: { speed: PROJECTILES.enemyShot.charge.speed, damage: PROJECTILES.enemyShot.charge.damage,
            radius: PROJECTILES.enemyShot.charge.radius, life: PROJECTILES.enemyShot.charge.life },
};
const ENEMY_DEFAULT_OPTS = {
  normal: EMPTY_OPTS,
  charge: { scale: PROJECTILES.enemyShot.charge.scale },
};
const DEBUG_LIFE_OPTS = { life: 30 }; // debugStress only — shots linger on field

// ============================================================================
// createProjectiles(scene) → projectile system
// ============================================================================
export function createProjectiles(scene) {
  const playerPool = createPool(scene, PROJECTILES.pools.player, makeBoltFactory(PROJECTILES.playerShot), 'player-shot');
  const beamPool = createPool(scene, PROJECTILES.pools.beam, makeBoltFactory(PROJECTILES.beam), 'beam');
  const enemyPool = createPool(scene, PROJECTILES.pools.enemy, makeBoltFactory(PROJECTILES.enemyShot), 'enemy-shot');
  const enemyMats = makeEnemyMaterialSets();

  // Muzzle-flash pool: sprites with per-instance materials (opacity animates).
  const flashSpec = PROJECTILES.muzzleFlash;
  const flashMatBase = new THREE.SpriteMaterial({
    map: glowTexture,
    color: hdr(flashSpec.color, flashSpec.intensity),
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  });
  const flashes = [];
  const flashGroup = new THREE.Group();
  flashGroup.name = 'pool:muzzle-flash';
  scene.add(flashGroup);
  for (let i = 0; i < PROJECTILES.pools.muzzleFlash; i++) {
    const sprite = new THREE.Sprite(flashMatBase.clone());
    sprite.visible = false;
    sprite.scale.setScalar(flashSpec.size);
    flashGroup.add(sprite);
    flashes.push({ active: false, sprite, life: 0 });
  }

  // -- Weapon-mode state (Phase 3 sets modes; the timer auto-reverts) ----------
  let weaponMode = 'default';
  let modeTimer = 0;
  let fireCooldown = 0;

  function setPlayerWeaponMode(mode, duration) {
    if (!(mode in WEAPONS) && mode !== 'default') return;
    weaponMode = mode;
    modeTimer = duration !== undefined ? duration : (WEAPONS[mode] ? WEAPONS[mode].duration : 0);
  }

  function currentFireInterval() {
    if (weaponMode === 'rapid') return WEAPONS.default.fireInterval / WEAPONS.rapid.fireRateMul;
    if (weaponMode === 'laser') return WEAPONS.laser.fireInterval;
    return WEAPONS.default.fireInterval;
  }

  // -- Low-level spawn -----------------------------------------------------------
  // dir is normalized internally. Returns the record (or a stolen one).
  // Piercing shots carry a lazily-created hit-set (enemy ids already damaged)
  // so the beam damages each enemy at most once while passing through (T2.6).
  // Allocated at most once per pooled record — never in the per-frame path.
  function spawnInto(pool, spec, pos, dir, opts = EMPTY_OPTS) {
    const { speed, damage, radius, life, pierce = false, scale = 1 } = opts;
    const rec = acquire(pool);
    rec.position.copy(pos);
    rec.vel.copy(dir).normalize().multiplyScalar(speed !== undefined ? speed : spec.speed);
    rec.life = life !== undefined ? life : spec.life;
    rec.damage = damage !== undefined ? damage : spec.damage;
    rec.radius = radius !== undefined ? radius : spec.radius;
    rec.pierce = pierce;
    if (pierce) {
      if (rec.__hits) rec.__hits.clear();
      else rec.__hits = new Set();
    }
    _q.setFromUnitVectors(FORWARD_Z, _v.copy(dir).normalize());
    rec.mesh.quaternion.copy(_q);
    rec.mesh.scale.setScalar(scale);
    return rec;
  }

  function spawnMuzzleFlash(pos) {
    let flash = null;
    for (let i = 0; i < flashes.length; i++) {
      if (!flashes[i].active) { flash = flashes[i]; break; }
    }
    if (!flash) return; // flashes are cosmetic — dropping one is fine
    flash.active = true;
    flash.sprite.visible = true;
    flash.sprite.position.copy(pos);
    flash.sprite.material.opacity = 1;
    flash.sprite.material.rotation = weaponRng.next() * Math.PI * 2;
    flash.life = flashSpec.life;
  }

  // -- Player fire control ---------------------------------------------------
  // dir with a touch of jitter so volleys don't read laser-straight.
  function jitteredForward(out) {
    out.copy(FIRE_FORWARD);
    if (JITTER_RAD > 0) {
      _e.set((weaponRng.next() - 0.5) * JITTER_RAD, (weaponRng.next() - 0.5) * JITTER_RAD, 0);
      _q.setFromEuler(_e);
      out.applyQuaternion(_q);
    }
    return out;
  }

  // Muzzle world position: ship-local offset rotated by the banked model.
  function muzzleWorld(offset, player, out) {
    return out.copy(offset).applyQuaternion(player.model.quaternion).add(player.position);
  }

  function fireVolley(player) {
    if (weaponMode === 'laser') {
      muzzleWorld(LASER_MUZZLE, player, _muzzleA);
      spawnInto(beamPool, LASER_FIRE_SPEC, _muzzleA, FIRE_FORWARD, LASER_FIRE_OPTS);
      spawnMuzzleFlash(_muzzleA);
      if (api.onPlayerVolley) api.onPlayerVolley(weaponMode);
      return;
    }

    if (weaponMode === 'triple') {
      muzzleWorld(TRIPLE_MUZZLE, player, _muzzleA);
      for (let i = 0; i < TRIPLE_DIRS.length; i++) {
        spawnInto(playerPool, TRIPLE_FIRE_SPEC, _muzzleA, TRIPLE_DIRS[i], EMPTY_OPTS);
      }
      spawnMuzzleFlash(_muzzleA);
      if (api.onPlayerVolley) api.onPlayerVolley(weaponMode);
      return;
    }

    // default & rapid: twin parallel bolts from the wing cannons
    muzzleWorld(DEFAULT_MUZZLES[0], player, _muzzleA);
    muzzleWorld(DEFAULT_MUZZLES[1], player, _muzzleB);
    spawnInto(playerPool, PLAYER_FIRE_SPEC, _muzzleA, jitteredForward(_jitterDir), EMPTY_OPTS);
    spawnInto(playerPool, PLAYER_FIRE_SPEC, _muzzleB, jitteredForward(_jitterDir), EMPTY_OPTS);
    spawnMuzzleFlash(_muzzleA);
    spawnMuzzleFlash(_muzzleB);
    if (api.onPlayerVolley) api.onPlayerVolley(weaponMode);
  }

  // -- Public spawn APIs ------------------------------------------------------
  // Enemy shots: opts = { speed, damage, radius, life, scale, variant }.
  // variant 'charge' swaps to the big red material set and scales up (pass
  // scale explicitly if you provide custom opts for a charge shot).
  function spawnEnemyShot(pos, dir, opts) {
    const charge = opts !== undefined && opts.variant === 'charge';
    const rec = spawnInto(
      enemyPool,
      charge ? ENEMY_SPECS.charge : ENEMY_SPECS.normal,
      pos, dir,
      opts !== undefined ? opts : (charge ? ENEMY_DEFAULT_OPTS.charge : ENEMY_DEFAULT_OPTS.normal),
    );
    rec.kind = charge ? 'enemy-charge' : 'enemy-shot';
    const set = charge ? enemyMats.charge : enemyMats.normal;
    rec.mesh.material = set.core;
    rec.mesh.children[0].material = set.tail;
    rec.mesh.children[1].material = set.tail;
    rec.mesh.children[2].material = set.glow;
    if (api.onEnemyShot) api.onEnemyShot(rec.kind);
    return rec;
  }

  // Player bolt / beam: opts = { pool: 'player'|'beam', speed, damage, radius,
  // life, pierce, scale }. Defaults to the default-weapon bolt.
  function spawnPlayerShot(pos, dir, opts) {
    if (opts !== undefined && opts.pool === 'beam') {
      const rec = spawnInto(beamPool, LASER_FIRE_SPEC, pos, dir, opts);
      rec.pierce = opts.pierce !== undefined ? opts.pierce : true;
      return rec;
    }
    return spawnInto(playerPool, PLAYER_FIRE_SPEC, pos, dir, opts !== undefined ? opts : EMPTY_OPTS);
  }

  // -- Update: fire control, movement, culling, flash fade --------------------
  function updateRecords(pool, dt) {
    const d = PROJECTILES.despawn;
    const records = pool.records;
    for (let i = 0; i < records.length; i++) {
      const rec = records[i];
      if (!rec.active) continue;
      rec.life -= dt;
      rec.position.addScaledVector(rec.vel, dt);
      if (rec.life <= 0
        || rec.position.z < d.zMin || rec.position.z > d.zMax
        || rec.position.x < -d.xLimit || rec.position.x > d.xLimit
        || rec.position.y < -d.yLimit || rec.position.y > d.yLimit) {
        release(pool, rec);
      }
    }
  }

  function update(dt, player) {
    // Timed weapon modes revert to the default weapon (Phase 3 refreshes them).
    if (modeTimer > 0) {
      modeTimer -= dt;
      if (modeTimer <= 0) weaponMode = 'default';
    }

    // Hold-to-fire: Space or left mouse. Fires the instant cooldown allows.
    fireCooldown -= dt;
    if (fireCooldown < -1) fireCooldown = -1; // don't accumulate unbounded
    if (player && player.alive !== false && isFiring() && fireCooldown <= 0) {
      fireVolley(player);
      fireCooldown = currentFireInterval();
    }

    updateRecords(playerPool, dt);
    updateRecords(beamPool, dt);
    updateRecords(enemyPool, dt);

    for (let i = 0; i < flashes.length; i++) {
      const f = flashes[i];
      if (!f.active) continue;
      f.life -= dt;
      if (f.life <= 0) {
        f.active = false;
        f.sprite.visible = false;
      } else {
        f.sprite.material.opacity = f.life / flashSpec.life;
      }
    }
  }

  function reset() {
    [playerPool, beamPool, enemyPool].forEach((pool) => {
      for (let i = 0; i < pool.records.length; i++) release(pool, pool.records[i]);
    });
    for (let i = 0; i < flashes.length; i++) {
      flashes[i].active = false;
      flashes[i].sprite.visible = false;
    }
    weaponMode = 'default';
    modeTimer = 0;
    fireCooldown = 0;
  }

  // QA/debug helper: floods the field with n player + n enemy shots so the
  // tester can verify 300+ live projectiles without GC hitches.
  function debugStress(n) {
    for (let i = 0; i < n; i++) {
      const px = weaponRng.range(-40, 40);
      const py = weaponRng.range(-20, 20);
      const pz = -20 - weaponRng.range(0, 100);
      _v.set(px, py, pz);
      spawnInto(playerPool, PLAYER_FIRE_SPEC, _v, TRIPLE_DIRS[i % TRIPLE_DIRS.length], DEBUG_LIFE_OPTS);
      _v.set(px, py, pz + 5);
      spawnEnemyShot(_v, TRIPLE_DIRS[(i + 1) % TRIPLE_DIRS.length], DEBUG_LIFE_OPTS);
    }
  }

  function getActiveCounts() {
    const count = (pool) => pool.records.reduce((n, r) => n + (r.active ? 1 : 0), 0);
    return { player: count(playerPool), beam: count(beamPool), enemy: count(enemyPool) };
  }

  const api = {
    // Live record arrays for collision iteration (check `.active`; records are
    // stable objects — `position` aliases the mesh position, zero copy).
    playerShots: playerPool.records,
    beams: beamPool.records,
    enemyShots: enemyPool.records,

    // Settable audio hooks (T4.4, src/audio.js): called once per player volley
    // (mode: 'default'|'triple'|'rapid'|'laser') and per enemy shot
    // ('enemy-shot'|'enemy-charge'). Deliberately NOT bus events — they'd bloat
    // the harness event log.
    onPlayerVolley: null,
    onEnemyShot: null,

    update,
    reset,
    setPlayerWeaponMode,
    getPlayerWeaponMode: () => weaponMode,
    spawnEnemyShot,
    spawnPlayerShot,
    killPlayerShot: (rec) => release(rec.kind === 'beam' ? beamPool : playerPool, rec),
    killEnemyShot: (rec) => release(enemyPool, rec),
    getActiveCounts,
    debugStress,
  };
  return api;
}
