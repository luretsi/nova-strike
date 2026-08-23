// ============================================================================
// wave1-kills — start, hold fire, strafe, force a hit (combo reset check)
// ----------------------------------------------------------------------------
// Full wave-1 combat pass: Enter to start, hold Space the whole run, strafe
// left/right through the drone stream, and force a 25-damage hit mid-run via
// eval so the tester can verify:
//   • enemyKilled events accumulate (kills for score)
//   • comboStep {reason:'kill'} steps the multiplier up
//   • playerHit is followed by comboStep {from:N, to:1, reason:'hit'}
//   • trace shows hull drop at t=15000 and X displacement during strafes
// Determinism: seed 1234 → identical spawn decisions every run (see
// docs/TESTING.md for the determinism contract).
// ============================================================================

export default {
  name: 'wave1-kills',
  seed: 1234,
  duration: 30000,
  traceInterval: 100,

  screenshots: [
    { t: 2500, id: 'wave1-banner' }, // banner still up (2 s) / first drones
    { t: 12000, id: 'wave1-mid' },   // mid-fight, strafing
    { t: 29000, id: 'wave1-late' },  // end of run state
  ],

  steps: [
    { t: 200, do: 'key', key: 'enter', down: true },
    { t: 300, do: 'key', key: 'enter', down: false },

    // Hold fire for (almost) the whole run.
    { t: 400, do: 'key', key: 'space', down: true },
    { t: 29500, do: 'key', key: 'space', down: false },

    // Strafe left, then right (dodge the drone stream).
    { t: 9000, do: 'key', key: 'a', down: true },
    { t: 11000, do: 'key', key: 'a', down: false },
    { t: 11000, do: 'key', key: 'd', down: true },
    { t: 13000, do: 'key', key: 'd', down: false },

    // Force a hit (bypasses i-frames? no — respects them; hull is untouched
    // early on so it lands): expect playerHit {dmg:25} + combo reset.
    { t: 15000, do: 'eval', code: '() => window.__novaStrike.combat.damagePlayer(25)' },
  ],

  // T5.1: wave 1 stays a readable tutorial — a firing, strafing player
  // survives the full 30 s, clears most of the drone stream (6/6 measured,
  // min 4 tolerates drift), and is not overwhelmed (hull floor 50 at 29 s;
  // measured 75 = the forced 25-dmg eval only).
  asserts: [
    { id: 'no-errors', metric: 'errors', max: 0 },
    { id: 'survives-tutorial', metric: 'ttd', survived: true },
    { id: 'clears-the-stream', metric: 'final', field: 'kills', min: 4 },
    { id: 'not-overwhelming', metric: 'hull', at: 29000, min: 50 },
  ],
};
