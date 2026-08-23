// ============================================================================
// wave4-telegraphs — skipToWave(4), screenshots timed to telegraph moments
// ----------------------------------------------------------------------------
// Jumps straight to wave 4 (HEAVY METAL: drones + fighters + heavy) and times
// screenshots to catch the two telegraph types:
//   • fighter gun-port glow (orange, ENEMIES.fighter.attack.telegraph = 0.55 s
//     before an aimed burst)
//   • heavy charge wind-up (red glow + hull swell + rising tone, 1.6 s before
//     the slow big shot) — then the charge shot itself in flight
//
// Timeline facts (seed 2024, verified against trace): the heavy spawns at
// t≈17.0 s (wave active at ~3 s + start 14) at z=-130 and closes at
// 3.5·1.15≈4 m/s. It enters spread range (95 m) at t≈25.8 s and charge range
// (85 m) at t≈28.3 s → charge wind-up t≈28.3–29.9 s, charge shot away
// t≈29.9 s (next cycle would be ~38 s — beyond the run). Sustained default
// fire kills the 19.8 HP heavy in ~1.6 s, so Space is RELEASED at t≈17.4 s
// (after drones + first fighters are down, right after the heavy spawns) —
// the heavy must survive to wind up. Strafing continues through the wind-up
// window so the no-lead charge shot misses a moving player (the FR-4 lesson).
//
// Asserts (T5.0 regression follow-up): the live wind-up must emit
// gameBus `enemyChargeTelegraph` with payload shape { type:'heavy', x, y, z },
// and no duplicate emission for a single wind-up (consecutive events must be
// ≥ the 1.6 s telegraph apart; with a 9 s charge interval the real gap is
// ~7.4 s).
// ============================================================================

export default {
  name: 'wave4-telegraphs',
  seed: 2024,
  duration: 34000,
  traceInterval: 100,

  screenshots: [
    { t: 1800, id: 'wave4-banner' },       // HEAVY METAL banner
    { t: 9500, id: 'wave4-fighters-in' },  // first fighters approaching
    { t: 25600, id: 'fighter-telegraph' }, // fighter 3 gun-port glow ramping
    { t: 26200, id: 'fighter-burst' },     // burst shots in flight (+ heavy spread volley)
    { t: 29400, id: 'heavy-telegraph' },   // charge wind-up near full glow
    { t: 30400, id: 'heavy-charge-shot' }, // big red bolt away
  ],

  steps: [
    { t: 200, do: 'key', key: 'enter', down: true },
    { t: 300, do: 'key', key: 'enter', down: false },

    // Jump to wave 4 during the wave-1 banner (nothing spawned yet — clean cut).
    { t: 1000, do: 'eval', code: '() => window.__novaStrike.waves.skipToWave(4)' },

    // Survive + clear the drone screen and the first fighters…
    { t: 1500, do: 'key', key: 'space', down: true },
    // …but release at 17.4 s: the heavy spawns ~17.0 s and dies in ~1.6 s of
    // sustained fire — it must survive to its first charge wind-up (~28.3 s).
    { t: 17400, do: 'key', key: 'space', down: false },

    // Weave through the surviving fighters' bursts + the heavy's spread and
    // charge shots (a moving player dodges the no-lead charge bolt).
    { t: 20000, do: 'key', key: 'a', down: true },
    { t: 22500, do: 'key', key: 'a', down: false },
    { t: 22500, do: 'key', key: 'd', down: true },
    { t: 25000, do: 'key', key: 'd', down: false },
    { t: 25000, do: 'key', key: 'a', down: true },
    { t: 27500, do: 'key', key: 'a', down: false },
    { t: 27500, do: 'key', key: 'd', down: true },
    { t: 30000, do: 'key', key: 'd', down: false },
    { t: 30000, do: 'key', key: 'a', down: true },
    { t: 32500, do: 'key', key: 'a', down: false },
  ],

  asserts: [
    { id: 'no-errors', metric: 'errors', max: 0 },
    // T5.0: the heavy's wind-up must notify observers (audio's rising tone)
    // with the documented payload shape { type:'heavy', x, y, z }.
    { id: 'heavy-charge-telegraph', metric: 'event', type: 'enemyChargeTelegraph',
      min: 1, payload: { type: 'heavy' }, numberFields: ['x', 'y', 'z'] },
    // One emission per wind-up: a duplicate (same wind-up emitting twice)
    // would appear < telegraph (1.6 s) after the first. Real cycle gap ≈ 7.4 s.
    { id: 'no-duplicate-windup', metric: 'event', type: 'enemyChargeTelegraph',
      minGapMs: 1600 },
  ],
};
