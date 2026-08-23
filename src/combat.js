// ============================================================================
// COMBAT — collisions, damage, score, combo, drops (T2.6, FR-7/FR-8)
// ----------------------------------------------------------------------------
// Owns every damage interaction in the game:
//   player shot ↔ enemy     damage → enemies.kill(rec, 'shot') at hp ≤ 0
//   enemy shot ↔ player     damage → player.hull, i-frames, combo reset
//   player ↔ enemy body     ships die on contact (kamikaze), player takes
//                           contactDamage; asteroids take ramDamage per hit
//                           and survive at hp > 0
//   player death            hull ≤ 0 → alive=false, 'playerDeath' event +
//                           onPlayerDeath() hook (T2.7 listens, Phase 4 adds FX)
//
// TUNNELING: every test is an EXACT swept sphere-sphere test over the frame.
// Both bodies move linearly during a frame, so the relative path is a segment;
// the minimum distance between the two spheres is the distance from the origin
// to that segment. With the fastest bolt (150 m/s) vs the smallest drone the
// per-frame travel (~2.5 m at 60 fps) exceeds the radius sum (~1.2 m) — static
// tests would tunnel; the swept test cannot miss. Positions at the START of
// the frame are snapshotted by beginFrame() (enemies move without a stored
// velocity); projectile previous positions derive from velocity (pos - vel·dt).
//
// ZERO ALLOCATION in the update path: all math is scalar, scratch state lives
// on the pooled records (__px/__py/__pz/__snapFrame) or in closure locals.
//
// API:
//   createCombat({ player, projectiles, enemies }) → combat
//   combat.beginFrame()   — call FIRST in the playing update, before the
//                           player/projectile/enemy systems move anything
//   combat.update(dt)     — call after the systems moved (same dt!)
//   combat.reset()        — score/combo/kills/i-frames back to zero (NF-5)
//   combat.damagePlayer(amount, cause) → boolean (false when rejected by
//                           i-frames/death) — also the debug damage entry.
//                           With a shield active (T3.3) hits are absorbed by
//                           charges instead of hull; still returns true.
//   combat.setShieldAbsorb(fn) — powerups.js installs the charge provider
//   combat.on / combat.off — events: 'kill' (type, awarded, rec),
//                           'drop' (type, position), 'playerHit' (amount, hull),
//                           'playerDeath' ()
//   combat.onDrop          — settable hook (type, position); unused since T3.1
//                           (powerups.js spawns orbs from the gameBus 'drop'
//                           event) — kept for API compatibility.
//   combat.onPlayerDeath  — settable hook (); default no-op.
//   combat.debugKillAll(cause='shot') — tester/smoke-test helper
//
// Scoring (FR-7): score += rec.score × comboMultiplier. Combo ×1–×8 per
// TUNING.COMBO: +1 step per killsPerStep kills, decays one step per
// decayInterval after decayAfter idle seconds, resets to ×1 when the player
// takes damage (resetOnPlayerHit). The kill that completes a step scores at
// the NEW multiplier — reaching ×2 pays immediately.
//
// Drops (FR-6 placeholder): every non-exit kill rolls DROPS.chance; a hit
// picks a weighted type from DROPS.weights and calls onDrop(type, position)
// with a private copy of the position. Orbs/FX land in Phase 3 (T3.1).
// ============================================================================

import * as THREE from 'three';
import { TUNING } from './tuning.js';
import { createEmitter, gameBus } from './events.js';
import { dropRng } from './rng.js';

const { COMBO, DROPS, PLAYER, ENEMIES } = TUNING;

// ============================================================================
// Exact swept sphere-sphere test (zero allocation — scalars in, boolean out).
// Sphere A travels a0→a1, sphere B travels b0→b1 during the frame (linear).
// Relative path r(t) = (a0-b0) + t·((a1-a0)-(b1-b0)), t ∈ [0,1]; the spheres
// intersect during the frame iff min|r(t)| ≤ rs, i.e. iff the origin lies
// within rs of the segment [r0, r0+rd].
// ============================================================================
function sweptHit(a0x, a0y, a0z, a1x, a1y, a1z, b0x, b0y, b0z, b1x, b1y, b1z, rs) {
  const r0x = a0x - b0x;
  const r0y = a0y - b0y;
  const r0z = a0z - b0z;
  const rdx = (a1x - a0x) - (b1x - b0x);
  const rdy = (a1y - a0y) - (b1y - b0y);
  const rdz = (a1z - a0z) - (b1z - b0z);
  const rd2 = rdx * rdx + rdy * rdy + rdz * rdz;
  let t = 0;
  if (rd2 > 1e-10) {
    t = -(r0x * rdx + r0y * rdy + r0z * rdz) / rd2;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }
  const cx = r0x + rdx * t;
  const cy = r0y + rdy * t;
  const cz = r0z + rdz * t;
  const d2 = cx * cx + cy * cy + cz * cz;
  return d2 <= rs * rs;
}

// ============================================================================
// createCombat({ player, projectiles, enemies }) → combat system
// ============================================================================
export function createCombat({ player, projectiles, enemies }) {
  const emitter = createEmitter();

  const ENEMY_TYPES = Object.keys(enemies.byType);

  // -- Score / combo / kill bookkeeping --------------------------------------
  let score = 0;
  let killsTotal = 0;
  const kills = {};
  for (let i = 0; i < ENEMY_TYPES.length; i++) kills[ENEMY_TYPES[i]] = 0;

  const combo = { multiplier: 1, stepKills: 0, sinceKill: 0, decayTimer: 0 };
  let invulnTime = 0; // remaining i-frame seconds (PLAYER.hitInvulnTime per hit)

  // -- Drop table (static → precomputed once) ---------------------------------
  const dropEntries = Object.keys(DROPS.weights).map((type) => ({ type, w: DROPS.weights[type] }));
  const dropTotalW = dropEntries.reduce((s, e) => s + e.w, 0);
  function pickDropType() {
    let r = dropRng.next() * dropTotalW;
    for (let i = 0; i < dropEntries.length; i++) {
      r -= dropEntries[i].w;
      if (r <= 0) return dropEntries[i].type;
    }
    return dropEntries[dropEntries.length - 1].type;
  }

  // -- Frame snapshot (swept tests need "position at frame start") ------------
  let frameId = 0;
  const playerPrev = { x: 0, y: 0, z: 0, frame: -1 };

  function beginFrame() {
    frameId++;
    playerPrev.x = player.position.x;
    playerPrev.y = player.position.y;
    playerPrev.z = player.position.z;
    playerPrev.frame = frameId;
    for (let t = 0; t < ENEMY_TYPES.length; t++) {
      const list = enemies.byType[ENEMY_TYPES[t]];
      for (let i = 0; i < list.length; i++) {
        const rec = list[i];
        if (!rec.active) continue;
        rec.__px = rec.position.x;
        rec.__py = rec.position.y;
        rec.__pz = rec.position.z;
        rec.__snapFrame = frameId;
      }
    }
  }

  // Previous position of an enemy this frame — records spawned after
  // beginFrame (no stamp) use their current position (no sweep; spawns happen
  // at WORLD.spawnZ, far outside any collision).
  function enemyPrevX(rec) { return rec.__snapFrame === frameId ? rec.__px : rec.position.x; }
  function enemyPrevY(rec) { return rec.__snapFrame === frameId ? rec.__py : rec.position.y; }
  function enemyPrevZ(rec) { return rec.__snapFrame === frameId ? rec.__pz : rec.position.z; }

  // -- Score / combo / drops on every enemy death ------------------------------
  // enemies.kill() emits 'killed' (type, cause, rec) BEFORE releasing, whoever
  // calls it — combat subscribes once, so future killers (nova, Phase 3) score
  // for free. Natural exits are not kills.
  enemies.on('killed', (type, cause, rec) => {
    if (cause === 'exit') return;
    registerKill(type, rec);
  });

  function resetCombo() {
    combo.multiplier = 1;
    combo.stepKills = 0;
    combo.sinceKill = 0;
    combo.decayTimer = 0;
  }

  function registerKill(type, rec) {
    kills[type] = (kills[type] || 0) + 1;
    killsTotal++;

    // Combo step first — the kill completing a step scores at the new ×.
    const comboFrom = combo.multiplier;
    combo.stepKills++;
    if (combo.multiplier >= COMBO.max) {
      combo.stepKills = 0; // capped — don't accumulate toward nothing
    } else if (combo.stepKills >= COMBO.killsPerStep) {
      combo.multiplier++;
      combo.stepKills = 0;
    }
    combo.sinceKill = 0;
    combo.decayTimer = 0;

    const awarded = rec.score * combo.multiplier;
    score += awarded;

    rollDrop(rec);
    emitter.emit('kill', type, awarded, rec);
    gameBus.emit('enemyKilled', {
      type,
      score: awarded,
      combo: combo.multiplier,
      x: rec.position.x,
      y: rec.position.y,
      z: rec.position.z,
    });
    if (combo.multiplier !== comboFrom) {
      gameBus.emit('comboStep', { from: comboFrom, to: combo.multiplier, reason: 'kill' });
    }
  }

  function rollDrop(rec) {
    if (dropRng.next() >= DROPS.chance) return;
    const type = pickDropType();
    // Private copy — rec.position is a pooled mesh position that will be
    // reused; the hook may keep this vector forever.
    const position = new THREE.Vector3().copy(rec.position);
    emitter.emit('drop', type, position);
    gameBus.emit('drop', { type, x: position.x, y: position.y, z: position.z });
    if (typeof api.onDrop === 'function') api.onDrop(type, position);
  }

  // -- Player damage / death ----------------------------------------------------
  // Returns true when damage was applied (or absorbed by a shield charge);
  // false when rejected (i-frames or the player is already dead).
  // Phase 3 (T3.3): while the shield provider reports charges, a hit is
  // ABSORBED — a charge is spent instead of hull, i-frames still open as
  // normal, combo does NOT reset (the hit never reached the hull) and no
  // 'playerHit' fires; 'shieldHit' {remaining} does instead.
  let shieldAbsorb = null; // installed by powerups.js: () => charges remaining after absorb, or -1

  function damagePlayer(amount, cause) {
    if (!player.alive || invulnTime > 0 || amount <= 0) return false;
    if (shieldAbsorb) {
      const remaining = shieldAbsorb();
      if (remaining >= 0) {
        invulnTime = PLAYER.hitInvulnTime;
        gameBus.emit('shieldHit', { remaining });
        return true;
      }
    }
    player.hull -= amount;
    if (player.hull < 0) player.hull = 0; // clamp BEFORE any emission — HUD, bus, trace, state all see ≥ 0
    invulnTime = PLAYER.hitInvulnTime;
    if (COMBO.resetOnPlayerHit && combo.multiplier > 1) {
      gameBus.emit('comboStep', { from: combo.multiplier, to: 1, reason: 'hit' });
      resetCombo();
    } else if (COMBO.resetOnPlayerHit) {
      resetCombo(); // already ×1 — no comboStep to report
    }
    emitter.emit('playerHit', amount, player.hull, cause);
    gameBus.emit('playerHit', { dmg: amount, hull: player.hull, cause });
    if (player.hull <= 0) {
      player.alive = false;
      emitter.emit('playerDeath');
      gameBus.emit('playerDeath', { score, x: player.position.x, y: player.position.y, z: player.position.z });
      console.log('[combat] player destroyed — hull 0 (game over)');
      if (typeof api.onPlayerDeath === 'function') api.onPlayerDeath();
    }
    return true;
  }

  // -- Collision passes -----------------------------------------------------------

  // Player bolts + piercing beams ↔ enemies.
  function updatePlayerShots(dt) {
    const pools = [projectiles.playerShots, projectiles.beams];
    for (let p = 0; p < pools.length; p++) {
      const shots = pools[p];
      for (let i = 0; i < shots.length; i++) {
        const s = shots[i];
        if (!s.active) continue;
        const sx = s.position.x;
        const sy = s.position.y;
        const sz = s.position.z;
        const px = sx - s.vel.x * dt;
        const py = sy - s.vel.y * dt;
        const pz = sz - s.vel.z * dt;
        const zGate = Math.abs(s.vel.z) * dt; // cheap axis gate before the swept test

        let consumed = false;
        for (let t = 0; t < ENEMY_TYPES.length && !consumed; t++) {
          const list = enemies.byType[ENEMY_TYPES[t]];
          for (let j = 0; j < list.length; j++) {
            const e = list[j];
            if (!e.active) continue;
            const rSum = s.radius + e.radius;
            const dz = sz - e.position.z;
            if (dz > rSum + zGate || dz < -(rSum + zGate)) continue;
            if (!sweptHit(
              px, py, pz, sx, sy, sz,
              enemyPrevX(e), enemyPrevY(e), enemyPrevZ(e),
              e.position.x, e.position.y, e.position.z,
              rSum,
            )) continue;

            if (s.pierce) {
              if (s.__hits.has(e.id)) continue; // beam already damaged this enemy
              s.__hits.add(e.id);
            }
            e.hp -= s.damage;
            if (e.hp <= 0) enemies.kill(e, 'shot');
            else {
              enemies.flash(e);
              emitter.emit('enemyHit', e); // private emitter — audio hook (T4.4), not gameBus
            }
            if (!s.pierce) {
              projectiles.killPlayerShot(s);
              consumed = true;
              break;
            }
          }
        }
      }
    }
  }

  // Enemy shots ↔ player. During i-frames shots pass through unconsumed
  // (classic shmup behaviour — no phantom absorption).
  function updateEnemyShots(dt) {
    if (!player.alive) return;
    const shots = projectiles.enemyShots;
    const hx = player.position.x;
    const hy = player.position.y;
    const hz = player.position.z;
    const hasPrev = playerPrev.frame === frameId;
    const phx = hasPrev ? playerPrev.x : hx;
    const phy = hasPrev ? playerPrev.y : hy;
    const phz = hasPrev ? playerPrev.z : hz;

    for (let i = 0; i < shots.length; i++) {
      const s = shots[i];
      if (!s.active) continue;
      const sx = s.position.x;
      const sy = s.position.y;
      const sz = s.position.z;
      const rSum = s.radius + player.radius;
      const zGate = Math.abs(s.vel.z) * dt;
      const dz = sz - hz;
      if (dz > rSum + zGate || dz < -(rSum + zGate)) continue;
      if (!sweptHit(
        sx - s.vel.x * dt, sy - s.vel.y * dt, sz - s.vel.z * dt, sx, sy, sz,
        phx, phy, phz, hx, hy, hz,
        rSum,
      )) continue;
      if (damagePlayer(s.damage, 'shot')) projectiles.killEnemyShot(s);
    }
  }

  // Player ↔ enemy bodies (kamikaze drones, rams, asteroid impacts).
  // Ships always die on contact (FR-4 kamikaze) — even during i-frames, else
  // a homing drone would grind inside the invulnerable player. Asteroids are
  // solid: they take ramDamage per damaging hit and survive at hp > 0;
  // invulnerable passes interact with nothing (no asteroid-chewing).
  function updateContacts() {
    if (!player.alive) return;
    const hx = player.position.x;
    const hy = player.position.y;
    const hz = player.position.z;
    const hasPrev = playerPrev.frame === frameId;
    const phx = hasPrev ? playerPrev.x : hx;
    const phy = hasPrev ? playerPrev.y : hy;
    const phz = hasPrev ? playerPrev.z : hz;

    for (let t = 0; t < ENEMY_TYPES.length; t++) {
      const list = enemies.byType[ENEMY_TYPES[t]];
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        if (!e.active) continue;
        const rSum = e.radius + player.radius;
        if (!sweptHit(
          enemyPrevX(e), enemyPrevY(e), enemyPrevZ(e),
          e.position.x, e.position.y, e.position.z,
          phx, phy, phz, hx, hy, hz,
          rSum,
        )) continue;

        if (e.type === 'asteroid') {
          if (!damagePlayer(e.contactDamage, 'contact')) continue; // i-frames: pass through
          e.hp -= ENEMIES.asteroid.ramDamage;
          if (e.hp <= 0) enemies.kill(e, 'contact');
        } else {
          damagePlayer(e.contactDamage, 'contact'); // may be rejected (i-frames)
          enemies.kill(e, 'contact'); // kamikaze: the ship is spent either way
        }
      }
    }
  }

  // -- Frame update -----------------------------------------------------------------
  function update(dt) {
    if (invulnTime > 0) invulnTime -= dt;

    // Combo decay: after `decayAfter` idle seconds, one step down per
    // `decayInterval` until back at ×1.
    combo.sinceKill += dt;
    if (combo.sinceKill >= COMBO.decayAfter && combo.multiplier > 1) {
      combo.decayTimer += dt;
      while (combo.decayTimer >= COMBO.decayInterval) {
        combo.decayTimer -= COMBO.decayInterval;
        combo.multiplier--;
        combo.stepKills = 0;
        gameBus.emit('comboStep', { from: combo.multiplier + 1, to: combo.multiplier, reason: 'decay' });
        if (combo.multiplier <= 1) {
          combo.multiplier = 1;
          combo.decayTimer = 0;
          break;
        }
      }
    }

    updatePlayerShots(dt);
    updateEnemyShots(dt);
    updateContacts();
  }

  function reset() {
    score = 0;
    killsTotal = 0;
    for (let i = 0; i < ENEMY_TYPES.length; i++) kills[ENEMY_TYPES[i]] = 0;
    resetCombo();
    invulnTime = 0;
  }

  // Tester / smoke-test helper: kill every active enemy as if shot.
  function debugKillAll(cause = 'shot') {
    for (let t = 0; t < ENEMY_TYPES.length; t++) {
      const list = enemies.byType[ENEMY_TYPES[t]];
      for (let i = 0; i < list.length; i++) {
        if (list[i].active) enemies.kill(list[i], cause);
      }
    }
  }

  const api = {
    beginFrame,
    update,
    reset,
    damagePlayer,
    debugKillAll,

    // Settable hooks (Phase 4 death FX overwrites onPlayerDeath; the drop log
    // hook is retired — powerups.js owns drops via the gameBus 'drop' event)
    onDrop: null,
    onPlayerDeath: null,

    // Shield absorption provider (installed by src/powerups.js, T3.3):
    // fn() → charges remaining AFTER absorbing one hit, or -1 for "no shield"
    // (damage proceeds normally). See damagePlayer.
    setShieldAbsorb(fn) { shieldAbsorb = fn; },

    // Events: 'kill' | 'drop' | 'playerHit' | 'playerDeath' | 'enemyHit'
    // ('enemyHit' fires on the private emitter for non-fatal player-shot
    // damage — consumed by the T4.4 audio hook; invisible to the harness,
    // which logs only gameBus.)
    on: emitter.on,
    off: emitter.off,

    get score() { return score; },
    get comboMultiplier() { return combo.multiplier; },
    get combo() { return { multiplier: combo.multiplier, stepKills: combo.stepKills }; },
    get invulnTime() { return invulnTime; },
    get kills() { return kills; },
    get killsTotal() { return killsTotal; },

    // Snapshot for tests / __novaStrike debug view
    state() {
      return {
        score,
        combo: combo.multiplier,
        hull: player.hull,
        invuln: invulnTime,
        killsTotal,
        kills: { ...kills },
      };
    },
  };

  return api;
}
