// ============================================================================
// restart-loop — force death, verify game-over, Enter restart, twice
// ----------------------------------------------------------------------------
// Exercises the full state machine: playing → gameover → playing → gameover →
// playing. Death is forced via combat.damagePlayer(9999); the death beat
// (GAME.deathDelay = 1 s) plus the restart input gate
// (GAME.restartInputDelay = 0.5 s) means Enter is only accepted from ~1.6 s
// after each death — the step timings below account for that.
// Expected event skeleton (see result.events):
//   stateChange{menu→playing} → waveStart{1}
//   playerDeath → stateChange{playing→gameover}
//   stateChange{gameover→playing} + restart → waveStart{1}
//   playerDeath → stateChange{playing→gameover}
//   stateChange{gameover→playing} + restart → waveStart{1}
// ============================================================================

export default {
  name: 'restart-loop',
  seed: 777,
  duration: 20000,
  traceInterval: 200,

  screenshots: [
    { t: 3000, id: 'playing-1' },
    { t: 6000, id: 'gameover-1' },  // death @4.0s + 1s beat + overlay
    { t: 9000, id: 'restarted-1' },
    { t: 16000, id: 'gameover-2' },
    { t: 19500, id: 'restarted-2' },
  ],

  steps: [
    { t: 200, do: 'key', key: 'enter', down: true },
    { t: 300, do: 'key', key: 'enter', down: false },

    // Death #1 → gameover lands ~t=5.1s, restart gate opens ~t=5.6s.
    { t: 4000, do: 'eval', code: '() => window.__novaStrike.combat.damagePlayer(9999)' },
    { t: 6500, do: 'key', key: 'enter', down: true },
    { t: 6600, do: 'key', key: 'enter', down: false },

    // Death #2 → gameover lands ~t=15.1s, restart gate opens ~t=15.6s.
    { t: 14000, do: 'eval', code: '() => window.__novaStrike.combat.damagePlayer(9999)' },
    { t: 16500, do: 'key', key: 'enter', down: true },
    { t: 16600, do: 'key', key: 'enter', down: false },
  ],
};
