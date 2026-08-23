// ============================================================================
// PLAYER — the player ship + chase camera (T2.2, FR-2)
// ----------------------------------------------------------------------------
// Owns: inertia-based X/Y movement, visual banking, soft play-field bounds,
// and the smoothed chase camera (partial follow so the ship drifts on screen
// while the world parallaxes). All numbers live in TUNING.PLAYER/CAMERA.
//
// Exposed for the combat coder (T2.6):
//   player.position / player.velocity — live state (Vector3s; position IS the
//     root's position — same object, zero copy)
//   player.radius   — collision sphere radius (TUNING.MODELS.player)
//   player.hull / hullMax / alive — damage bookkeeping (T2.6 applies it)
//   player.model    — the visual group (bank/pitch rotations; muzzle offsets
//     in projectiles.js are transformed by its quaternion so bolts leave the
//     wings correctly even while banked)
//   player.reset()  — back to spawn state, camera re-snaps (instant restart)
//
// NOT here on purpose: damage/death flow (T2.6), engine trail (T4.3).
// ============================================================================

import * as THREE from 'three';
import { TUNING } from './tuning.js';
import { loadModel } from './assets.js';
import { getMove } from './input.js';

const { PLAYER, CAMERA, WORLD, MODELS } = TUNING;

// Module-level scratch objects — the update path allocates nothing.
const _move = { x: 0, y: 0 };
const _camDesired = new THREE.Vector3();
const _lookDesired = new THREE.Vector3();

export async function createPlayer(scene, camera) {
  // Normalized by the loader: 4 m wingspan, centred, forward = -Z.
  const model = await loadModel('player');

  const root = new THREE.Group();
  root.name = 'player';
  root.position.set(0, 0, WORLD.playZ);
  root.add(model);
  scene.add(root);

  const velocity = new THREE.Vector3();
  const lookCurrent = new THREE.Vector3();
  let camSnapped = false;

  const player = {
    root,
    model,
    position: root.position,
    velocity,
    radius: MODELS.player.collisionRadius,
    hull: PLAYER.hullMax,
    hullMax: PLAYER.hullMax,
    alive: true,

    reset() {
      velocity.set(0, 0, 0);
      root.position.set(0, 0, WORLD.playZ);
      model.rotation.set(0, 0, 0);
      player.hull = PLAYER.hullMax;
      player.alive = true;
      camSnapped = false; // camera re-snaps on the next update
    },

    update(dt) {
      // -- input → acceleration ---------------------------------------------
      getMove(_move);
      velocity.x += _move.x * PLAYER.accel * dt;
      velocity.y += _move.y * PLAYER.accel * dt;

      // -- drag (frame-rate independent exponential damping) ------------------
      const damp = Math.exp(-PLAYER.drag * dt);
      velocity.x *= damp;
      velocity.y *= damp;

      // -- clamp to max speed -------------------------------------------------
      const speed = Math.hypot(velocity.x, velocity.y);
      if (speed > PLAYER.maxSpeed) {
        const s = PLAYER.maxSpeed / speed;
        velocity.x *= s;
        velocity.y *= s;
      }

      // -- integrate ------------------------------------------------------------
      root.position.x += velocity.x * dt;
      root.position.y += velocity.y * dt;
      softClamp(dt);

      // -- banking (visual only; the ship always faces -Z) ----------------------
      const k = 1 - Math.exp(-PLAYER.bank.smoothing * dt);
      const targetRoll = -velocity.x * PLAYER.bank.rollPerSpeed; // strafe right → bank right
      const targetPitch = velocity.y * PLAYER.bank.pitchPerSpeed; // climb → nose up
      model.rotation.z += (targetRoll - model.rotation.z) * k;
      model.rotation.x += (targetPitch - model.rotation.x) * k;

      updateCamera(dt);
    },
  };

  // Soft play-field clamp: allow a small overshoot past the soft edge, then
  // spring back while damping outward velocity; hard wall at hardMargin so the
  // ship can never actually leave the field.
  function softClamp(dt) {
    const b = PLAYER.bounds;
    clampAxis('x', b.halfWidth, dt);
    clampAxis('y', b.halfHeight, dt);
  }

  function clampAxis(axis, limit, dt) {
    const b = PLAYER.bounds;
    const pos = root.position;
    const over = pos[axis] - limit; // > 0 past the +edge
    const past = over > 0 ? over : -limit - pos[axis]; // distance past either edge
    if (past <= 0) return;

    const sign = over > 0 ? 1 : -1;
    const hard = limit + b.hardMargin;
    if (past > hard) pos[axis] = sign * hard; // never leave the field
    pos[axis] -= sign * past * (1 - Math.exp(-b.returnRate * dt)); // spring back
    if (velocity[axis] * sign > 0) {
      velocity[axis] *= Math.exp(-b.dampRate * dt); // kill outward velocity
    }
  }

  // Chase camera: desired pose from partial follow factors, exponentially
  // smoothed (frame-rate independent → no lag spikes, no dt-dependent jitter).
  // Offset sits above/behind so the engine nozzle mouths stay in view.
  function updateCamera(dt) {
    const c = CAMERA;
    const p = root.position;

    _camDesired.set(
      p.x * c.followFactor.x,
      c.chase.y + p.y * c.followFactor.y,
      c.chase.z + WORLD.playZ,
    );
    _lookDesired.set(
      p.x * c.lookFactor.x,
      c.lookAhead.y + p.y * c.lookFactor.y,
      c.lookAhead.z,
    );

    if (!camSnapped) {
      camera.position.copy(_camDesired);
      lookCurrent.copy(_lookDesired);
      camSnapped = true;
    } else {
      camera.position.lerp(_camDesired, 1 - Math.exp(-c.followRate * dt));
      lookCurrent.lerp(_lookDesired, 1 - Math.exp(-c.lookRate * dt));
    }
    camera.lookAt(lookCurrent);
  }

  return player;
}
