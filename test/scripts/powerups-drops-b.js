// ============================================================================
// powerups-drops-b — drop determinism, run B (see powerups-drops-a for run A)
// ----------------------------------------------------------------------------
// IDENTICAL timeline + seed to powerups-drops-a (only the name differs).
// Same seed → same spawn decisions → same kill sets at the debugKillAll
// timestamps → same dropRng draw sequence → identical 'drop' events.
// Compare with:
//   node test/compare-drops.mjs powerups-drops-a powerups-drops-b
// ============================================================================

export default {
  name: 'powerups-drops-b',
  seed: 20260823,
  duration: 20000,
  traceInterval: 200,

  // Same multi-orb readability shot as run A (7 orbs at t=15 s).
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
