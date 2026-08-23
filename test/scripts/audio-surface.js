// ============================================================================
// audio-surface — permanent audio regression (T4.4/T4.5)
// ----------------------------------------------------------------------------
// Promotes the one-off probe test/_audio_probe.mjs into the suite. Verifies
// the audio DEV surface through the standard harness timeline WITHOUT audible
// output (synthetic events are not trusted gestures — the AudioContext stays
// suspended and play() is a documented silent no-op, docs/TESTING.md):
//   1. window.__novaStrike.audio exists with the full method surface
//   2. state() shape { supported, ctxState, muted, musicPlaying, musicTrack }
//   3. setMuted persists (localStorage novastrike.muted); M key toggles
//      through the real keydown path, in menu AND playing states
//   4. every SFX name in TUNING.AUDIO.sfx (17 expected, incl. the T5.0
//      chargeTelegraph riser) plays without throwing, incl. pickup { type };
//      an unknown name returns false
//   5. audio is a pure observer — a wildcard gameBus subscription around all
//      the ops above must stay EMPTY while the game idles in the menu
//   6. soundtrack lifecycle: wave 1 while playing, game-over music after
//      death, then wave 1 again after restart (the music itself is silent
//      headless; only the flag is asserted)
// Checks run as eval steps that throw on failure — a failed check lands in
// the run's errors and fails the `no-errors` assert (docs/TESTING.md).
// The run ends unmuted so later scripts in the same browser boot unmuted.
// ============================================================================

export default {
  name: 'audio-surface',
  duration: 9000,
  traceInterval: 100,

  screenshots: [
    { t: 1200, id: 'menu-muted-chip' },   // persistent chip, muted, menu state
    { t: 3300, id: 'playing-banner' },    // wave-1 banner + HUD chrome, unmuted
    { t: 4300, id: 'playing-muted-chip' },// muted chip bright during play
    { t: 6900, id: 'gameover' },          // game-over overlay, music stopped
  ],

  steps: [
    // 1 + baseline: handle surface exists; start from a known unmuted state.
    {
      t: 0,
      do: 'eval',
      code: `() => {
        const a = window.__novaStrike.audio;
        if (!a || typeof a.play !== 'function' || typeof a.setMuted !== 'function'
          || typeof a.toggleMute !== 'function' || typeof a.state !== 'function'
          || typeof a.update !== 'function') throw new Error('audio-surface: handle missing/incomplete');
        a.setMuted(false);
      }`,
    },

    // 2 + arm the observer check: record EVERY gameBus event from here on.
    {
      t: 250,
      do: 'eval',
      code: `() => {
        const st = window.__novaStrike.audio.state();
        if (!st || st.supported !== true
          || !['running', 'suspended', 'none'].includes(st.ctxState)
          || typeof st.muted !== 'boolean' || typeof st.musicPlaying !== 'boolean'
          || st.musicTrack !== 'menu')
          throw new Error('audio-surface: bad state() ' + JSON.stringify(st));
        window.__asLog = [];
        window.__asOff = window.__novaTest.bus.on('*', (name) => window.__asLog.push(name));
      }`,
    },

    // 3a. setMuted(true) persists.
    {
      t: 450,
      do: 'eval',
      code: `() => {
        window.__novaStrike.audio.setMuted(true);
        if (window.__novaStrike.audio.muted !== true) throw new Error('audio-surface: setMuted(true) not reflected');
        if (localStorage.getItem('novastrike.muted') !== '1') throw new Error('audio-surface: mute not persisted');
      }`,
    },

    // 3b. M key (real keydown path) unmutes.
    { t: 650, do: 'key', key: 'm', down: true },
    { t: 700, do: 'key', key: 'm', down: false },
    {
      t: 750,
      do: 'eval',
      code: `() => {
        if (window.__novaStrike.audio.muted !== false) throw new Error('audio-surface: M key did not unmute');
        if (localStorage.getItem('novastrike.muted') !== '0') throw new Error('audio-surface: unmute not persisted');
      }`,
    },

    // 4. every SFX playable without throwing (unmuted → deepest gate the
    //    suspended context allows); unknown name returns false, not a throw.
    {
      t: 800,
      do: 'eval',
      code: `() => {
        const names = Object.keys(window.__novaStrike.tuning.AUDIO.sfx);
        const expected = ['playerShot', 'enemyShot', 'enemyCharge', 'chargeTelegraph', 'enemyHit', 'explosion',
          'bigExplosion', 'playerDeath', 'playerHit', 'shieldHit', 'shieldBreak',
          'pickup', 'nova', 'waveStart', 'waveComplete', 'uiStart', 'gameOver'];
        for (const need of expected) if (!names.includes(need)) throw new Error('audio-surface: missing SFX spec ' + need);
        for (const n of names) {
          try { window.__novaStrike.audio.play(n, n === 'pickup' ? { type: 'nova' } : undefined); }
          catch (err) { throw new Error('audio-surface: play(' + n + ') threw: ' + err.message); }
        }
        if (window.__novaStrike.audio.play('noSuchSfx') !== false) throw new Error('audio-surface: unknown SFX must return false');
      }`,
    },

    // 3c. M key mutes again (chip stays muted for the menu screenshot).
    { t: 950, do: 'key', key: 'm', down: true },
    { t: 1000, do: 'key', key: 'm', down: false },

    // 5. pure-observer check: nothing above reached gameBus.
    {
      t: 1050,
      do: 'eval',
      code: `() => {
        window.__asOff();
        const saw = window.__asLog;
        window.__asLog = undefined;
        if (saw.length !== 0) throw new Error('audio-surface: audio emitted gameBus events: ' + saw.join(','));
        if (window.__novaStrike.audio.muted !== true) throw new Error('audio-surface: M key did not mute');
        if (localStorage.getItem('novastrike.muted') !== '1') throw new Error('audio-surface: mute not persisted (2)');
      }`,
    },

    // Start the game (music flag goes true; uiStart SFX is a silent no-op).
    { t: 1600, do: 'key', key: 'enter', down: true },
    { t: 1700, do: 'key', key: 'enter', down: false },

    // 6a. music flag while playing; unmute so the banner shot shows the chip's
    //     default (dim) state — the M key at 3900 then mutes for real.
    {
      t: 2600,
      do: 'eval',
      code: `() => {
        const st = window.__novaStrike.audio.state();
        if (st.musicPlaying !== true || st.musicTrack !== 1)
          throw new Error('audio-surface: wave 1 music should be active while playing');
        window.__novaStrike.audio.setMuted(false);
      }`,
    },

    // 3d. M key also toggles during play (chip bright in screenshot 4300).
    { t: 3900, do: 'key', key: 'm', down: true },
    { t: 3950, do: 'key', key: 'm', down: false },
    {
      t: 4600,
      do: 'eval',
      code: `() => {
        if (window.__novaStrike.audio.muted !== true) throw new Error('audio-surface: M key did not mute during play');
      }`,
    },

    // 6b. death → game over crossfades to the requiem (gameOver cue silent).
    { t: 5000, do: 'eval', code: '() => window.__novaStrike.combat.damagePlayer(200)' },
    {
      t: 6600,
      do: 'eval',
      code: `() => {
        const st = window.__novaStrike.audio.state();
        if (window.__novaStrike.game.state !== 'gameover') throw new Error('audio-surface: expected gameover');
        if (st.musicPlaying !== true || st.musicTrack !== 'gameOver')
          throw new Error('audio-surface: game-over music should be active');
      }`,
    },

    // 6c. restart brings the music flag back; end unmuted for the next script.
    { t: 7200, do: 'eval', code: '() => window.__novaStrike.audio.setMuted(false)' },
    { t: 7300, do: 'key', key: 'enter', down: true },
    { t: 7400, do: 'key', key: 'enter', down: false },
    {
      t: 8300,
      do: 'eval',
      code: `() => {
        const st = window.__novaStrike.audio.state();
        if (window.__novaStrike.game.state !== 'playing') throw new Error('audio-surface: expected playing after restart');
        if (st.musicPlaying !== true || st.musicTrack !== 1)
          throw new Error('audio-surface: wave 1 music should be active after restart');
        if (st.muted !== false) throw new Error('audio-surface: should end unmuted');
      }`,
    },
  ],

  asserts: [
    { id: 'no-errors', metric: 'errors', max: 0 },
    { id: 'restarted', metric: 'final', field: 'state', eq: 'playing' },
    { id: 'wave1', metric: 'final', field: 'wave', eq: 1 },
  ],
};
