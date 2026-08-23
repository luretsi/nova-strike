// ============================================================================
// difficulty-active — simple player baseline
// ----------------------------------------------------------------------------
// Same seed as difficulty-passive (99 → same enemy stream), but with a
// basic strafe pattern: A 1.5 s / D 1.5 s, alternating from t=4 s. This is
// deliberately "a human who strafes but doesn't read telegraphs" — the
// survival delta vs difficulty-passive measures how much dodging is worth,
// and the absolute survival time (metrics.difficulty in result.json) says
// whether wave 1–3 pressure is too easy or too hard.
// ============================================================================

// No fire — same as difficulty-passive, so the survival delta isolates
// dodging (firing would auto-kill kamikaze drones at range and confound it).
const steps = [
  { t: 200, do: 'key', key: 'enter', down: true },
  { t: 300, do: 'key', key: 'enter', down: false },
];

for (let t = 4000; t < 58000; t += 3000) {
  steps.push({ t, do: 'key', key: 'a', down: true });
  steps.push({ t: t + 1500, do: 'key', key: 'a', down: false });
  steps.push({ t: t + 1500, do: 'key', key: 'd', down: true });
  steps.push({ t: t + 3000, do: 'key', key: 'd', down: false });
}

export default {
  name: 'difficulty-active',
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

  steps,

  // Balance expectation after the T5.1 rebalance (seed 99): the strafing
  // player SURVIVES the full 60 s across waves 1–2 but now takes ~3 hits
  // (hull 55 — was hull 85 / 1 hit pre-T5.1, which read as "waves 1–2 too
  // soft"). Encoded: survived:true plus a final-hull band of 30–80 — max 80
  // is the pressure floor (must be meaningfully below the old 85), min 30
  // keeps waves 1–2 fair for a player who dodges but never fires.
  asserts: [
    { id: 'no-errors', metric: 'errors', max: 0 },
    { id: 'survives-waves-1-2', metric: 'ttd', survived: true },
    { id: 'pressure-but-fair', metric: 'final', field: 'hull', min: 30, max: 80 },
  ],
};
