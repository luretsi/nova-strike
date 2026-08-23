// ============================================================================
// ENEMIES — pooled enemy AI (T2.4, FR-4)
// ----------------------------------------------------------------------------
// One pool per type (drone / fighter / heavy / asteroid), fully pre-allocated
// at boot: model clones get PER-INSTANCE materials so telegraph glows (and the
// T2.6 hit-flashes) never bleed across instances. The update path allocates
// nothing — every shot descriptor and scratch vector is prebuilt. All behaviour
// numbers come from TUNING.ENEMIES; per-wave multipliers (speedMul / hpMul /
// fireMul) are passed into spawn() by the wave system.
//
// Behaviours (FR-4):
//   drone    — fast approach with sine-weave X + soft homing onto the player
//              (kamikaze); no weapons.
//   fighter  — approach to holdDistance, X strafe, telegraphed aimed bursts:
//              gun-port glow ramps over `telegraph` seconds, then a 1–3 shot
//              burst at the PREDICTED player position; breaks away after
//              holdTime and stops firing.
//   heavy    — slow forward drift; 5-way spread volley fanned around the
//              direction to the player (aim stays fixed while the fan moves
//              with the hull — dodge the walls); periodically a telegraphed
//              charge shot: emissive + nose glow + hull swell wind-up plus a
//              rising tone (gameBus 'enemyChargeTelegraph' → audio's
//              chargeTelegraph SFX, T5.0/FR-4), then one big slow shot aimed
//              at the player's CURRENT position (no lead — strafing dodges
//              it). No spread volleys mid-windup.
//   asteroid — dumb drift + tumble, no weapons; HP lives on the record.
//
// All enemies enter at WORLD.spawnZ (deep -Z, far outside the play field) and
// fly in — nothing pops inside the player's view. Units are released when they
// pass WORLD.exitZ (behind the camera) or, for asteroids, drift out laterally.
//
// API (for waves.js + the T2.6 combat coder):
//   createEnemies(scene, projectiles) → Promise<system>
//   system.spawn(type, opts) → record | null
//       opts: { x, y, z?, speedMul?, hpMul?, fireMul?, scale? (asteroid) }
//   system.update(dt, player)     — behaviours + exits + TEMP contact check
//   system.kill(idOrRecord, cause) → boolean (true if it was active)
//       causes: 'weapon' | 'contact' | 'exit' | 'nova' | … (free-form string)
//   system.clear()                — release everything (reset() is an alias)
//   system.activeCount()          — live units across all pools
//   system.forEach(cb)            — iterate active records (cb(rec))
//   system.byType                 — { drone, fighter, heavy, asteroid } record
//       arrays for collision iteration; check `.active` (same pattern as
//       projectiles.playerShots). Stable objects, position aliases the mesh.
//   system.on('killed', cb)       — cb(type, cause, rec); fired BEFORE the
//       record returns to the pool, so rec.position is valid synchronously.
//
// Record fields the combat coder (T2.6) consumes:
//   position, radius, hp (decrement it; call kill(rec, 'weapon') at ≤ 0),
//   score, contactDamage, type, id
//
//   TEMP note removed (T2.6): contact damage, i-frames, HP/death flow, score,
//   combo and drops all live in src/combat.js — this module only simulates,
//   exits and releases units. kill() causes used by combat: 'shot' | 'contact'.
// ============================================================================

import * as THREE from 'three';
import { TUNING } from './tuning.js';
import { loadModel } from './assets.js';
import { createEmitter, gameBus } from './events.js';
import { spawnRng, burstRng } from './rng.js';

const { ENEMIES, WORLD, MODELS, PROJECTILES, FX } = TUNING;
const hitFlashColor = new THREE.Color(FX.hitFlashColor);
const degToRad = THREE.MathUtils.degToRad;
const TWO_PI = Math.PI * 2;

// --- Scratch objects (hot-path reuse; never allocate in update) ---------------
const _muzzle = new THREE.Vector3();
const _shotPos = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _fan = new THREE.Vector3();
const _target = new THREE.Vector3();
const UP_Y = new THREE.Vector3(0, 1, 0);
const EMPTY_SPAWN_OPTS = {};

// --- Prebuilt enemy shot descriptors (values are constant per type; fireMul
// only scales cadence, never shot stats — so these are built once, and firing
// allocates nothing). spawnEnemyShot never mutates opts. -----------------------
const FIGHTER_SHOT_OPTS = {
  speed: ENEMIES.fighter.attack.shotSpeed,
  damage: ENEMIES.fighter.attack.shotDamage,
  radius: ENEMIES.fighter.attack.shotRadius,
  life: PROJECTILES.enemyShot.life,
};
const HEAVY_SHOT_OPTS = {
  speed: ENEMIES.heavy.attack.shotSpeed,
  damage: ENEMIES.heavy.attack.shotDamage,
  radius: ENEMIES.heavy.attack.shotRadius,
  life: PROJECTILES.enemyShot.life,
};
const HEAVY_CHARGE_OPTS = {
  variant: 'charge', // big red bolt via the charge material set (projectiles.js)
  speed: ENEMIES.heavy.charge.speed,
  damage: ENEMIES.heavy.charge.damage,
  radius: ENEMIES.heavy.charge.radius,
  life: PROJECTILES.enemyShot.charge.life,
  scale: PROJECTILES.enemyShot.charge.scale,
};

// --- Telegraph glow sprite texture (canvas, built once) ------------------------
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
const glowTexture = makeGlowTexture();

// --- Per-instance material helpers ---------------------------------------------
// loadModel() clones share materials with the template; clone them per pooled
// instance so emissive animations (telegraphs here, T2.6 hit-flashes later)
// stay per-enemy.
function cloneMaterials(root) {
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.material = Array.isArray(o.material)
      ? o.material.map((m) => m.clone())
      : o.material.clone();
  });
}

function collectEmissive(root, out) {
  root.traverse((o) => {
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (let i = 0; i < mats.length; i++) {
      const m = mats[i];
      if (m.emissiveIntensity !== undefined) {
        out.push({ m, base: m.emissiveIntensity, baseColor: m.emissive.clone() });
      }
    }
  });
}

// ============================================================================
// createEnemies(scene, projectiles) → enemy system
// ============================================================================
export async function createEnemies(scene, projectiles) {
  const emitter = createEmitter();
  const pools = {};
  const poolList = [];
  let idCounter = 0;

  // -- Pool construction (boot time only) --------------------------------------
  for (const type of Object.keys(ENEMIES.pools)) {
    const size = ENEMIES.pools[type];
    const fx = ENEMIES.telegraphFx[type];
    const noseZ = MODELS[type].referenceSize * 0.5; // local -Z front of the model

    const group = new THREE.Group();
    group.name = `pool:enemy-${type}`;
    scene.add(group);

    const records = new Array(size);
    const free = [];
    for (let i = 0; i < size; i++) {
      const mesh = await loadModel(type); // template cached after the first call
      cloneMaterials(mesh);

      let glow = null;
      if (fx) {
        const mat = new THREE.SpriteMaterial({
          map: glowTexture,
          color: new THREE.Color(fx.glowColor).multiplyScalar(2), // HDR → blooms
          blending: THREE.AdditiveBlending,
          transparent: true,
          depthWrite: false,
          fog: false,
        });
        glow = new THREE.Sprite(mat);
        glow.position.set(0, 0, -noseZ); // model-local front (= toward player once yawed)
        glow.visible = false;
        mesh.add(glow);
      }

      mesh.visible = false;
      group.add(mesh);

      const mats = [];
      collectEmissive(mesh, mats);

      records[i] = {
        idx: i,
        active: false,
        id: 0,
        type,
        mesh,
        position: mesh.position, // alias — zero-copy access for collision code
        radius: MODELS[type].collisionRadius,
        hp: 0,
        score: 0,
        contactDamage: 0,
        speedMul: 1,
        fireMul: 1,
        age: 0,
        state: 'approach',
        baseScale: 1,
        mats,
        glow,
        hitFlash: 0,
        emissiveT: 0,
        teleBoost: fx ? fx.emissiveBoost : 0,
        glowSize: fx ? fx.glowSize : 0,
        windupScale: fx && fx.windupScale ? fx.windupScale : 1,
        // drone
        baseX: 0,
        baseY: 0,
        phase: 0,
        // fighter
        spawnX: 0,
        strafeCenter: 0,
        strafePhase: 0,
        holdTimer: 0,
        attackTimer: 0,
        teleTime: 0,
        burstLeft: 0,
        shotTimer: 0,
        // heavy
        spreadTimer: 0,
        chargeTimer: 0,
        chargeState: 0,
        chargeTime: 0,
        // asteroid
        vel: new THREE.Vector3(),
        spinX: 0,
        spinY: 0,
        spinZ: 0,
      };
      free.push(i);
    }
    pools[type] = { records, free, cursor: 0 };
    poolList.push(pools[type]);
  }

  // -- Pool acquire/release (same contract as projectiles.js) -------------------
  // Exhausted pool → steal the oldest-ish active record; spawn never fails.
  function acquire(pool) {
    const rec = pool.free.length > 0
      ? pool.records[pool.free.pop()]
      : pool.records[pool.cursor++ % pool.records.length];
    rec.active = true;
    rec.mesh.visible = true;
    return rec;
  }

  function release(rec) {
    rec.active = false;
    rec.mesh.visible = false;
    // Restore everything a behaviour may have touched, so a stolen record
    // (or the next spawn) starts from a clean slate.
    rec.hitFlash = 0;
    rec.emissiveT = 0;
    setEmissive(rec, 0);
    setGlow(rec, 0);
    rec.mesh.scale.setScalar(rec.baseScale);
    pools[rec.type].free.push(rec.idx);
  }

  // -- Telegraph visual helpers ---------------------------------------------------
  // t = 0..1 (0 = idle, 1 = fully telegraphed). Cheap by design: a handful of
  // material property writes, no allocation.
  function setEmissive(rec, t) {
    rec.emissiveT = t;
    const boost = rec.teleBoost * t;
    const hit = rec.hitFlash > 0 ? (rec.hitFlash / FX.hitFlashTime) * FX.hitFlashBoost : 0;
    const flash = hit > 0 ? Math.min(1, hit / FX.hitFlashBoost) : 0;
    for (let i = 0; i < rec.mats.length; i++) {
      const e = rec.mats[i];
      e.m.emissiveIntensity = e.base + boost + hit;
      if (flash > 0) e.m.emissive.copy(e.baseColor).lerp(hitFlashColor, flash);
      else e.m.emissive.copy(e.baseColor);
    }
  }

  function setGlow(rec, t) {
    if (!rec.glow) return;
    if (t <= 0) {
      rec.glow.visible = false;
      return;
    }
    rec.glow.visible = true;
    rec.glow.material.opacity = t;
    rec.glow.scale.setScalar(Math.max(rec.glowSize * t, 0.01));
  }

  // -- Firing helpers (all zero-allocation) ----------------------------------------
  function fireAimedShot(rec, player) {
    const atk = ENEMIES.fighter.attack;
    _muzzle.copy(rec.position);
    const tFlight = _muzzle.distanceTo(player.position) / atk.shotSpeed;
    _target.copy(player.position);
    if (player.velocity) _target.addScaledVector(player.velocity, tFlight); // lead the target
    _dir.copy(_target).sub(_muzzle).normalize();
    _muzzle.addScaledVector(_dir, rec.radius + atk.shotRadius); // clear own hull
    projectiles.spawnEnemyShot(_muzzle, _dir, FIGHTER_SHOT_OPTS);
  }

  function fireSpread(rec, player) {
    const atk = ENEMIES.heavy.attack;
    _muzzle.copy(rec.position);
    _dir.copy(player.position).sub(_muzzle).normalize();
    const half = atk.spreadDeg * 0.5;
    const step = atk.spreadCount > 1 ? atk.spreadDeg / (atk.spreadCount - 1) : 0;
    for (let i = 0; i < atk.spreadCount; i++) {
      _fan.copy(_dir).applyAxisAngle(UP_Y, degToRad(-half + step * i));
      _shotPos.copy(_muzzle).addScaledVector(_fan, rec.radius + atk.shotRadius);
      projectiles.spawnEnemyShot(_shotPos, _fan, HEAVY_SHOT_OPTS);
    }
  }

  function fireChargeShot(rec, player) {
    const ch = ENEMIES.heavy.charge;
    _muzzle.copy(rec.position);
    _dir.copy(player.position).sub(_muzzle).normalize(); // NO lead — strafe to dodge
    _muzzle.addScaledVector(_dir, rec.radius + ch.radius);
    projectiles.spawnEnemyShot(_muzzle, _dir, HEAVY_CHARGE_OPTS);
  }

  // -- Behaviours --------------------------------------------------------------------
  function updateDrone(rec, dt, player) {
    const spec = ENEMIES.drone;
    // Kamikaze: the weave's base point eases onto the player…
    if (player) {
      const k = 1 - Math.exp(-spec.homing.rate * dt);
      rec.baseX += (player.position.x - rec.baseX) * k;
      rec.baseY += (player.position.y - rec.baseY) * k;
    }
    // …while X sine-weaves around it (FR-4).
    rec.phase += spec.weave.frequency * TWO_PI * dt;
    rec.position.x = rec.baseX + Math.sin(rec.phase) * spec.weave.amplitude;
    rec.position.y = rec.baseY;
    rec.position.z += spec.speed * rec.speedMul * dt;
  }

  function updateStrafeCenter(rec, player, kTrack) {
    if (!player) return;
    const s = ENEMIES.fighter.strafe;
    const target = player.position.x * s.aimBias + rec.spawnX * (1 - s.aimBias);
    const limit = ENEMIES.spawn.fieldHalfWidth - s.range; // keep the sweep over the field
    const clamped = target > limit ? limit : (target < -limit ? -limit : target);
    rec.strafeCenter += (clamped - rec.strafeCenter) * kTrack;
  }

  function updateFighterAttack(rec, dt, player) {
    const atk = ENEMIES.fighter.attack;
    if (!player) return; // no target → hold fire
    if (rec.teleTime > 0) {
      // Telegraph: gun-port glow ramps up over `telegraph` seconds.
      rec.teleTime -= dt;
      const t = 1 - Math.max(rec.teleTime, 0) / atk.telegraph;
      setGlow(rec, t);
      setEmissive(rec, t);
      if (rec.teleTime <= 0) {
        rec.burstLeft = atk.burstShotsMin
          + Math.floor(burstRng.next() * (atk.burstShotsMax - atk.burstShotsMin + 1));
        rec.shotTimer = 0; // first shot leaves immediately after the warning
      }
      return;
    }
    if (rec.burstLeft > 0) {
      rec.shotTimer -= dt;
      if (rec.shotTimer <= 0) {
        fireAimedShot(rec, player);
        rec.burstLeft--;
        rec.shotTimer = atk.burstInterval;
        if (rec.burstLeft === 0) {
          rec.attackTimer = atk.interval / rec.fireMul;
          setGlow(rec, 0);
          setEmissive(rec, 0);
        }
      }
      return;
    }
    if (rec.attackTimer > 0) rec.attackTimer -= dt;
    if (rec.attackTimer <= 0) rec.teleTime = atk.telegraph;
  }

  function updateFighter(rec, dt, player) {
    const spec = ENEMIES.fighter;
    const a = spec.approach;
    const kTrack = 1 - Math.exp(-a.trackRate * dt);

    if (rec.state === 'approach') {
      rec.position.z += spec.speed * rec.speedMul * dt;
      updateStrafeCenter(rec, player, kTrack);
      rec.position.x += (rec.strafeCenter - rec.position.x) * kTrack;
      if (player) rec.position.y += (player.position.y - rec.position.y) * kTrack;
      const holdZ = WORLD.playZ - a.holdDistance;
      if (rec.position.z >= holdZ) {
        rec.position.z = holdZ;
        rec.state = 'hold';
        rec.holdTimer = 0;
        rec.attackTimer = spec.attack.interval / rec.fireMul; // first burst after a full interval on station
      }
    } else if (rec.state === 'hold') {
      rec.holdTimer += dt;
      updateStrafeCenter(rec, player, kTrack);
      rec.strafePhase += (spec.strafe.speed / spec.strafe.range) * dt; // amplitude = range
      rec.position.x = rec.strafeCenter + Math.sin(rec.strafePhase) * spec.strafe.range;
      if (player) rec.position.y += (player.position.y - rec.position.y) * kTrack;
      updateFighterAttack(rec, dt, player);
      if (rec.holdTimer >= a.holdTime) {
        // Break away — no more firing, straight downrange past the camera.
        rec.state = 'exit';
        rec.teleTime = 0;
        rec.burstLeft = 0;
        setGlow(rec, 0);
        setEmissive(rec, 0);
      }
    } else {
      rec.position.z += a.exitSpeed * rec.speedMul * dt;
    }
  }

  function updateHeavy(rec, dt, player) {
    const spec = ENEMIES.heavy;
    rec.position.z += spec.speed * rec.speedMul * dt; // relentless slow creep
    if (!player) return;

    const distSq = rec.position.distanceToSquared(player.position);

    if (rec.chargeState === 1) {
      // Charge wind-up: glow + emissive + hull swell; fires at full charge.
      rec.chargeTime -= dt;
      const t = 1 - Math.max(rec.chargeTime, 0) / spec.charge.telegraph;
      setGlow(rec, t);
      setEmissive(rec, t);
      rec.mesh.scale.setScalar(rec.baseScale * (1 + (rec.windupScale - 1) * t));
      if (rec.chargeTime <= 0) {
        fireChargeShot(rec, player);
        rec.chargeState = 0;
        rec.chargeTimer = spec.charge.interval / rec.fireMul;
        rec.mesh.scale.setScalar(rec.baseScale);
        setGlow(rec, 0);
        setEmissive(rec, 0);
      }
      return; // no spread volleys mid-windup — one threat at a time (readable)
    }

    const chRangeSq = spec.charge.range * spec.charge.range;
    if (rec.chargeTimer > 0) rec.chargeTimer -= dt;
    else if (distSq < chRangeSq) {
      rec.chargeState = 1;
      rec.chargeTime = spec.charge.telegraph;
      // FR-4: the wind-up is glow + RISING tone — observers (audio's
      // chargeTelegraph SFX) key off this event. Pure notification: no RNG,
      // no gameplay state, so determinism/drop sequences are untouched.
      gameBus.emit('enemyChargeTelegraph', {
        type: 'heavy',
        x: rec.position.x,
        y: rec.position.y,
        z: rec.position.z,
      });
      return;
    }

    const atk = spec.attack;
    const atkRangeSq = atk.range * atk.range;
    if (rec.spreadTimer > 0) rec.spreadTimer -= dt;
    else if (distSq < atkRangeSq) {
      fireSpread(rec, player);
      rec.spreadTimer = atk.interval / rec.fireMul;
    }
  }

  function updateAsteroid(rec, dt) {
    rec.position.addScaledVector(rec.vel, dt);
    rec.mesh.rotation.x += rec.spinX * dt;
    rec.mesh.rotation.y += rec.spinY * dt;
    rec.mesh.rotation.z += rec.spinZ * dt;
  }

  const UPDATERS = { drone: updateDrone, fighter: updateFighter, heavy: updateHeavy, asteroid: updateAsteroid };

  // -- Per-type spawn initialisation -------------------------------------------------
  function initType(rec, opts) {
    const scale = opts.scale !== undefined ? opts.scale : 1;
    switch (rec.type) {
      case 'drone': {
        rec.mesh.rotation.set(0, Math.PI, 0); // model -Z → world +Z (face the player)
        rec.baseX = rec.position.x;
        rec.baseY = rec.position.y;
        rec.phase = spawnRng.next() * TWO_PI;
        break;
      }
      case 'fighter': {
        rec.mesh.rotation.set(0, Math.PI, 0);
        rec.state = 'approach';
        rec.spawnX = rec.position.x;
        rec.strafeCenter = rec.position.x;
        rec.strafePhase = spawnRng.next() * TWO_PI;
        rec.holdTimer = 0;
        rec.teleTime = 0;
        rec.burstLeft = 0;
        rec.shotTimer = 0;
        break;
      }
      case 'heavy': {
        rec.mesh.rotation.set(0, Math.PI, 0);
        rec.spreadTimer = ENEMIES.heavy.attack.interval / rec.fireMul;
        rec.chargeTimer = ENEMIES.heavy.charge.interval / rec.fireMul;
        rec.chargeState = 0;
        rec.chargeTime = 0;
        break;
      }
      case 'asteroid': {
        const spec = ENEMIES.asteroid;
        const variant = scale !== 1 ? scale : spawnRng.pick(spec.scaleVariants);
        rec.baseScale = variant;
        rec.mesh.scale.setScalar(variant);
        rec.mesh.rotation.set(spawnRng.next() * TWO_PI, spawnRng.next() * TWO_PI, spawnRng.next() * TWO_PI);
        rec.radius = spec.collisionRadiusBase * variant;
        rec.vel.set(
          spawnRng.range(-spec.lateralDrift, spec.lateralDrift),
          spawnRng.range(-spec.lateralDrift, spec.lateralDrift),
          spawnRng.range(spec.speedMin, spec.speedMax) * rec.speedMul,
        );
        const spin = () => degToRad(spawnRng.range(spec.spinMinDeg, spec.spinMaxDeg));
        rec.spinX = spawnRng.range(-1, 1) * spin();
        rec.spinY = spawnRng.range(-1, 1) * spin();
        rec.spinZ = spawnRng.range(-1, 1) * spin();
        break;
      }
    }
  }

  // -- Public API ---------------------------------------------------------------------
  function spawn(type, opts = EMPTY_SPAWN_OPTS) {
    const pool = pools[type];
    if (!pool) return null;
    const spec = ENEMIES[type];
    const rec = acquire(pool);

    rec.id = ++idCounter;
    rec.speedMul = opts.speedMul !== undefined ? opts.speedMul : 1;
    rec.fireMul = opts.fireMul !== undefined ? opts.fireMul : 1;
    rec.hp = spec.hp * (opts.hpMul !== undefined ? opts.hpMul : 1);
    rec.score = spec.score;
    rec.contactDamage = spec.contactDamage;
    rec.age = 0;
    rec.radius = MODELS[type].collisionRadius;
    rec.baseScale = 1;
    rec.mesh.rotation.set(0, 0, 0);
    rec.mesh.scale.setScalar(1);
    rec.position.set(
      opts.x !== undefined ? opts.x : 0,
      opts.y !== undefined ? opts.y : 0,
      opts.z !== undefined ? opts.z : WORLD.spawnZ,
    );

    initType(rec, opts);
    return rec;
  }

  function findById(id) {
    for (let p = 0; p < poolList.length; p++) {
      const records = poolList[p].records;
      for (let i = 0; i < records.length; i++) {
        if (records[i].active && records[i].id === id) return records[i];
      }
    }
    return null;
  }

  function kill(target, cause) {
    const rec = typeof target === 'number' ? findById(target) : target;
    if (!rec || !rec.active) return false;
    // Emit before release so handlers can read rec.position synchronously.
    emitter.emit('killed', rec.type, cause, rec);
    release(rec);
    return true;
  }

  function flash(target) {
    const rec = typeof target === 'number' ? findById(target) : target;
    if (!rec || !rec.active) return;
    rec.hitFlash = FX.hitFlashTime;
  }

  function update(dt, player) {
    const exitZ = WORLD.exitZ;
    const xLimit = ENEMIES.spawn.fieldHalfWidth + ENEMIES.spawn.exitMargin;
    const yLimit = ENEMIES.spawn.spawnYHalf + ENEMIES.spawn.exitMargin;

    for (let p = 0; p < poolList.length; p++) {
      const records = poolList[p].records;
      for (let i = 0; i < records.length; i++) {
        const rec = records[i];
        if (!rec.active) continue;

        UPDATERS[rec.type](rec, dt, player);
        if (!rec.active) continue; // behaviour may have been replaced mid-frame
        if (rec.hitFlash > 0) {
          rec.hitFlash = Math.max(0, rec.hitFlash - dt);
          setEmissive(rec, rec.emissiveT);
        }

        // Exits: downrange past the camera, or (asteroids) lateral drift-out.
        // Contact with the player is checked by src/combat.js (T2.6) after
        // this update — with swept spheres, so fast passes can't tunnel.
        if (rec.position.z > exitZ
          || (rec.type === 'asteroid'
            && (rec.position.x < -xLimit || rec.position.x > xLimit
              || rec.position.y < -yLimit || rec.position.y > yLimit))) {
          kill(rec, 'exit');
        }
      }
    }
  }

  function clear() {
    for (let p = 0; p < poolList.length; p++) {
      const records = poolList[p].records;
      for (let i = 0; i < records.length; i++) {
        if (records[i].active) release(records[i]);
      }
    }
  }

  function activeCount() {
    let n = 0;
    for (let p = 0; p < poolList.length; p++) {
      const records = poolList[p].records;
      for (let i = 0; i < records.length; i++) {
        if (records[i].active) n++;
      }
    }
    return n;
  }

  function forEach(cb) {
    for (let p = 0; p < poolList.length; p++) {
      const records = poolList[p].records;
      for (let i = 0; i < records.length; i++) {
        const rec = records[i];
        if (rec.active) cb(rec);
      }
    }
  }

  const byType = {};
  for (const type of Object.keys(pools)) byType[type] = pools[type].records;

  return {
    byType,
    spawn,
    update,
    kill,
    flash,
    clear,
    reset: clear, // alias — matches player/projectiles restart API (NF-5)
    activeCount,
    forEach,
    on: emitter.on,
    off: emitter.off,
  };
}
