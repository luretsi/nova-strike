// ============================================================================
// SHAKE — camera screen shake (T4.1, FR-8)
// ----------------------------------------------------------------------------
// Owns the decaying random camera offset applied AFTER the chase camera pose
// has been set for the frame. All magnitudes/decay come from TUNING.SCREEN_SHAKE.
// Jitter uses weaponRng (cosmetic, never reseeded by gameplay seeds).
// ============================================================================

import { TUNING } from './tuning.js';
import { weaponRng } from './rng.js';

const { SCREEN_SHAKE } = TUNING;

export function createScreenShake(camera) {
  let mag = 0;

  function add(amount) {
    if (!Number.isFinite(amount) || amount <= 0) return;
    mag = Math.min(Math.max(mag, amount), SCREEN_SHAKE.maxOffset);
  }

  function addExplosion(x, y, z, px, py, pz) {
    const dx = x - px;
    const dy = y - py;
    const dz = z - pz;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const falloff = Math.max(0, 1 - dist / SCREEN_SHAKE.explosionFalloff);
    add(Math.min(SCREEN_SHAKE.explosionBase * falloff, SCREEN_SHAKE.explosionMax));
  }

  function update(dt) {
    if (mag <= 0.001) {
      mag = 0;
      return;
    }
    const off = Math.min(mag, SCREEN_SHAKE.maxOffset);
    camera.position.x += (weaponRng.next() * 2 - 1) * off;
    camera.position.y += (weaponRng.next() * 2 - 1) * off;
    camera.position.z += (weaponRng.next() * 2 - 1) * off * 0.5;
    mag *= Math.exp(-SCREEN_SHAKE.decayRate * dt);
  }

  function reset() {
    mag = 0;
  }

  return { add, addExplosion, update, reset };
}
