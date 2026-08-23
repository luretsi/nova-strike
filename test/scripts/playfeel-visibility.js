// ============================================================================
// playfeel-visibility — are enemies / shots / asteroids readable in combat?
// ----------------------------------------------------------------------------
// Same wave-4 skip as playfeel-speed, but with 100 ms traces and a dense
// screenshot cadence through the fight. The runner's built-in metrics count
// how many units fall inside the camera frustum per sample (metrics.frustum)
// and measure per-object luminance contrast against the background in each
// full-page screenshot (metrics.contrast, via test/metrics.mjs); the PNGs
// remain the visual half — inspect them (or run a vision pass) to judge size
// and clutter.
// ============================================================================

export default {
  name: 'playfeel-visibility',
  seed: 7,
  duration: 34000,
  traceInterval: 100,

  screenshots: [
    { t: 8000, id: 'vis-1' },
    { t: 12000, id: 'vis-2' },
    { t: 16000, id: 'vis-3' },
    { t: 20000, id: 'vis-4' },
    { t: 24000, id: 'vis-5' },
    { t: 28000, id: 'vis-6' },
    { t: 32000, id: 'vis-7' },
  ],

  steps: [
    { t: 200, do: 'key', key: 'enter', down: true },
    { t: 300, do: 'key', key: 'enter', down: false },
    { t: 400, do: 'key', key: 'space', down: true },

    { t: 3000, do: 'eval', code: '() => window.__novaStrike.waves.skipToWave(4)' },

    // Gentle strafing: keeps the player alive and the view dynamic.
    { t: 6000, do: 'key', key: 'a', down: true },
    { t: 8500, do: 'key', key: 'a', down: false },
    { t: 8500, do: 'key', key: 'd', down: true },
    { t: 11000, do: 'key', key: 'd', down: false },
    { t: 13000, do: 'key', key: 'a', down: true },
    { t: 15500, do: 'key', key: 'a', down: false },
    { t: 15500, do: 'key', key: 'd', down: true },
    { t: 18000, do: 'key', key: 'd', down: false },
    { t: 20000, do: 'key', key: 'a', down: true },
    { t: 22500, do: 'key', key: 'a', down: false },
    { t: 22500, do: 'key', key: 'd', down: true },
    { t: 25000, do: 'key', key: 'd', down: false },
    { t: 27000, do: 'key', key: 'a', down: true },
    { t: 29500, do: 'key', key: 'a', down: false },
    { t: 29500, do: 'key', key: 'd', down: true },
    { t: 32000, do: 'key', key: 'd', down: false },

    { t: 33500, do: 'key', key: 'space', down: false },
  ],

  // Contrast = (max crop luminance − background) / 255, median across all
  // measurements of that type. Asteroids are dim by design (rock albedo) so
  // they get a lower bar; shots are emissive and must pop.
  asserts: [
    { id: 'no-errors', metric: 'errors', max: 0 },
    { id: 'drone-contrast', metric: 'contrast', type: 'drone', min: 0.6 },
    { id: 'fighter-contrast', metric: 'contrast', type: 'fighter', min: 0.6 },
    { id: 'heavy-contrast', metric: 'contrast', type: 'heavy', min: 0.6 },
    { id: 'asteroid-contrast', metric: 'contrast', type: 'asteroid', min: 0.5 },
    { id: 'player-shot-contrast', metric: 'contrast', type: 'playerShot', min: 0.7 },
    { id: 'enemy-shot-contrast', metric: 'contrast', type: 'enemyShot', min: 0.6 },
  ],
};
