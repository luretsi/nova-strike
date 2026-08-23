// ============================================================================
// playfeel-speed — enemy speed audit (wave 4: drones + fighters + heavy + rocks)
// ----------------------------------------------------------------------------
// Starts the game, skips to wave 4 (all four unit types present), holds fire
// with light strafing to stay alive. The 50 ms trace lets the runner's
// built-in metrics (test/metrics.mjs) compute per-enemy speeds from
// consecutive samples (matched by id, dt from `ft`) and compare them against
// TUNING.ENEMIES expectations scaled by the wave's speedMul — see
// `asserts` below and metrics.speeds in result.json.
// ============================================================================

export default {
  name: 'playfeel-speed',
  seed: 42,
  duration: 26000,
  traceInterval: 50,

  screenshots: [
    { t: 6000, id: 'speed-early' },
    { t: 15000, id: 'speed-mid' },
    { t: 24000, id: 'speed-late' },
  ],

  steps: [
    { t: 200, do: 'key', key: 'enter', down: true },
    { t: 300, do: 'key', key: 'enter', down: false },
    { t: 400, do: 'key', key: 'space', down: true },

    // Jump to wave 4: drones (sides), fighters (vee), a heavy, 4 asteroids.
    { t: 3000, do: 'eval', code: '() => window.__novaStrike.waves.skipToWave(4)' },

    // Light strafe to stay alive — this is a speed audit, not a combat test.
    { t: 6000, do: 'key', key: 'a', down: true },
    { t: 8000, do: 'key', key: 'a', down: false },
    { t: 8000, do: 'key', key: 'd', down: true },
    { t: 10000, do: 'key', key: 'd', down: false },
    { t: 12000, do: 'key', key: 'a', down: true },
    { t: 14000, do: 'key', key: 'a', down: false },
    { t: 14000, do: 'key', key: 'd', down: true },
    { t: 16000, do: 'key', key: 'd', down: false },
    { t: 18000, do: 'key', key: 'a', down: true },
    { t: 20000, do: 'key', key: 'a', down: false },
    { t: 20000, do: 'key', key: 'd', down: true },
    { t: 22000, do: 'key', key: 'd', down: false },

    { t: 25500, do: 'key', key: 'space', down: false },
  ],

  asserts: [
    { id: 'no-errors', metric: 'errors', max: 0 },
    { id: 'drone-speed', metric: 'speed', wave: 4, type: 'drone' },
    { id: 'fighter-speed', metric: 'speed', wave: 4, type: 'fighter' },
    { id: 'heavy-speed', metric: 'speed', wave: 4, type: 'heavy' },
    { id: 'asteroid-speed', metric: 'speed', wave: 4, type: 'asteroid' },
  ],
};
