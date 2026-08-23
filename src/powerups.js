// ============================================================================
// POWERUPS — drop orbs, timed weapons, shield, repair, nova (Phase 3, FR-6)
// ----------------------------------------------------------------------------
// Owns every power-up behaviour:
//
//   T3.1 orbs       — pooled glowing orbs spawned from gameBus 'drop' events
//                     (combat.js rolls chance/type on every kill). Slow +Z
//                     drift, magnet acceleration inside DROPS.magnetRadius,
//                     pickup on contact, despawn after DROPS.lifetime.
//   T3.2 timed      — Triple/Rapid/Laser call projectiles.setPlayerWeaponMode()
//                     (which auto-reverts). THIS module keeps the AUTHORITATIVE
//                     remaining-time list (HUD reads it) and reverts explicitly
//                     on expiry so the two timers can never disagree.
//                     Stacking: same type → refresh to full duration; different
//                     timed type → replace ('powerupExpired' reason 'replaced').
//   T3.3 shield     — charges absorb hits: combat.damagePlayer consults the
//                     absorb provider installed here (a hit decrements a charge
//                     instead of hull; i-frames still apply; combo NOT reset —
//                     the hit never reached the hull). Translucent bubble on
//                     the ship root, flashes on absorb, pops at 0 charges.
//   T3.4 repair     — +POWERUPS.repair.hull clamped at PLAYER.hullMax.
//   T3.5 nova       — screen-clearing shockwave: kills ALL active enemies via
//                     the normal kill path (score/combo/drops flow through
//                     combat), destroys every enemy shot, expanding sphere+ring
   //                     visual, HUD flash, and a `novaFired` event that the
   //                     shared T4.1 screen-shake system turns into camera shake.
//
// Collect feedback (T3.5): color flash + floating HUD label + expanding burst
// sprite. Particle burst + audio are Phase 4 (T4.2/T4.4).
//
// ZERO ALLOCATION in update: orb/timed/HUD state lives on pooled records or in
// prebuilt objects; scratch math uses module-level vectors.
//
// API:
//   createPowerups({ scene, player, projectiles, enemies, combat, hud }) → sys
//   sys.update(dt, player|null) — orbs + timers + visuals; player null (death
//                                  beat) → drift only, no magnet/pickup
//   sys.reset()                 — clear orbs + timers + shield + nova visual,
//                                  revert weapon mode, clear HUD (NF-5)
//   sys.spawn(type, pos)        — debug/test entry: spawn an orb at pos
//                                  ({x,y,z}); the harness uses this
//   sys.traceState()            — { shield, timed, orbs } for the harness trace
//
// gameBus events emitted (see docs/TESTING.md):
//   'powerupPicked'  {type}
//   'powerupExpired' {type, reason}   reason: 'expired' | 'replaced'
//   'shieldHit'      {remaining}      (emitted by combat.js via the provider)
//   'shieldBroken'   {}
//   'repaired'       {before, after}
//   'novaFired'      {kills}
// ============================================================================

import * as THREE from 'three';
import { TUNING } from './tuning.js';
import { gameBus } from './events.js';
import { weaponRng } from './rng.js';

const { DROPS, POWERUPS, WEAPONS, FX } = TUNING;

const DROP_TYPES = Object.keys(DROPS.weights);

// --- Display labels (HUD float text + indicator rows) --------------------------
const LABELS = {
  triple: 'TRIPLE', rapid: 'RAPID', laser: 'LASER',
  shield: 'SHIELD', repair: 'REPAIR', nova: 'NOVA',
};

// --- Scratch (hot-path reuse; never allocate in update) -------------------------
const _v = new THREE.Vector3();
const _killScratch = []; // nova kill collection (preallocated, length reset per use)

// --- Shared textures / geometries (init-time only) -------------------------------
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

// Distinct core silhouette per type (FR-6 "distinct color and icon") — cheap
// polyhedra, shared geometry, HDR additive materials.
const CORE_GEOS = {
  triple: new THREE.OctahedronGeometry(DROPS.coreSize),
  rapid: new THREE.BoxGeometry(DROPS.coreSize * 1.5, DROPS.coreSize * 1.5, DROPS.coreSize * 1.5),
  laser: new THREE.TetrahedronGeometry(DROPS.coreSize * 1.25),
  shield: new THREE.IcosahedronGeometry(DROPS.coreSize),
  repair: new THREE.DodecahedronGeometry(DROPS.coreSize),
  nova: new THREE.OctahedronGeometry(DROPS.coreSize * 1.2),
};

// HDR colors precomputed per type (spawn = a .copy(), no per-spawn math).
const CORE_COLORS = {};
const GLOW_COLORS = {};
const CSS_COLORS = {};
for (let i = 0; i < DROP_TYPES.length; i++) {
  const t = DROP_TYPES[i];
  CORE_COLORS[t] = new THREE.Color(DROPS.colors[t]).multiplyScalar(DROPS.coreIntensity);
  GLOW_COLORS[t] = new THREE.Color(DROPS.colors[t]).multiplyScalar(DROPS.glowIntensity);
  CSS_COLORS[t] = '#' + new THREE.Color(DROPS.colors[t]).getHexString();
}

// ============================================================================
// createPowerups({ scene, camera, player, projectiles, enemies, combat, hud })
// ============================================================================
export function createPowerups({ scene, camera, player, projectiles, enemies, combat, hud }) {
  const SH = POWERUPS.shield;
  const NV = POWERUPS.nova;

  // -- Orb pool (T3.1) -----------------------------------------------------------
  // Root group position = physics position; visual bob/spin live on children so
  // the physics point stays clean. Per-instance materials (color set at spawn).
  const orbGroup = new THREE.Group();
  orbGroup.name = 'pool:powerup-orbs';
  scene.add(orbGroup);

  const orbs = new Array(DROPS.pool);
  const orbFree = [];
  let orbCursor = 0;
  for (let i = 0; i < DROPS.pool; i++) {
    const root = new THREE.Group();
    const vis = new THREE.Group(); // bob applied here
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xffffff, blending: THREE.AdditiveBlending, transparent: true,
      depthWrite: false, fog: false,
    });
    const glowMat = new THREE.SpriteMaterial({
      map: glowTexture, color: 0xffffff, blending: THREE.AdditiveBlending,
      depthWrite: false, fog: false,
    });
    const core = new THREE.Mesh(CORE_GEOS.triple, coreMat);
    const glow = new THREE.Sprite(glowMat);
    glow.scale.setScalar(DROPS.glowSize);
    vis.add(core, glow);
    root.add(vis);
    root.visible = false;
    orbGroup.add(root);

    orbs[i] = {
      idx: i,
      active: false,
      type: 'triple',
      mesh: root,
      vis,
      core,
      glow,
      coreMat,
      glowMat,
      position: root.position, // alias — physics position
      vx: 0, vy: 0, vz: 0,
      age: 0,
      bobPhase: 0,
      spin: 1,
    };
    orbFree.push(i);
  }

  function acquireOrb() {
    const rec = orbFree.length > 0
      ? orbs[orbFree.pop()]
      : orbs[orbCursor++ % orbs.length]; // steal oldest-ish — spawn never fails
    rec.active = true;
    rec.mesh.visible = true;
    return rec;
  }

  function releaseOrb(rec) {
    if (!rec.active) return;
    rec.active = false;
    rec.mesh.visible = false;
    orbFree.push(rec.idx);
  }

  // -- Collect burst pool (T3.5) — expanding glow sprite at the pickup point -----
  const bursts = [];
  for (let i = 0; i < 4; i++) {
    const mat = new THREE.SpriteMaterial({
      map: glowTexture, color: 0xffffff, blending: THREE.AdditiveBlending,
      depthWrite: false, fog: false,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.visible = false;
    scene.add(sprite);
    bursts.push({ active: false, sprite, mat, life: 0 });
  }

  function spawnBurst(pos, type) {
    for (let i = 0; i < bursts.length; i++) {
      if (bursts[i].active) continue;
      const b = bursts[i];
      b.active = true;
      b.life = DROPS.burst.life;
      b.sprite.visible = true;
      b.sprite.position.copy(pos);
      b.mat.color.copy(GLOW_COLORS[type]);
      b.mat.opacity = 1;
      b.sprite.scale.setScalar(DROPS.radius * 2);
      return;
    }
  }

  // -- Shield bubble (T3.3) — one mesh parented to the player root ---------------
  // (root only translates; the banked MODEL is a child, so the bubble stays upright)
  const shieldMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(SH.color).multiplyScalar(SH.intensity),
    blending: THREE.AdditiveBlending, transparent: true, opacity: SH.baseOpacity,
    depthWrite: false, fog: false,
  });
  const bubble = new THREE.Mesh(
    new THREE.SphereGeometry(SH.radius, SH.wireSegments, SH.wireSegments * 0.66 | 0),
    shieldMat,
  );
  bubble.visible = false;
  player.root.add(bubble);

  let shieldCharges = 0;
  let shieldFlash = 0;   // absorb flash timer
  let shieldBreak = 0;   // break anim timer (bubble already logically gone)
  let shieldPulse = 0;   // idle breathing phase

  // -- Nova visual (T3.5) — one reusable expanding ring ---------------------------
  // The camera sits inside any expanding shell, so a sphere washes the whole
  // frame. A flat ring in the player plane reads as a clean shockwave: bright
  // while it sweeps the screen, gone once it passes the camera frustum.
  const novaGroup = new THREE.Group();
  novaGroup.name = 'fx:nova';
  novaGroup.visible = false;
  scene.add(novaGroup);
  const novaRingMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(NV.color).multiplyScalar(NV.intensity),
    blending: THREE.AdditiveBlending, transparent: true,
    depthWrite: false, fog: false,
  });
  const novaRing = new THREE.Mesh(new THREE.RingGeometry(1 - NV.ringWidth, 1, 48), novaRingMat);
  novaGroup.add(novaRing);
  let novaT = 0;

  // -- Timed power-up state (T3.2) — authoritative list ---------------------------
  // Weapon modes are mutually exclusive in the pipeline, so a single slot is
  // the whole truth; hudList is the prebuilt HUD feed (no per-frame allocation).
  let timed = null;
  const hudList = [];
  const hudTimed = { type: 'triple', remaining: 0, duration: 1 };

  // ==============================================================================
  // Effects (T3.2–T3.5)
  // ==============================================================================
  function applyPickup(type, pos) {
    gameBus.emit('powerupPicked', { type });

    if (type === 'triple' || type === 'rapid' || type === 'laser') {
      if (timed && timed.type !== type) {
        gameBus.emit('powerupExpired', { type: timed.type, reason: 'replaced' });
      }
      const duration = WEAPONS[type].duration;
      projectiles.setPlayerWeaponMode(type, duration);
      if (!timed) timed = { type, remaining: 0, duration };
      timed.type = type;
      timed.remaining = duration;
      timed.duration = duration;
    } else if (type === 'shield') {
      // FR-6 "shield hits stack" — capped at maxCharges; a pickup is a full refresh.
      shieldCharges = Math.min(SH.maxCharges, shieldCharges + SH.charges);
      bubble.visible = true;
      shieldBreak = 0;
    } else if (type === 'repair') {
      const before = player.hull;
      player.hull = Math.min(player.hullMax, before + POWERUPS.repair.hull);
      gameBus.emit('repaired', { before, after: player.hull });
    } else if (type === 'nova') {
      fireNova();
    }

    // Collect feedback (T3.5): burst + HUD flash + floating label.
    spawnBurst(pos, type);
    hud.flash(CSS_COLORS[type], POWERUPS.collectFlash.opacity, POWERUPS.collectFlash.life);
    hud.floatLabel(LABELS[type], CSS_COLORS[type]);
  }

  // Nova (T3.5): kill EVERYTHING active through the normal kill path — combat's
  // 'killed' subscription scores it, steps the combo and rolls drops for free.
  // Enemy shots are destroyed without damaging the player.
  function fireNova() {
    _killScratch.length = 0;
    enemies.forEach((rec) => { _killScratch.push(rec); });
    const kills = _killScratch.length;
    for (let i = 0; i < kills; i++) enemies.kill(_killScratch[i], 'nova');

    const shots = projectiles.enemyShots;
    for (let i = 0; i < shots.length; i++) {
      if (shots[i].active) projectiles.killEnemyShot(shots[i]);
    }

    // Visual: expanding sphere + ring from the player, HUD flash, big shake.
    novaGroup.position.copy(player.position);
    novaT = NV.life;
    novaGroup.visible = true;
    hud.flash('#ffffff', NV.flashOpacity, FX.nova.flashLife);

    gameBus.emit('novaFired', { kills });
  }

  // -- Shield absorption provider (combat.damagePlayer calls this BEFORE hull) ----
  combat.setShieldAbsorb(() => {
    if (shieldCharges <= 0) return -1;
    shieldCharges--;
    return shieldCharges; // combat emits 'shieldHit' {remaining} with this
  });

  // Absorb feedback: flash the bubble; at 0 charges pop it.
  gameBus.on('shieldHit', ({ remaining }) => {
    shieldFlash = SH.hitFlashTime;
    if (remaining <= 0 && shieldBreak <= 0) {
      shieldBreak = SH.breakTime;
      gameBus.emit('shieldBroken', {});
    }
  });

  // -- Drop spawn trigger (T3.1): combat rolls → gameBus 'drop' → orb -------------
  gameBus.on('drop', ({ type, x, y, z }) => {
    _v.set(x, y, z);
    spawnOrb(type, _v);
  });

  function spawnOrb(type, pos) {
    if (!CORE_GEOS[type]) return null; // unknown type — never crash on bad debug input
    const rec = acquireOrb();
    rec.type = type;
    rec.position.copy(pos);
    rec.vx = 0;
    rec.vy = 0;
    rec.vz = DROPS.driftSpeed;
    rec.age = 0;
    rec.bobPhase = weaponRng.next() * Math.PI * 2; // cosmetic stream — never shifts gameplay RNG
    rec.spin = (weaponRng.next() > 0.5 ? 1 : -1) * DROPS.spinSpeed;
    rec.core.geometry = CORE_GEOS[type];
    rec.coreMat.color.copy(CORE_COLORS[type]);
    rec.glowMat.color.copy(GLOW_COLORS[type]);
    rec.glowMat.opacity = 1;
    rec.coreMat.opacity = 1;
    return rec;
  }

  // ==============================================================================
  // Update
  // ==============================================================================
  function update(dt, livePlayer) {
    const magnetizable = livePlayer && livePlayer.alive !== false;
    const px = magnetizable ? livePlayer.position.x : 0;
    const py = magnetizable ? livePlayer.position.y : 0;
    const pz = magnetizable ? livePlayer.position.z : 0;
    const magnetR2 = DROPS.magnetRadius * DROPS.magnetRadius;
    const collectR2 = DROPS.collectRadius * DROPS.collectRadius;

    // -- Orbs: drift → magnet → pickup → despawn --------------------------------
    for (let i = 0; i < orbs.length; i++) {
      const o = orbs[i];
      if (!o.active) continue;
      o.age += dt;
      if (o.age >= DROPS.lifetime) {
        releaseOrb(o);
        continue;
      }

      let dx = 0, dy = 0, dz = 0, d2 = Infinity;
      if (magnetizable) {
        dx = px - o.position.x;
        dy = py - o.position.y;
        dz = pz - o.position.z;
        d2 = dx * dx + dy * dy + dz * dz;
      }

      if (magnetizable && d2 < magnetR2) {
        // Magnetize: accelerate toward the player, damped so the orb homes at a
        // readable terminal speed instead of orbiting.
        const inv = 1 / Math.sqrt(d2);
        o.vx += dx * inv * DROPS.magnetAccel * dt;
        o.vy += dy * inv * DROPS.magnetAccel * dt;
        o.vz += dz * inv * DROPS.magnetAccel * dt;
        const damp = Math.exp(-DROPS.magnetDamp * dt);
        o.vx *= damp;
        o.vy *= damp;
        o.vz *= damp;
      } else {
        // Slow drift toward +Z (approximates the killer's momentum, see tuning).
        const k = 1 - Math.exp(-DROPS.driftRate * dt);
        o.vx *= 1 - k;
        o.vy *= 1 - k;
        o.vz += (DROPS.driftSpeed - o.vz) * k;
      }

      o.position.x += o.vx * dt;
      o.position.y += o.vy * dt;
      o.position.z += o.vz * dt;

      if (magnetizable && d2 <= collectR2) {
        // Release BEFORE applying: a nova pickup can synchronously kill enemies
        // → roll drops → spawn orbs; the freed record is then legitimately
        // acquired from the free list instead of being stolen mid-pickup.
        const type = o.type;
        _v.copy(o.position);
        releaseOrb(o);
        applyPickup(type, _v);
        continue;
      }

      // Visuals: bob + spin + end-of-life fade (cosmetic timers only).
      // bob.speed is rad/s (≈ one cycle / 2.6 s — gentle).
      o.vis.position.y = Math.sin(o.age * DROPS.bob.speed + o.bobPhase) * DROPS.bob.amplitude;
      o.core.rotation.x += o.spin * dt;
      o.core.rotation.y += o.spin * 0.7 * dt;
      const fade = Math.min(1, (DROPS.lifetime - o.age) / DROPS.fadeTime);
      o.glowMat.opacity = fade;
      o.coreMat.opacity = fade;
    }

    // -- Timed power-ups: authoritative countdown + revert on expiry -------------
    if (timed) {
      timed.remaining -= dt;
      if (timed.remaining <= 0) {
        gameBus.emit('powerupExpired', { type: timed.type, reason: 'expired' });
        if (projectiles.getPlayerWeaponMode() === timed.type) {
          projectiles.setPlayerWeaponMode('default', 0);
        }
        timed = null;
      }
    }

    // -- Shield bubble anim ------------------------------------------------------
    shieldPulse += dt * SH.pulseSpeed;
    if (shieldFlash > 0) shieldFlash -= dt;
    if (shieldBreak > 0) {
      shieldBreak -= dt;
      // Break pop: expand past the ship and fade out.
      const t = 1 - Math.max(shieldBreak, 0) / SH.breakTime;
      bubble.scale.setScalar(1 + (SH.breakScale - 1) * t);
      shieldMat.opacity = SH.baseOpacity * (1 - t);
      if (shieldBreak <= 0) bubble.visible = false;
    } else if (shieldCharges > 0) {
      bubble.visible = true;
      const flash = shieldFlash > 0 ? shieldFlash / SH.hitFlashTime : 0;
      const pulse = (Math.sin(shieldPulse) * 0.5 + 0.5) * SH.pulseAmount;
      const target = 1 + (SH.hitScale - 1) * flash;
      bubble.scale.setScalar(bubble.scale.x + (target - bubble.scale.x) * (1 - Math.exp(-SH.scaleRate * dt)));
      shieldMat.opacity = SH.baseOpacity + pulse + (SH.hitOpacity - SH.baseOpacity) * flash;
    } else {
      bubble.visible = false;
    }

    // -- Nova visual -------------------------------------------------------------
    if (novaT > 0) {
      novaT -= dt;
      const t = 1 - Math.max(novaT, 0) / NV.life;          // 0 → 1
      const ease = 1 - (1 - t) * (1 - t);                   // easeOutQuad
      const radius = NV.startRadius + (NV.endRadius - NV.startRadius) * ease;
      novaRing.scale.setScalar(radius * (0.55 + 0.45 * ease));
      novaRingMat.opacity = NV.baseOpacity * (1 - t);
      if (novaT <= 0) novaGroup.visible = false;
    }

    // -- Collect bursts ----------------------------------------------------------
    for (let i = 0; i < bursts.length; i++) {
      const b = bursts[i];
      if (!b.active) continue;
      b.life -= dt;
      if (b.life <= 0) {
        b.active = false;
        b.sprite.visible = false;
        continue;
      }
      const t = 1 - b.life / DROPS.burst.life;
      b.mat.opacity = 1 - t;
      b.sprite.scale.setScalar(DROPS.radius * 2 + (DROPS.burst.scale - DROPS.radius * 2) * t);
    }

    // -- HUD feed (cached writes inside the HUD; zero alloc here) ----------------
    hudList.length = 0;
    if (timed) {
      hudTimed.type = timed.type;
      hudTimed.remaining = Math.max(timed.remaining, 0);
      hudTimed.duration = timed.duration;
      hudList.push(hudTimed);
    }
    hud.setPowerups(hudList);
    hud.setShield(shieldCharges);
  }

  // ==============================================================================
  // Reset (NF-5) — orbs, timers, shield, nova, shake, HUD
  // ==============================================================================
  function reset() {
    for (let i = 0; i < orbs.length; i++) releaseOrb(orbs[i]);
    for (let i = 0; i < bursts.length; i++) {
      bursts[i].active = false;
      bursts[i].sprite.visible = false;
    }
    if (timed) timed = null;
    shieldCharges = 0;
    shieldFlash = 0;
    shieldBreak = 0;
    bubble.visible = false;
    bubble.scale.setScalar(1);
    novaT = 0;
    novaGroup.visible = false;
    projectiles.setPlayerWeaponMode('default', 0);
    hudList.length = 0;
    hud.setPowerups(hudList); // empty
    hud.setShield(0);
  }

  // -- Harness trace (docs/TESTING.md): shield charges, timed remaining, orbs ----
  function traceState() {
    const r = (v) => Math.round(v * 100) / 100;
    const out = {
      shield: shieldCharges,
      timed: timed ? [{ type: timed.type, remaining: r(timed.remaining) }] : [],
      orbs: [],
    };
    for (let i = 0; i < orbs.length; i++) {
      const o = orbs[i];
      if (!o.active) continue;
      out.orbs.push({ type: o.type, x: r(o.position.x), y: r(o.position.y), z: r(o.position.z) });
    }
    return out;
  }

  return {
    update,
    reset,
    spawn: spawnOrb,
    traceState,

    // Debug/test surface
    get shieldCharges() { return shieldCharges; },
    get activeTimed() { return timed ? { type: timed.type, remaining: timed.remaining } : null; },
    activeOrbCount() {
      let n = 0;
      for (let i = 0; i < orbs.length; i++) if (orbs[i].active) n++;
      return n;
    },
  };
}
