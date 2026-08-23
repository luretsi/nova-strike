// ============================================================================
// AUDIO — generated soundtrack/SFX + WebAudio fallbacks (FR-10 / TC-6)
// ----------------------------------------------------------------------------
// ACE-Step music and Stable Audio effects are decoded into AudioBuffers. The
// original synth catalogue remains as a no-network fallback. The module is a
// pure OBSERVER: it subscribes to gameBus events
// and settable hooks on projectiles/combat, and never emits gameBus events of
// its own — the harness event stream, gameplay logic, RNG streams and drop
// sequences are untouched (determinism safe by construction).
//
// AUTOPLAY POLICY: the AudioContext is created lazily and resumed on real user
// gestures (window keydown/mousedown). Harness-injected synthetic events are
// not trusted gestures, so in headless/test runs the context typically stays
// 'suspended' — play() then becomes a silent no-op: no scheduling, no node
// accumulation, no console errors, no unhandled promise rejections.
//
// SOUND CATALOGUE (specs live in TUNING.AUDIO — every number is there):
//   playerShot / enemyShot / enemyCharge  volley + enemy fire pews
//   chargeTelegraph                       heavy charge wind-up RISER (FR-4,
//                                         duration follows the telegraph)
//   enemyHit / explosion / bigExplosion   hit tick, kills
//   playerHit / playerDeath               thud+alarm, death boom
//   shieldHit / shieldBreak               metallic ping, crack
//   pickup (pitch per type) / nova        arpeggio, boom+riser
//   waveStart / waveComplete / uiStart / gameOver
//   music                                 menu, per-wave, and game-over tracks
//                                         with overlapping gain crossfades
//
// MUTING: M key (AUDIO.muteKey) toggles; persisted in localStorage under
// AUDIO.mutedKey. Muting ramps the master gain to 0 and stops new triggers.
//
// API:
//   createAudio({ projectiles?, combat?, hud? }) → audio
//   audio.update()      — retained no-op for the stable public surface
//   audio.setMuted(v)   — mute/unmute + persist (+ HUD mute chip & float label)
//   audio.toggleMute()  — the M-key path
//   audio.play(name, opt) — safe test hook (never throws): 'explosion',
//                           'pickup' with { type }, …
//   audio.state()       — { supported, ctxState, muted, musicPlaying, musicTrack }
//   audio.muted         — getter
// ============================================================================

import { TUNING } from './tuning.js';
import { gameBus } from './events.js';

const { AUDIO, ENEMIES } = TUNING;

const ENV_FLOOR = 0.0001; // exponential ramps need a non-zero floor (DSP, not gameplay)

function noop() {}

function loadMuted() {
  try {
    return localStorage.getItem(AUDIO.mutedKey) === '1';
  } catch {
    return false; // storage unavailable — session-only mute
  }
}

function saveMuted(v) {
  try {
    localStorage.setItem(AUDIO.mutedKey, v ? '1' : '0');
  } catch {
    /* unavailable — keep the in-memory value */
  }
}

export function createAudio({ projectiles, combat, hud } = {}) {
  let ctx = null;          // AudioContext — lazily created on first trigger/gesture
  let supported = true;    // false once WebAudio proved unavailable
  let master = null;       // master GainNode → destination
  let musicBus = null;     // music GainNode → master (fade/duck point)
  let noiseBuf = null;     // shared 1 s white-noise buffer
  let muted = loadMuted();
  const lastPlay = {};     // sfx name → ctx time of last trigger (cooldowns)
  const buffers = new Map();
  const pendingBuffers = new Map();
  let musicTrack = 'menu';
  let activeMusic = null;  // { key, path, source, gain }
  let standbyMusicPath = null;
  let musicRequest = 0;
  let musicPlaying = AUDIO.music.enabled;

  // -- Context management -----------------------------------------------------

  function ensureContext() {
    if (!AUDIO.enabled || !supported) return null;
    if (ctx) return ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (typeof AC !== 'function') {
      supported = false;
      return null;
    }
    try {
      ctx = new AC();
    } catch {
      supported = false; // e.g. too many contexts — stay silent forever
      return null;
    }
    master = ctx.createGain();
    master.gain.value = muted ? 0 : AUDIO.masterVolume;
    master.connect(ctx.destination);
    musicBus = ctx.createGain();
    musicBus.gain.value = 1;
    musicBus.connect(master);

    // Shared white noise (cosmetic — never touches the gameplay RNG streams).
    const len = Math.floor(ctx.sampleRate);
    noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    return ctx;
  }

  // Real user gestures (trusted events) resume a suspended context. Synthetic
  // harness events cannot — the pending promise resolves whenever activation
  // arrives, and the .catch keeps rejections out of the console.
  function onGesture() {
    const c = ensureContext();
    if (!c) return;
    const resumed = c.state === 'suspended' ? c.resume() : Promise.resolve();
    resumed.then(() => {
      for (const path of Object.values(AUDIO.files.sfx)) loadBuffer(path);
      transitionMusic(musicTrack);
    }).catch(noop);
  }
  window.addEventListener('keydown', onGesture);
  window.addEventListener('mousedown', onGesture);

  // -- Generated assets -------------------------------------------------------

  function loadBuffer(path) {
    if (!path || !ctx) return Promise.resolve(null);
    if (buffers.has(path)) return Promise.resolve(buffers.get(path));
    if (pendingBuffers.has(path)) return pendingBuffers.get(path);
    const pending = fetch(path)
      .then((response) => response.ok ? response.arrayBuffer() : Promise.reject(new Error('audio fetch failed')))
      .then((data) => ctx.decodeAudioData(data))
      .then((buffer) => {
        buffers.set(path, buffer);
        pendingBuffers.delete(path);
        return buffer;
      })
      .catch(() => {
        pendingBuffers.delete(path);
        return null;
      });
    pendingBuffers.set(path, pending);
    return pending;
  }

  function playSample(name, spec) {
    const path = AUDIO.files.sfx[name];
    if (!path || !Number.isFinite(spec.sampleGain)) return false;
    const buffer = buffers.get(path);
    if (!buffer) {
      loadBuffer(path);
      return false;
    }
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    source.buffer = buffer;
    gain.gain.value = spec.sampleGain;
    source.connect(gain);
    gain.connect(master);
    source.start();
    return true;
  }

  // -- Synth primitives ---------------------------------------------------------

  // Envelope: fast attack to `peak`, exponential decay to silence at t0+dur.
  function applyEnv(g, t0, peak, dur) {
    g.gain.setValueAtTime(ENV_FLOOR, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(peak, ENV_FLOOR * 2), t0 + AUDIO.attack);
    g.gain.exponentialRampToValueAtTime(ENV_FLOOR, t0 + dur);
  }

  // One oscillator voice: optional exponential freq sweep, optional lowpass.
  function tone(spec, t0, dest = master) {
    const o = ctx.createOscillator();
    o.type = spec.wave;
    const f0 = Math.max(spec.freq0, ENV_FLOOR);
    o.frequency.setValueAtTime(f0, t0);
    if (spec.freq1 !== undefined) {
      o.frequency.exponentialRampToValueAtTime(Math.max(spec.freq1, ENV_FLOOR), t0 + spec.dur);
    }
    let node = o;
    if (spec.filterFreq !== undefined) {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = spec.filterFreq;
      f.Q.value = spec.filterQ !== undefined ? spec.filterQ : 1;
      node.connect(f);
      node = f;
    }
    const g = ctx.createGain();
    applyEnv(g, t0, spec.gain, spec.dur);
    node.connect(g);
    g.connect(dest);
    o.start(t0);
    o.stop(t0 + spec.dur + 0.05);
    if (spec.detuneHz) { // detuned twin (metallic ping beat)
      const spec2 = Object.assign({}, spec, { freq0: spec.freq0 + spec.detuneHz });
      if (spec.freq1 !== undefined) spec2.freq1 = spec.freq1 + spec.detuneHz;
      const o2 = ctx.createOscillator();
      o2.type = spec.wave;
      o2.frequency.setValueAtTime(spec2.freq0, t0);
      if (spec2.freq1 !== undefined) {
        o2.frequency.exponentialRampToValueAtTime(spec2.freq1, t0 + spec.dur);
      }
      const g2 = ctx.createGain();
      applyEnv(g2, t0, spec.gain, spec.dur);
      o2.connect(g2);
      g2.connect(dest);
      o2.start(t0);
      o2.stop(t0 + spec.dur + 0.05);
    }
  }

  // Filtered white-noise burst with optional filter sweep.
  function noiseHit(spec, t0, dest = master) {
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = spec.filter;
    f.frequency.setValueAtTime(Math.max(spec.freq0, ENV_FLOOR), t0);
    if (spec.freq1 !== undefined) {
      f.frequency.exponentialRampToValueAtTime(Math.max(spec.freq1, ENV_FLOOR), t0 + spec.dur);
    }
    f.Q.value = spec.q !== undefined ? spec.q : 0.8;
    const g = ctx.createGain();
    applyEnv(g, t0, spec.gain, spec.dur);
    src.connect(f);
    f.connect(g);
    g.connect(dest);
    src.start(t0);
    src.stop(t0 + spec.dur + 0.05);
  }

  // Rising SWELL voice (chargeTelegraph, T5.0 / FR-4): the inverse of the
  // decay envelope above — gain grows floor→peak ACROSS the whole wind-up so
  // the tone reads as "winding up", peaking exactly when the shot releases.
  // Frequency (and, for tones, an optional resonant lowpass) sweep up
  // alongside. A short `release` tail after the peak fades what's ringing
  // when the descending `enemyCharge` release sweep takes over.
  function swellGain(t0, dur, peak, release) {
    const g = ctx.createGain();
    g.gain.setValueAtTime(ENV_FLOOR, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(peak, ENV_FLOOR * 2), t0 + dur);
    g.gain.exponentialRampToValueAtTime(ENV_FLOOR, t0 + dur + release);
    return g;
  }

  function swellTone(spec, t0, dur, release, dest = master) {
    const o = ctx.createOscillator();
    o.type = spec.wave;
    o.frequency.setValueAtTime(Math.max(spec.freq0, ENV_FLOOR), t0);
    o.frequency.exponentialRampToValueAtTime(Math.max(spec.freq1, ENV_FLOOR), t0 + dur);
    let node = o;
    if (spec.filterFreq0 !== undefined) {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.setValueAtTime(Math.max(spec.filterFreq0, ENV_FLOOR), t0);
      f.frequency.exponentialRampToValueAtTime(Math.max(spec.filterFreq1, ENV_FLOOR), t0 + dur);
      f.Q.value = spec.filterQ !== undefined ? spec.filterQ : 1;
      node.connect(f);
      node = f;
    }
    const g = swellGain(t0, dur, spec.gain, release);
    node.connect(g);
    g.connect(dest);
    o.start(t0);
    o.stop(t0 + dur + release + 0.05);
    if (spec.detuneHz) { // detuned twin — mechanical beat under the whine
      const o2 = ctx.createOscillator();
      o2.type = spec.wave;
      o2.frequency.setValueAtTime(Math.max(spec.freq0 + spec.detuneHz, ENV_FLOOR), t0);
      o2.frequency.exponentialRampToValueAtTime(Math.max(spec.freq1 + spec.detuneHz, ENV_FLOOR), t0 + dur);
      const g2 = swellGain(t0, dur, spec.gain, release);
      o2.connect(g2);
      g2.connect(dest);
      o2.start(t0);
      o2.stop(t0 + dur + release + 0.05);
    }
  }

  function swellNoise(spec, t0, dur, release, dest = master) {
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = spec.filter;
    f.frequency.setValueAtTime(Math.max(spec.freq0, ENV_FLOOR), t0);
    f.frequency.exponentialRampToValueAtTime(Math.max(spec.freq1, ENV_FLOOR), t0 + dur);
    f.Q.value = spec.q !== undefined ? spec.q : 0.8;
    const g = swellGain(t0, dur, spec.gain, release);
    src.connect(f);
    f.connect(g);
    g.connect(dest);
    src.start(t0);
    src.stop(t0 + dur + release + 0.05);
  }

  // -- SFX builders (compose the tuning layers) ---------------------------------

  const BUILDERS = {
    playerShot: (s, t) => tone(s, t),
    enemyShot: (s, t) => tone(s, t),
    enemyCharge: (s, t) => tone(s, t),
    chargeTelegraph: (s, t, opt) => {
      // Wind-up length follows the live telegraph duration (feel tweaks to
      // ENEMIES.heavy.charge.telegraph are picked up automatically); the
      // spec's own `dur` is the fallback for direct play() calls.
      const dur = opt && opt.dur !== undefined ? opt.dur : s.dur;
      swellTone(s.growl, t, dur, s.release);
      swellTone(s.whine, t, dur, s.release);
      swellNoise(s.hiss, t, dur, s.release);
    },
    enemyHit: (s, t) => {
      tone(s.blip, t);
      noiseHit(s.tick, t);
    },
    explosion: (s, t) => {
      noiseHit(s.noise, t);
      tone(s.thump, t);
    },
    bigExplosion: (s, t) => {
      noiseHit(s.noise, t);
      tone(s.thump, t);
    },
    playerDeath: (s, t) => {
      noiseHit(s.noise, t);
      tone(s.thump, t);
      tone(s.tail, t);
    },
    playerHit: (s, t) => {
      tone(s.thump, t);
      const n = s.alarm.count !== undefined ? s.alarm.count : 1;
      for (let i = 0; i < n; i++) tone(s.alarm, t + i * s.alarm.spacing);
    },
    shieldHit: (s, t) => {
      tone(s.ping, t);
      noiseHit(s.sparkle, t);
    },
    shieldBreak: (s, t) => {
      noiseHit(s.crack, t);
      tone(s.drop, t);
    },
    pickup: (s, t, opt) => {
      const base = opt && s.base[opt.type] !== undefined ? s.base[opt.type] : s.baseDefault;
      for (let i = 0; i < s.semitones.length; i++) {
        const f = base * Math.pow(2, s.semitones[i] / 12);
        tone({ wave: s.wave, freq0: f, gain: s.gain, dur: s.dur }, t + i * s.spacing);
      }
    },
    nova: (s, t) => {
      tone(s.riser, t);
      noiseHit(s.noise, t + s.riser.dur);
      tone(s.thump, t + s.riser.dur);
    },
    waveStart: (s, t) => tone(s, t),
    waveComplete: (s, t) => {
      for (let i = 0; i < s.notes.length; i++) {
        tone({ wave: s.wave, freq0: s.notes[i], gain: s.gain, dur: s.dur }, t + i * s.spacing);
      }
    },
    uiStart: (s, t) => tone(s, t),
    gameOver: (s, t) => {
      for (let i = 0; i < s.notes.length; i++) {
        tone({ wave: s.wave, freq0: s.notes[i], gain: s.gain, dur: s.dur }, t + i * s.spacing);
      }
    },
  };

  // Central trigger: context gate → mute gate → per-SFX cooldown → build.
  // Never throws (safe for the DEV handle / eval steps).
  function play(name, opt) {
    try {
      if (muted) return false;
      const c = ensureContext();
      if (!c || c.state !== 'running') return false;
      const spec = AUDIO.sfx[name];
      if (!spec) return false;
      const builder = BUILDERS[name];
      if (!builder) return false;
      const now = ctx.currentTime;
      const cd = spec.cooldown !== undefined ? spec.cooldown : 0;
      if (cd > 0 && lastPlay[name] !== undefined && now - lastPlay[name] < cd) return false;
      lastPlay[name] = now;
      if (!playSample(name, spec)) builder(spec, now + 0.001, opt);
      return true;
    } catch {
      return false; // a broken spec/audio graph must never break the game
    }
  }

  // -- Soundtrack crossfades --------------------------------------------------

  function update() {}

  async function transitionMusic(key) {
    musicTrack = key;
    musicPlaying = !!key && AUDIO.music.enabled;
    if (!musicPlaying || !ctx || ctx.state !== 'running') return;
    if (activeMusic && activeMusic.key === key) return;
    const request = ++musicRequest;
    const path = key === 'menu'
      ? AUDIO.files.music.menu
      : key === 'gameOver'
        ? AUDIO.files.music.gameOver
        : AUDIO.files.music.waves[key - 1];
    const buffer = await loadBuffer(path);
    if (!buffer || request !== musicRequest || musicTrack !== key || ctx.state !== 'running') return;

    try {
      const now = ctx.currentTime;
      const fade = AUDIO.music.crossfade;
      const source = ctx.createBufferSource();
      const gain = ctx.createGain();
      source.buffer = buffer;
      source.loop = true;
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(AUDIO.music.gain, now + fade);
      source.connect(gain);
      gain.connect(musicBus);
      source.start(now);

      const outgoing = activeMusic;
      activeMusic = { key, path, source, gain };
      if (outgoing) {
        outgoing.gain.gain.cancelScheduledValues(now);
        outgoing.gain.gain.setValueAtTime(outgoing.gain.gain.value, now);
        outgoing.gain.gain.linearRampToValueAtTime(0, now + fade);
        outgoing.source.onended = () => {
          if (activeMusic.path !== outgoing.path && standbyMusicPath !== outgoing.path) {
            buffers.delete(outgoing.path);
          }
        };
        outgoing.source.stop(now + fade + AUDIO.music.stopPadding);
      }

      const next = typeof key === 'number'
        ? AUDIO.files.music.waves[key]
        : AUDIO.files.music.waves[0];
      const previousStandby = standbyMusicPath;
      standbyMusicPath = next || null;
      if (previousStandby && previousStandby !== path && previousStandby !== standbyMusicPath) {
        buffers.delete(previousStandby);
      }
      if (standbyMusicPath) {
        const standby = standbyMusicPath;
        loadBuffer(standby).then(() => {
          if (standbyMusicPath !== standby && activeMusic.path !== standby) buffers.delete(standby);
        });
      }
    } catch {
      // Keep the outgoing track alive if graph construction fails.
    }
  }

  // -- Mute --------------------------------------------------------------------

  function setMuted(v) {
    muted = !!v;
    saveMuted(muted);
    if (ctx && master) {
      master.gain.setTargetAtTime(muted ? 0 : AUDIO.masterVolume, ctx.currentTime, 0.02);
    }
    if (hud) {
      hud.setMuted(muted); // persistent HUD chip (T4.5)
      hud.floatLabel(muted ? 'SOUND OFF' : 'SOUND ON', muted ? '#ffb443' : '#dfeaff');
    }
    return muted;
  }

  function toggleMute() {
    return setMuted(!muted);
  }

  window.addEventListener('keydown', (e) => {
    if (e.code === AUDIO.muteKey && !e.repeat) {
      onGesture(); // real keypress — safe moment to create/resume the context
      toggleMute();
    }
  });

  // -- Event wiring (observer only — no gameBus emissions) -----------------------

  gameBus.on('stateChange', ({ to }) => {
    if (to === 'playing') {
      play('uiStart');
      transitionMusic(1);
    } else if (to === 'gameover') {
      transitionMusic('gameOver');
      play('gameOver');
    }
  });
  gameBus.on('waveStart', ({ n }) => {
    transitionMusic(n);
    play('waveStart');
  });
  gameBus.on('waveComplete', () => play('waveComplete'));
  gameBus.on('enemyKilled', ({ type }) => play(type === 'heavy' ? 'bigExplosion' : 'explosion'));
  gameBus.on('playerHit', () => play('playerHit'));
  gameBus.on('playerDeath', () => play('playerDeath'));
  gameBus.on('shieldHit', () => play('shieldHit'));
  gameBus.on('shieldBroken', () => play('shieldBreak'));
  gameBus.on('powerupPicked', ({ type }) => play('pickup', { type }));
  gameBus.on('novaFired', () => play('nova'));
  // FR-4 (T5.0): the heavy's charge wind-up announces itself with a rising
  // tone for exactly as long as the glow lasts (ENEMIES.heavy.charge.telegraph).
  gameBus.on('enemyChargeTelegraph', () =>
    play('chargeTelegraph', { dur: ENEMIES.heavy.charge.telegraph }));

  // Shot sounds use settable hooks instead of bus events: player volleys fire
  // ~6×/s and enemy shots burst — as bus events they would bloat the harness
  // event log and every result.json by megabytes.
  if (projectiles) {
    projectiles.onPlayerVolley = () => play('playerShot');
    projectiles.onEnemyShot = (kind) => play(kind === 'enemy-charge' ? 'enemyCharge' : 'enemyShot');
  }
  // Non-fatal enemy hits: combat's PRIVATE emitter (invisible to the harness,
  // which only logs gameBus).
  if (combat) combat.on('enemyHit', () => play('enemyHit'));

  function state() {
    return {
      supported,
      ctxState: ctx ? ctx.state : 'none',
      muted,
      musicPlaying,
      musicTrack,
    };
  }

  return {
    update,
    play,
    setMuted,
    toggleMute,
    state,
    get muted() { return muted; },
  };
}
