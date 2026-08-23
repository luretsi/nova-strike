// ============================================================================
// INPUT — keyboard hold-state + mouse button state (shared by all systems)
// ----------------------------------------------------------------------------
// One tiny source of truth for what the player is pressing. Key codes come
// from TUNING.INPUT so remapping never touches logic. No game logic here.
// ============================================================================

import { TUNING } from './tuning.js';

const keys = new Set();

export const pointer = { down: false }; // left mouse button state

const SWALLOW = new Set(TUNING.INPUT.swallow);

export function initInput() {
  window.addEventListener('keydown', (e) => {
    if (SWALLOW.has(e.code)) e.preventDefault(); // no page scroll on Space/arrows
    keys.add(e.code);
  });
  window.addEventListener('keyup', (e) => keys.delete(e.code));
  window.addEventListener('blur', () => keys.clear()); // no stuck keys on tab-out
  window.addEventListener('mousedown', (e) => {
    if (e.button === 0) pointer.down = true;
  });
  window.addEventListener('mouseup', (e) => {
    if (e.button === 0) pointer.down = false;
  });
}

export function isDown(code) {
  return keys.has(code);
}

export function anyDown(codes) {
  for (let i = 0; i < codes.length; i++) {
    if (keys.has(codes[i])) return true;
  }
  return false;
}

// Hold-to-fire: Space (or a bound alias) or left mouse button.
export function isFiring() {
  return anyDown(TUNING.INPUT.fire) || pointer.down;
}

// Movement axis from WASD / arrows into `out` ({x, y}), diagonal normalized.
// Reuses the caller's object — no allocation.
export function getMove(out) {
  const i = TUNING.INPUT;
  const x = (anyDown(i.right) ? 1 : 0) - (anyDown(i.left) ? 1 : 0);
  const y = (anyDown(i.up) ? 1 : 0) - (anyDown(i.down) ? 1 : 0);
  if (x !== 0 && y !== 0) {
    out.x = x * Math.SQRT1_2;
    out.y = y * Math.SQRT1_2;
  } else {
    out.x = x;
    out.y = y;
  }
  return out;
}
