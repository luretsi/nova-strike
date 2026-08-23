// ============================================================================
// asteroid-ram — asteroid contact: player damage + ramDamage loop + survival
// ----------------------------------------------------------------------------
// Closes the Phase-2 gap "asteroid-ram-survival needs a scripted test".
//
// Firing is hold-to-fire (Space / mouse) — this script never fires, so the
// player's bolts can't pre-kill the asteroids. Wave-1 traffic can't interfere
// inside the 10 s window: first ambient rock arrives ~12.8 s+ (spawn ~5.2 s
// after the T5.1 retune — asteroids {count 2, interval 6}, first at half an
// interval — 130 m @ 10–17 m/s) and the first kamikaze drone ~11.3 s (spawn
// 3.7 s, ~7.6 s homing flight — measured, seed 424242). Only the two spawned
// asteroids are in play.
//
//   A (t=1 s, z=-35, vel forced to straight +Z 10 m/s, scale 1 → r 1.6):
//     hp 2, contact at t≈4.2 s (rSum 3.1 → 31.9 m / 10 m/s). One hit:
//     playerHit {dmg:20, hull:80, cause:'contact'}, asteroid loses 1 HP
//     (ramDamage) and survives — it flies off downrange.
//   B (t=4.5 s, same path, hpMul 0.5 → hp 1): contact at t≈7.7 s, well after
//     A's i-frames (4.2 + 1.2 = 5.4 s). One hit: playerHit {dmg:20, hull:60}
//     + the asteroid is destroyed by the ram (enemyKilled).
//
// Expected end state: hull exactly 60 (20 + 20, nothing else can hit),
// player alive, wave still 1.
// ============================================================================

export default {
  name: 'asteroid-ram',
  seed: 424242,
  duration: 10000,
  traceInterval: 100,

  screenshots: [
    { t: 4250, id: 'ram-a-contact' },  // A at the player, hull 80 on the bar
    { t: 7750, id: 'ram-b-contact' },  // B at the player, hull 60
  ],

  steps: [
    { t: 200, do: 'key', key: 'enter', down: true },
    { t: 300, do: 'key', key: 'enter', down: false },

    // Asteroid A: hp 2. Spawn then override vel — spawn()'s random lateral
    // drift (±3 m) would otherwise risk a miss; straight +Z guarantees the ram.
    {
      t: 1000,
      do: 'eval',
      code: `() => { const e = window.__novaStrike.enemies.spawn(
        'asteroid', { x: 0, y: 0, z: -35, scale: 1 });
        e.vel.set(0, 0, 10); return e.id; }`,
    },

    // Asteroid B: hp 1 (hpMul 0.5) — one ram destroys it.
    {
      t: 4500,
      do: 'eval',
      code: `() => { const e = window.__novaStrike.enemies.spawn(
        'asteroid', { x: 0, y: 0, z: -35, scale: 1, hpMul: 0.5 });
        e.vel.set(0, 0, 10); return e.id; }`,
    },
  ],

  asserts: [
    { id: 'no-errors', metric: 'errors', max: 0 },
    // Both rams landed (100 - 20 - 20). eq catches "one or both missed" too,
    // which a hull-min assert could not.
    { id: 'both-rams-landed', metric: 'final', field: 'hull', eq: 60 },
    { id: 'survives', metric: 'ttd', survived: true },
  ],
};
