// ============================================================================
// difficulty-passive — "do nothing" baseline
// ----------------------------------------------------------------------------
// Starts the game, never fires, NEVER moves. Measures how long a stationary
// player survives against the seeded enemy stream: time-to-first-hit,
// time-to-death, hull curve, kills/s (metrics.difficulty in result.json).
// Pair with difficulty-active (same seed → same stream) — the survival delta
// is what dodging is worth.
// ============================================================================

export default {
  name: 'difficulty-passive',
  seed: 99,
  duration: 60000,
  traceInterval: 100,

  screenshots: [
    { t: 10000, id: 'd10' },
    { t: 20000, id: 'd20' },
    { t: 30000, id: 'd30' },
    { t: 40000, id: 'd40' },
    { t: 50000, id: 'd50' },
    { t: 59000, id: 'd60' },
  ],

  // "Do nothing" = no fire, no movement. (Holding space would auto-kill every
  // kamikaze drone at range — that tests the weapon, not the difficulty.)
  steps: [
    { t: 200, do: 'key', key: 'enter', down: true },
    { t: 300, do: 'key', key: 'enter', down: false },
  ],

  // Standing still and not firing should be a losing strategy: die within the
  // window. Measured after the T5.1 rebalance (seed 99): the wave-1 stream
  // lands ~6 kamikaze hits (11.6–20.5 s, hull → 10), the player limps into
  // wave 2 and the first SCOUT PACK drone contact finishes them at ~35.7 s
  // (no player kills in this run → timings near-deterministic). Window is
  // deliberately [30, 46] — dying inside wave 1 (old baseline ~50 s died mid
  // wave 2 with zero wave-1 pressure felt empty; < 30 s would read as a
  // punishing tutorial).
  asserts: [
    { id: 'no-errors', metric: 'errors', max: 0 },
    { id: 'dies-within-window', metric: 'ttd', survived: false, min: 30000, max: 46000 },
  ],
};
