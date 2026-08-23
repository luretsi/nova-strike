// ============================================================================
// RNG — seedable mulberry32 PRNG (reproducible gameplay decisions)
// ----------------------------------------------------------------------------
// Replaces every gameplay Math.random() call site with seeded streams.
//
//   setSeed(n)        — reseed ALL gameplay streams (below); n coerced to
//                       uint32, 0 remapped to 1 so a stream can't freeze
//   next()            — float in [0, 1)          (default/shared stream)
//   range(min, max)   — float in [min, max)      (default/shared stream)
//   pick(arr)         — random array element     (default/shared stream)
//   createRng(seed?)  — an independent stream { setSeed, next, range, pick }
//
// WHY PER-SYSTEM STREAMS: the sim runs on real frame dt (no fixed timestep),
// so the ORDER in which different systems draw randomness can swap between
// runs (a kill and a spawn landing on the same frame, ±1 volley of weapon
// fire, …). One shared stream would let those swaps shift every later draw —
// diverging decisions. Giving each decision family its own stream means a
// swap only reorders draws WITHIN a stream whose events are themselves
// deterministic in sequence:
//
//   spawnRng  — enemy/asteroid spawn initialization (phases, variants,
//               drift, spin, formation jitter): the spawn schedule order
//               is fixed by the wave tables.
//   dropRng   — drop chance + type rolls, advanced per kill (kill order is
//               stable; simultaneous-kill swaps only exchange two values).
//   burstRng  — fighter burst shot counts, advanced per telegraph.
//   weaponRng — COSMETIC only (bolt jitter, muzzle-flash spin): affects
//               trajectories microscopically; never reseeded by setSeed.
//   (starfield uses its own createRng instance — see starfield.js)
//
// Determinism contract: two runs with the same seed make the same gameplay
// DECISIONS (spawn positions, drop types, burst lengths…). Exact coordinates
// and event timestamps may drift slightly between runs due to variable frame
// dt — the simulation is deliberately NOT fixed-timestep. Default seeds are
// Date.now()-derived, so behaviour is identical to the old Math.random()
// usage until setSeed is called.
// ============================================================================

function mulberry32(seed) {
  let s = (seed >>> 0) || 1; // 0 degenerates — remap to 1
  return function next() {
    s = (s + 0x6D2B79F5) | 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeStream(seed) {
  let next = mulberry32(seed);
  return {
    setSeed(s) {
      next = mulberry32(s);
    },
    next: () => next(),
    range: (min, max) => min + next() * (max - min),
    pick: (arr) => arr[(next() * arr.length) | 0],
  };
}

// --- Default/shared stream (generic future use) --------------------------------
const shared = makeStream(Date.now());

export const setSeed = (n) => {
  const base = ((n === undefined ? Date.now() : n) >>> 0) || 1;
  shared.setSeed(base);
  spawnRng.setSeed(base);                          // deterministic derivation:
  dropRng.setSeed((base ^ 0x9E3779B9) >>> 0);      // distinct constant per stream
  burstRng.setSeed((base ^ 0x85EBCA6B) >>> 0);
};
export const next = () => shared.next();
export const range = (min, max) => shared.range(min, max);
export const pick = (arr) => shared.pick(arr);

// --- Gameplay decision streams (reseeded by setSeed) ----------------------------
export const spawnRng = makeStream(Date.now());
export const dropRng = makeStream((Date.now() ^ 0x9E3779B9) >>> 0);
export const burstRng = makeStream((Date.now() ^ 0x85EBCA6B) >>> 0);

// --- Cosmetic stream (never reseeded — visual variance only) ---------------------
export const weaponRng = makeStream((Date.now() ^ 0xC2B2AE35) >>> 0);

// --- Independent streams (starfield, bespoke scenarios) ---------------------------
export function createRng(seed = Date.now()) {
  return makeStream(seed);
}
