// ============================================================================
// powerups-basic — all 6 pickups, shield absorbs, magnet, timers, clean restart
// ----------------------------------------------------------------------------
// Drives every Phase-3 mechanic with deterministic debug spawns:
//   • shield pickup at t=3s → 4 forced hits at 1.5 s spacing (i-frames are
//     1.2 s): expect shieldHit {remaining:2}, {1}, {0} + shieldBroken, then
//     playerHit {dmg:10, hull:90} — hull untouched by the first three.
//   • repair at t=10s → repaired {before:90, after:100} (clamped +30).
//   • triple at t=11s → weapon 'triple' in trace.
//   • rapid at t=12s → powerupExpired {triple, reason:'replaced'} (newest
//     timed weapon wins — single weapon pipeline).
//   • magnet at t=13.2s: rapid orb spawned ~6.4 m off to the side (inside
//     DROPS.magnetRadius 9, outside collectRadius) — trace powerups.orbs shows
//     it curving into the (briefly resting) player; 2nd powerupPicked rapid
//     REFRESHES the timer to 8 s.
//   • rapid expiry ~22.3 s (13.8 s refresh + 8 s, drift ±) → powerupExpired
//     {rapid, reason:'expired'} + weapon back to 'default' in trace.
//   • laser at t=23.2s + a distant orb at t=23.5s, then game.startGame() at
//     t=25s → trace after: weapon 'default', powerups.orbs [], shield 0,
//     timed [] — no restart leaks.
// Strafing 10.5–13.0 / 15.5–19.5 dodges the kamikaze drone arrivals
// (11.3–20.3 s); a rest window around the magnet spawn keeps the player
// catchable (magnet terminal speed ≈ 13 m/s < strafe speed).
// ============================================================================

export default {
  name: 'powerups-basic',
  seed: 1234,
  duration: 28000,
  traceInterval: 100,

  screenshots: [
    { t: 5200, id: 'shield-bubble' },   // bubble + pips after 1st absorb
    { t: 10400, id: 'repair-label' },    // green flash/label may still linger
    { t: 13400, id: 'magnet-orb' },      // orb curving in, off the right wing
    { t: 15500, id: 'rapid-bar' },       // RAPID indicator + draining timer bar
    { t: 23000, id: 'rapid-expired' },   // indicators gone (laser picked 23.2s)
    { t: 26200, id: 'after-restart' },   // clean HUD, default weapon
  ],

  steps: [
    { t: 200, do: 'key', key: 'enter', down: true },
    { t: 300, do: 'key', key: 'enter', down: false },

    // -- Shield: pick up (orb spawns ON the ship → instant collect) --------------
    {
      t: 3000,
      do: 'eval',
      code: `() => { const p = window.__novaStrike.player.position;
        window.__novaStrike.powerups.spawn('shield', { x: p.x, y: p.y, z: p.z }); }`,
    },

    // -- 4 forced hits, 1.5 s apart (> 1.2 s i-frames) ---------------------------
    // 1-3: absorbed (shieldHit 2/1/0 + shieldBroken). 4th: hull 100→90.
    { t: 4500, do: 'eval', code: '() => window.__novaStrike.combat.damagePlayer(10)' },
    { t: 6000, do: 'eval', code: '() => window.__novaStrike.combat.damagePlayer(10)' },
    { t: 7500, do: 'eval', code: '() => window.__novaStrike.combat.damagePlayer(10)' },
    { t: 9000, do: 'eval', code: '() => window.__novaStrike.combat.damagePlayer(10)' },

    // -- Repair: 90 → 100 (clamped at max) ----------------------------------------
    {
      t: 10000,
      do: 'eval',
      code: `() => { const p = window.__novaStrike.player.position;
        window.__novaStrike.powerups.spawn('repair', { x: p.x, y: p.y, z: p.z }); }`,
    },

    // -- Dodge the drone arrivals while switching weapons --------------------------
    { t: 10500, do: 'key', key: 'a', down: true },
    { t: 12000, do: 'key', key: 'a', down: false },
    { t: 12000, do: 'key', key: 'd', down: true },
    { t: 13000, do: 'key', key: 'd', down: false },
    // rest: player slows (drag) so the magnet orb can catch up

    {
      t: 11000,
      do: 'eval',
      code: `() => { const p = window.__novaStrike.player.position;
        window.__novaStrike.powerups.spawn('triple', { x: p.x, y: p.y, z: p.z }); }`,
    },
    {
      t: 12000,
      do: 'eval',
      code: `() => { const p = window.__novaStrike.player.position;
        window.__novaStrike.powerups.spawn('rapid', { x: p.x, y: p.y, z: p.z }); }`,
    },

    // -- Magnet: orb ~6.4 m off to the side (inside magnetRadius 9) ----------------
    {
      t: 13200,
      do: 'eval',
      code: `() => { const p = window.__novaStrike.player.position;
        window.__novaStrike.powerups.spawn('rapid',
          { x: p.x + 5.5, y: p.y + 1.5, z: p.z - 2.5 }); }`,
    },

    { t: 15500, do: 'key', key: 'a', down: true },
    { t: 17500, do: 'key', key: 'a', down: false },
    { t: 17500, do: 'key', key: 'd', down: true },
    { t: 19500, do: 'key', key: 'd', down: false },

    // -- Laser picks (replaces nothing — rapid expired ~22.3s), plus a far orb ----
    {
      t: 23200,
      do: 'eval',
      code: `() => { const p = window.__novaStrike.player.position;
        window.__novaStrike.powerups.spawn('laser', { x: p.x, y: p.y, z: p.z }); }`,
    },
    {
      t: 23500,
      do: 'eval',
      code: `() => window.__novaStrike.powerups.spawn('repair', { x: 15, y: 8, z: -12 })`,
    },

    // -- Restart mid-power-up: laser active + orb on field → must all clear -------
    { t: 25000, do: 'eval', code: '() => window.__novaStrike.game.startGame()' },
  ],
};
