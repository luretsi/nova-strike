// ============================================================================
// powerups-drops-a — drop determinism, run A (see powerups-drops-b for run B)
// ----------------------------------------------------------------------------
// IDENTICAL timeline + seed to powerups-drops-b (only the name differs), run
// in a FRESH page each (the runner opens one page per script). debugKillAll
// at fixed times kills the same seeded spawn sets in the same pool order →
// dropRng draws the same chance/type sequence → the gameBus 'drop' event lists
// must match between A and B (types exactly; positions within drift, see
// docs/TESTING.md determinism contract).
// Kill-alls at 8/11/14/17s clear the field before anything reaches the player
// (drone flight time ~9.6s at wave-6 speedMul 1.25) — no combat randomness.
// Compare with:
//   node test/compare-drops.mjs powerups-drops-a powerups-drops-b
// ============================================================================

export default {
  name: 'powerups-drops-a',
  seed: 20260823,
  duration: 20000,
  traceInterval: 200,

  // 7 orbs on field (rapid/shield×4/repair/nova from the 8/11/14 s kill-alls)
  // — multi-orb color/geometry readability check. Same shot in run B.
  screenshots: [
    { t: 15000, id: 'multi-orb' },
  ],

  steps: [
    { t: 200, do: 'key', key: 'enter', down: true },
    { t: 300, do: 'key', key: 'enter', down: false },
    { t: 400, do: 'eval', code: '() => window.__novaStrike.waves.skipToWave(6)' },

    { t: 8000, do: 'eval', code: '() => window.__novaStrike.combat.debugKillAll()' },
    { t: 11000, do: 'eval', code: '() => window.__novaStrike.combat.debugKillAll()' },
    { t: 14000, do: 'eval', code: '() => window.__novaStrike.combat.debugKillAll()' },
    { t: 17000, do: 'eval', code: '() => window.__novaStrike.combat.debugKillAll()' },
  ],
};
