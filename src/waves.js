// ============================================================================
// WAVES — wave scheduling + flow (T2.5, FR-5)
// ----------------------------------------------------------------------------
// Drives TUNING.WAVES: every spawn entry { type, count, start, interval,
// formation } becomes a staggered series of enemies.spawn() calls (start =
// seconds after the banner clears; interval = gap between that entry's own
// spawns; formation hint → X offsets from ENEMIES.spawn.formOffsets, cycled per
// spawn with jitter). Each wave's asteroid schedule { count, interval } spawns
// drifting asteroids — the first lands half an interval after the banner clears
// (deliberate phase offset so asteroids never coincide with the first attack
// wave), then one per interval.
//
// FLOW (TUNING.WAVE_FLOW):
//   banner (bannerDuration, "WAVE N" goes up)
//     → active (staggered spawns per the tables)
//     → [field clears] → endDelay (a beat after the last enemy)
//     → onWaveComplete → breather (breatherDuration, calm gap)
//     → next banner …
//
// WAVE-COMPLETE RULE: a wave completes when (a) every scheduled spawn — enemies
// AND asteroids — has been emitted, and (b) enemies.activeCount() === 0, i.e.
// every spawned enemy is dead (killed by any cause) or has flown out past
// WORLD.exitZ / the lateral drift-out bound (both release the record). Waves
// therefore self-complete even if the player never fires — fighters break away
// after holdTime, heavies/drones/asteroids eventually exit downrange.
//
// Events for the HUD / combat coder (register via the on* methods; each returns
// an unsubscribe fn):
//   onWaveStart(n, label)      — banner just went up (HUD shows "WAVE N")
//   onWaveComplete(n)          — field cleared + endDelay elapsed
//   onEnemyKilled(type, cause) — any non-'exit' enemy death. Fired for kills by
//       weapons AND 'contact' (kamikaze/ram); cause is passed through so T2.6
//       can decide scoring/combo rules. Natural exits do NOT fire this.
//
// After wave 10 completes the flow loops back to wave 1 (TEMP until T2.7 game
// states own the "game over / victory" transition — this lets the tester watch
// the full 1–10 escalation continuously).
//
// API:
//   createWaves(enemies) → system
//   system.start()            — begin wave 1 (call on entering the playing state)
//   system.update(dt)         — advance the flow + run spawn schedules
//   system.skipToWave(n)      — 1-based, clamped to [1, WAVES.length]; clears
//       the field and jumps straight to wave n's banner (no waveComplete is
//       emitted for the abandoned wave)
//   system.clear()            — stop everything, release all enemies, back to idle
//   system.current            — getter, 1-based wave number (0 before start)
//   system.phase              — 'idle' | 'banner' | 'active' | 'endDelay' | 'breather'
//   system.label              — current wave's label ('' before start)
//   system.remaining()        — scheduled-but-unspawned + on-field enemies (HUD hook)
// ============================================================================

import { TUNING } from './tuning.js';
import { createEmitter, gameBus } from './events.js';
import { spawnRng } from './rng.js';

export function createWaves(enemies) {
  const emitter = createEmitter();
  const { WAVES, WAVE_FLOW, ENEMIES } = TUNING;

  let waveIndex = -1; // 0-based; -1 = not started
  let phase = 'idle';
  let phaseTime = 0;
  let elapsed = 0; // seconds since 'active' began
  let entries = []; // live spawn schedules for the current wave
  let rockSched = null; // asteroid schedule { count, interval, spawned, nextAt }

  // Enemies report every death; anything not a natural exit is a "kill" for
  // score/combo purposes (T2.6 subscribes via onEnemyKilled).
  enemies.on('killed', (type, cause) => {
    if (cause !== 'exit') emitter.emit('enemyKilled', type, cause);
  });

  function buildSchedule(i) {
    const w = WAVES[i];
    entries = w.spawns.map((s) => ({ spec: s, spawned: 0, nextAt: s.start }));
    rockSched = { count: w.asteroids.count, interval: w.asteroids.interval, spawned: 0, nextAt: w.asteroids.interval * 0.5 };
  }

  function startWave(i) {
    waveIndex = i;
    phase = 'banner';
    phaseTime = 0;
    buildSchedule(i);
    console.info(`[waves] WAVE ${i + 1} — ${WAVES[i].label}`);
    emitter.emit('waveStart', i + 1, WAVES[i].label);
    gameBus.emit('waveStart', { n: i + 1, label: WAVES[i].label });
  }

  function randSpan(half) {
    return spawnRng.range(-half, half);
  }

  function spawnEntry(entry, wave) {
    const s = entry.spec;
    const form = ENEMIES.spawn.formOffsets[s.formation] || ENEMIES.spawn.formOffsets.stream;
    const offset = form[entry.spawned % form.length];
    enemies.spawn(s.type, {
      x: offset + randSpan(ENEMIES.spawn.entryJitterX),
      y: randSpan(ENEMIES.spawn.spawnYHalf),
      speedMul: wave.speedMul,
      hpMul: wave.hpMul,
      fireMul: wave.fireMul,
    });
  }

  function spawnAsteroid(wave) {
    enemies.spawn('asteroid', {
      x: randSpan(ENEMIES.spawn.fieldHalfWidth),
      y: randSpan(ENEMIES.spawn.spawnYHalf),
      speedMul: wave.speedMul,
      hpMul: wave.hpMul,
    });
  }

  function allEmitted() {
    if (rockSched.spawned < rockSched.count) return false;
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].spawned < entries[i].spec.count) return false;
    }
    return true;
  }

  function update(dt) {
    if (phase === 'idle') return;
    phaseTime += dt;

    switch (phase) {
      case 'banner':
        if (phaseTime >= WAVE_FLOW.bannerDuration) {
          phase = 'active';
          phaseTime = 0;
          elapsed = 0;
        }
        break;

      case 'active': {
        elapsed += dt;
        const wave = WAVES[waveIndex];

        for (let i = 0; i < entries.length; i++) {
          const e = entries[i];
          if (e.spawned >= e.spec.count) continue;
          if (elapsed >= e.nextAt) {
            spawnEntry(e, wave);
            e.spawned++;
            e.nextAt += e.spec.interval;
          }
        }
        if (rockSched.spawned < rockSched.count && elapsed >= rockSched.nextAt) {
          spawnAsteroid(wave);
          rockSched.spawned++;
          rockSched.nextAt += rockSched.interval;
        }

        // Complete: nothing left to spawn and the field is empty.
        if (allEmitted() && enemies.activeCount() === 0) {
          phase = 'endDelay';
          phaseTime = 0;
        }
        break;
      }

      case 'endDelay':
        if (phaseTime >= WAVE_FLOW.endDelay) {
          console.info(`[waves] WAVE ${waveIndex + 1} complete`);
          emitter.emit('waveComplete', waveIndex + 1);
          gameBus.emit('waveComplete', { n: waveIndex + 1 });
          phase = 'breather';
          phaseTime = 0;
        }
        break;

      case 'breather':
        if (phaseTime >= WAVE_FLOW.breatherDuration) {
          // TEMP: loop 10 → 1 until T2.7 states own the end-of-game flow.
          startWave((waveIndex + 1) % WAVES.length);
        }
        break;
    }
  }

  function remaining() {
    let n = enemies.activeCount();
    if (rockSched) n += Math.max(rockSched.count - rockSched.spawned, 0);
    for (let i = 0; i < entries.length; i++) {
      n += Math.max(entries[i].spec.count - entries[i].spawned, 0);
    }
    return n;
  }

  return {
    update,
    start() {
      if (phase === 'idle') startWave(0);
    },
    skipToWave(n) {
      const i = Math.max(0, Math.min(WAVES.length - 1, Math.floor(n) - 1));
      enemies.clear();
      startWave(i);
    },
    clear() {
      enemies.clear();
      waveIndex = -1;
      phase = 'idle';
      phaseTime = 0;
      elapsed = 0;
      entries = [];
      rockSched = null;
    },
    onWaveStart: (cb) => emitter.on('waveStart', cb),
    onWaveComplete: (cb) => emitter.on('waveComplete', cb),
    onEnemyKilled: (cb) => emitter.on('enemyKilled', cb),
    get current() {
      return waveIndex + 1;
    },
    get phase() {
      return phase;
    },
    get label() {
      return waveIndex >= 0 ? WAVES[waveIndex].label : '';
    },
    remaining,
  };
}
