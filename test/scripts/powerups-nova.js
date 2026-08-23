// ============================================================================
// powerups-nova — nova clears a live wave: kills all, wipes shots, wave completes
// ----------------------------------------------------------------------------
// skipToWave(3) (GUNSHIPS: 6 drones + 3 fighters + 3 asteroids). Fighters hold
// at z=-36 and fire aimed bursts → real enemy shots are on the field. At t=20s
// two extra drones + a straight-flying enemy shot are spawned deterministically
// to guarantee novaFired.kills ≥ 2 and shots on field. Nova picked at t=21s:
//   • novaFired {kills ≥ 2}
//   • every enemyKilled scored through the normal kill path (combo climbs)
//   • trace shots.enemy drops to 0 immediately after
//   • all spawns already emitted → waveComplete {n:3} ~1.5 s later
//     (endDelay 1.2 s), then breather → waveStart {n:4} ~3 s after that.
// Screenshots catch the expanding shockwave ring + white flash.
// ============================================================================

export default {
  name: 'powerups-nova',
  seed: 1234,
  duration: 30000,
  traceInterval: 100,

  screenshots: [
    { t: 16000, id: 'fighters-holding' },  // live field, enemy shots around
    { t: 21050, id: 'nova-flash' },        // white flash + shockwave start
    { t: 21200, id: 'nova-expanding' },    // ring mid-sweep across the frame
    { t: 22000, id: 'field-cleared' },     // empty field pre-waveComplete
    { t: 26500, id: 'wave4-banner' },      // wave 4 arrived after breather
  ],

  steps: [
    { t: 200, do: 'key', key: 'enter', down: true },
    { t: 300, do: 'key', key: 'enter', down: false },
    { t: 400, do: 'eval', code: '() => window.__novaStrike.waves.skipToWave(3)' },

    // Dodge the drone kamikaze window (~10-16 s).
    { t: 10000, do: 'key', key: 'a', down: true },
    { t: 12000, do: 'key', key: 'a', down: false },
    { t: 12000, do: 'key', key: 'd', down: true },
    { t: 14000, do: 'key', key: 'd', down: false },

    // Guaranteed nova victims + one enemy shot heading for the player.
    {
      t: 20000,
      do: 'eval',
      code: `() => { const ns = window.__novaStrike; const p = ns.player.position;
        ns.enemies.spawn('drone', { x: p.x + 4, y: p.y + 2, z: p.z - 25 });
        ns.enemies.spawn('drone', { x: p.x - 4, y: p.y - 2, z: p.z - 30 });
        ns.projectiles.spawnEnemyShot({ x: p.x, y: p.y + 3, z: p.z - 25 }, { x: 0, y: 0, z: 1 }); }`,
    },

    // Nova pickup on the ship → screen clear.
    {
      t: 21000,
      do: 'eval',
      code: `() => { const p = window.__novaStrike.player.position;
        window.__novaStrike.powerups.spawn('nova', { x: p.x, y: p.y, z: p.z }); }`,
    },
  ],
};
