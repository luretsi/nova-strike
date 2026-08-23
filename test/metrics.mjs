// ============================================================================
// test/metrics.mjs — derived playfeel metrics for NovaTest runs
// ----------------------------------------------------------------------------
// Pure functions over a run's trace/events/final (plus one page-side pixel
// pass for contrast). test/run.mjs computes these after every run and stores
// them in result.json under `metrics`. All expected ranges derive from
// src/tuning.js (imported directly — no mirrored constants).
//
// Trace samples carry `ft` (actual performance.now() ms). Speeds are computed
// from ft deltas so they are frame-true; the nominal `t` is only the boundary
// label. (At 50 ms intervals a ±1 frame dt error would skew speeds ~30%.)
//
// Expected speed ranges (per wave n, mul = WAVES[n-1].speedMul):
//   drone    z = speed·mul, X = sine weave (peak amp·2π·freq, unscaled) +
//            homing drift of the weave base → lo = 0.85·z, hi = hypot(z, weave+20)
//   fighter  z = speed·mul (approach) / exitSpeed·mul (breakaway), X strafe
//            peak = strafe.speed (unscaled) + strafe-center tracking →
//            lo = 0, hi = (exitSpeed+strafe)·mul + 10
//   heavy    z = speed·mul → lo = 0.85·z, hi = 1.15·z
//   asteroid z = rand(speedMin,speedMax)·mul (per-asteroid) + lateral drift →
//            lo = 0.85·speedMin·mul, hi = 1.1·(speedMax·mul + drift)
// A `speed` assert passes when p50 ≥ 0.5·lo and p95 ≤ 1.1·hi — transient
// catch-up spikes (strafe-center re-target, dt bias on the weave) don't fail
// the run, sustained 2× speeds do.
// ============================================================================

import { TUNING } from '../src/tuning.js';

const TAU = Math.PI * 2;
const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;

// --- Expected speed ranges ----------------------------------------------------

export function expectedSpeedRange(type, wave) {
  const mul = (TUNING.WAVES[wave - 1] || TUNING.WAVES[0]).speedMul;
  const E = TUNING.ENEMIES;
  switch (type) {
    case 'drone': {
      const z = E.drone.speed * mul;
      const weavePeak = E.drone.weave.amplitude * TAU * E.drone.weave.frequency;
      return [z * 0.85, Math.hypot(z, weavePeak + 20)];
    }
    case 'fighter':
      return [0, (E.fighter.approach.exitSpeed + E.fighter.strafe.speed) * mul + 10];
    case 'heavy': {
      const z = E.heavy.speed * mul;
      return [z * 0.85, z * 1.15];
    }
    case 'asteroid':
      return [
        E.asteroid.speedMin * mul * 0.85,
        (E.asteroid.speedMax * mul + E.asteroid.lateralDrift) * 1.1,
      ];
    default:
      return null;
  }
}

// --- Speeds -------------------------------------------------------------------

export function computeSpeeds(trace) {
  const byKey = new Map(); // `${wave}|${type}` → [speeds]
  for (let i = 1; i < trace.length; i++) {
    const a = trace[i - 1];
    const b = trace[i];
    const dt = a.ft !== undefined && b.ft !== undefined ? (b.ft - a.ft) / 1000 : (b.t - a.t) / 1000;
    if (dt < 0.004 || dt > 0.5) continue; // same-frame sample / gap
    if (a.state !== 'playing' || b.state !== 'playing') continue;
    if (a.wave.n !== b.wave.n) continue; // don't straddle wave boundaries
    const aPos = new Map(a.enemies.map((e) => [e.id, e]));
    for (const e of b.enemies) {
      const p = aPos.get(e.id);
      if (!p) continue;
      const d = Math.hypot(e.x - p.x, e.y - p.y, e.z - p.z);
      const key = `${b.wave.n}|${e.type}`;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(d / dt);
    }
  }
  const out = {};
  for (const [key, arr] of byKey) {
    const [waveStr, type] = key.split('|');
    const wave = Number(waveStr);
    const sorted = [...arr].sort((x, y) => x - y);
    const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
    const expected = expectedSpeedRange(type, wave) || [0, Infinity];
    const [lo, hi] = expected;
    out[key] = {
      type,
      wave,
      n: arr.length,
      min: r1(sorted[0]),
      p50: r1(q(0.5)),
      p95: r1(q(0.95)),
      max: r1(sorted[sorted.length - 1]),
      expected: [r1(lo), r1(hi)],
      anomalies: {
        below: sorted.filter((v) => v < lo * 0.5).length,
        above: sorted.filter((v) => v > hi * 1.5).length,
        fast: sorted.filter((v) => v > hi * 1.3).length, // informational
      },
    };
  }
  return out;
}

// --- Frustum projection (pinhole, matches the game's PerspectiveCamera) --------

export function projectToScreen(cam, x, y, z, W, H) {
  const tanV = Math.tan(((TUNING.CAMERA.fov / 2) * Math.PI) / 180);
  const tanH = tanV * (W / H);
  const px = x - cam.x, py = y - cam.y, pz = z - cam.z;
  const w = px * cam.dx + py * cam.dy + pz * cam.dz; // depth along view dir
  if (w < 0.5) return null; // behind the camera
  // Camera basis: right = norm(cross(dir, worldUp)), up = cross(right, dir)
  let rx = -cam.dz, ry = 0, rz = cam.dx;
  const rl = Math.hypot(rx, ry, rz);
  if (rl < 1e-4) return null; // looking straight up — degenerate
  rx /= rl; ry /= rl; rz /= rl;
  const ux = ry * cam.dz - rz * cam.dy;
  const uy = rz * cam.dx - rx * cam.dz;
  const uz = rx * cam.dy - ry * cam.dx;
  const u = (px * rx + py * ry + pz * rz) / w;
  const v = (px * ux + py * uy + pz * uz) / w;
  if (Math.abs(u) > tanH || Math.abs(v) > tanV) return null;
  return {
    px: (0.5 + u / (2 * tanH)) * W,
    py: (0.5 - v / (2 * tanV)) * H,
    depth: w,
  };
}

export function computeFrustum(trace, W, H) {
  const perSample = [];
  let onScreen = 0;
  let total = 0;
  const byType = {};
  for (const s of trace) {
    if (!s.cam || s.state !== 'playing') continue;
    let nOn = 0;
    const types = {};
    for (const e of s.enemies) {
      if (projectToScreen(s.cam, e.x, e.y, e.z, W, H)) {
        nOn++;
        types[e.type] = (types[e.type] || 0) + 1;
      }
    }
    perSample.push({ t: s.t, total: s.enemies.length, onScreen: nOn });
    onScreen += nOn;
    total += s.enemies.length;
    for (const [k, v] of Object.entries(types)) byType[k] = (byType[k] || 0) + v;
  }
  const n = perSample.length || 1;
  return {
    W,
    H,
    samples: perSample.length,
    avgTotal: r2(total / n),
    avgOnScreen: r2(onScreen / n),
    onScreenPct: total ? r1((100 * onScreen) / total) : 0,
    onScreenByType: byType,
    perSample,
  };
}

// --- Difficulty -----------------------------------------------------------------

export function nearestSample(trace, t) {
  let best = null;
  let bd = Infinity;
  for (const s of trace) {
    const d = Math.abs(s.t - t);
    if (d < bd) { bd = d; best = s; }
  }
  return best;
}

export function computeDifficulty(trace, events, duration) {
  const hits = events.filter((e) => e.type === 'playerHit');
  const death = events.find((e) => e.type === 'playerDeath');
  const kills = events.filter((e) => e.type === 'enemyKilled').length;
  const maxWave = trace.reduce((m, s) => Math.max(m, s.wave.n), 0);
  const hullAt = (t) => {
    const s = nearestSample(trace, t);
    return s ? s.player.hull : null;
  };
  return {
    firstHitAt: hits.length ? hits[0].t : null,
    deathAt: death ? death.t : null,
    ttd: death ? death.t : duration,
    survived: !death,
    hits: hits.length,
    damage: r1(hits.reduce((a, h) => a + (h.data.dmg || 0), 0)),
    kills,
    maxWave,
    hullAt: { 10000: hullAt(10000), 30000: hullAt(30000), 60000: hullAt(60000) },
  };
}

// --- Contrast (page-side pixel pass) ---------------------------------------------
// For each screenshot the runner projects the on-screen objects from the
// nearest trace sample, then this crops a 120×120 px box around each and
// measures luminance contrast against a background ring. `page` is a
// Playwright page (duck-typed).

export async function measureContrast(page, pngBase64, targets, W, H) {
  return page.evaluate(
    async ({ b64, targets, W, H }) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + b64;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, W, H);
      const full = ctx.getImageData(0, 0, W, H).data;
      const lum = (i) => 0.2126 * full[i] + 0.7152 * full[i + 1] + 0.0722 * full[i + 2];
      const rr2 = (v) => Math.round(v * 100) / 100; // r2 is module scope — unavailable in-page
      const R = 60; // crop half-size (px)
      const out = [];
      for (const t of targets) {
        const x0 = Math.max(0, Math.round(t.px - R));
        const x1 = Math.min(W, Math.round(t.px + R));
        const y0 = Math.max(0, Math.round(t.py - R));
        const y1 = Math.min(H, Math.round(t.py + R));
        let sum = 0, max = 0, bright = 0, n = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const l = lum((y * W + x) * 4);
            sum += l;
            if (l > max) max = l;
            if (l > 140) bright++;
            n++;
          }
        }
        const mean = sum / Math.max(1, n);
        let bg = 0, bn = 0;
        for (const [bx, by] of [[t.px - 2 * R, t.py], [t.px + 2 * R, t.py], [t.px, t.py - 2 * R], [t.px, t.py + 2 * R]]) {
          const ix = Math.round(bx), iy = Math.round(by);
          if (ix < 0 || iy < 0 || ix >= W || iy >= H) continue;
          bg += lum((iy * W + ix) * 4);
          bn++;
        }
        const bgMean = bn ? bg / bn : 0;
        out.push({
          label: t.label,
          type: t.type,
          px: Math.round(t.px),
          py: Math.round(t.py),
          depth: Math.round(t.depth),
          mean: Math.round(mean),
          max: Math.round(max),
          bg: Math.round(bgMean),
          contrast: rr2(Math.max(0, (max - bgMean) / 255)),
          brightFrac: rr2(bright / Math.max(1, n)),
        });
      }
      return out;
    },
    { b64: pngBase64, targets, W, H },
  );
}

export function aggregateContrast(perShot) {
  const byType = {};
  for (const shot of perShot) {
    for (const t of shot.targets) {
      if (!byType[t.type]) byType[t.type] = [];
      byType[t.type].push(t);
    }
  }
  const out = {};
  for (const [type, arr] of Object.entries(byType)) {
    const c = arr.map((t) => t.contrast).sort((a, b) => a - b);
    const b = arr.map((t) => t.brightFrac).sort((a, b) => a - b);
    out[type] = {
      n: arr.length,
      contrastMin: c[0],
      contrastMedian: c[Math.floor(c.length / 2)],
      contrastMax: c[c.length - 1],
      brightFracMedian: b[Math.floor(b.length / 2)],
    };
  }
  return out;
}

// --- trace.log parsing (for one-off probes) ---------------------------------------

const TYPE_INITIALS = { d: 'drone', f: 'fighter', h: 'heavy', a: 'asteroid' };
const UNIT_RE = /^([dfha])(\d+)\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(\d+(?:\.\d+)?)\)$/;
const SHOT_RE = /^([PE])\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/;

export function parseTraceLog(text) {
  const trace = [];
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const s = { enemies: [], shots: { player: [], enemy: [], beams: 0 } };
    for (const tok of line.split(' ')) {
      const m = tok.match(
        /^(t|ft|state|wave|hull|score|kills|player|cam|shots)=(.*)$/,
      );
      if (m) {
        const [k, v] = m;
        if (k === 'player' || k === 'cam') {
          const nums = v.replace(/[()]/g, '').split('->').map((part) => part.split(',').map(Number));
          if (k === 'player') s.player = { x: nums[0][0], y: nums[0][1], z: nums[0][2] };
          else s.cam = { x: nums[0][0], y: nums[0][1], z: nums[0][2], dx: nums[1][0], dy: nums[1][1], dz: nums[1][2] };
        } else if (k === 'shots') {
          const [p, e] = v.split('/').map(Number);
          s.shots.player.length = 0; // positions filled by unit tokens below
          s.shots.enemy.length = 0;
          s.shots = { player: [], enemy: [], beams: 0, counts: { player: p, enemy: e } };
        } else if (k === 'state') s.state = v;
        else s[k] = Number(v);
        continue;
      }
      if (tok.startsWith('|')) continue;
      const u = tok.match(UNIT_RE);
      if (u) {
        s.enemies.push({
          type: TYPE_INITIALS[u[1]], id: Number(u[2]),
          x: Number(u[3]), y: Number(u[4]), z: Number(u[5]), hp: Number(u[6]),
        });
        continue;
      }
      const sh = tok.match(SHOT_RE);
      if (sh) {
        s.shots[sh[1] === 'P' ? 'player' : 'enemy'].push({
          x: Number(sh[2]), y: Number(sh[3]), z: Number(sh[4]),
        });
      }
    }
    if (s.t === undefined) continue;
    if (typeof s.wave === 'number') s.wave = { n: s.wave }; // match the live trace shape
    trace.push(s);
  }
  return trace;
}

// --- Asserts ------------------------------------------------------------------------
// A script may declare `asserts: [{ id, metric, … }]`. Each is evaluated
// against { errors, metrics, trace, events, final, duration } after the run:
//   errors:   { max }                       → errors.length ≤ max
//   speed:    { wave, type }                → p50 ≥ 0.5·lo && p95 ≤ 1.1·hi (expected range)
//   contrast: { type, min }                 → median contrast ≥ min
//   hull:     { at, min }                   → hull of nearest sample to `at` ≥ min
//   ttd:      { survived?: bool, min?, max? }→ death timing vs the run window
//   final:    { field, min?/max?/eq? }      → final snapshot field check
//   event:    { type, min?/max?, payload?, numberFields?, minGapMs? }
//              → bus-event counting/shape guard. Counts events of `type`
//              (default min 1 when neither bound is given); `payload` is a
//              subset match (every key must strictly equal the event data's
//              key); `numberFields` lists payload keys that must be finite
//              numbers (shape check, tolerant of coordinate drift);
//              `minGapMs` fails if any two consecutive events of this type
//              are closer together (duplicate-emission guard).

export function evaluateAsserts(asserts, ctx) {
  const out = [];
  for (const a of asserts || []) {
    let pass = false;
    let detail = '';
    switch (a.metric) {
      case 'errors': {
        const max = a.max ?? 0;
        pass = ctx.errors.length <= max;
        detail = `${ctx.errors.length} errors (max ${max})`;
        break;
      }
      case 'speed': {
        const m = ctx.metrics.speeds[`${a.wave}|${a.type}`];
        if (!m) {
          detail = 'no samples for wave ' + a.wave + ' ' + a.type;
          break;
        }
        const [lo, hi] = m.expected;
        pass = m.p50 >= lo * 0.5 && m.p95 <= hi * 1.1;
        detail = `p50=${m.p50} p95=${m.p95} max=${m.max} expected=${m.expected[0]}–${m.expected[1]}`;
        break;
      }
      case 'contrast': {
        const m = (ctx.metrics.contrast.byType || ctx.metrics.contrast || {})[a.type];
        if (!m) {
          detail = `no measurements for ${a.type}`;
          break;
        }
        pass = m.contrastMedian >= a.min;
        detail = `median ${m.contrastMedian} (min ${a.min}) over ${m.n} measurements`;
        break;
      }
      case 'hull': {
        const s = nearestSample(ctx.trace, a.at);
        if (!s) {
          detail = 'no trace samples';
          break;
        }
        pass = s.player.hull >= a.min;
        detail = `hull ${s.player.hull} at t=${s.t} (min ${a.min})`;
        break;
      }
      case 'ttd': {
        const d = ctx.metrics.difficulty;
        const inWindow = (a.min === undefined || d.ttd >= a.min) && (a.max === undefined || d.ttd <= a.max);
        if (a.survived === true) {
          pass = d.survived;
          detail = d.survived ? `survived the full ${ctx.duration}ms` : `died at ${d.deathAt}ms`;
        } else {
          pass = !d.survived && inWindow;
          detail = d.survived
            ? `survived the full ${ctx.duration}ms (expected death)`
            : `died at ${d.ttd}ms` + (a.min !== undefined || a.max !== undefined ? ` (window ${a.min ?? 0}–${a.max ?? ctx.duration})` : '');
        }
        break;
      }
      case 'final': {
        const v = ctx.final[a.field];
        if (a.eq !== undefined) pass = v === a.eq;
        else pass = (a.min === undefined || v >= a.min) && (a.max === undefined || v <= a.max);
        detail = `${a.field}=${JSON.stringify(v)}`;
        break;
      }
      case 'event': {
        const evts = ctx.events.filter((e) => e.type === a.type);
        const min = a.min ?? (a.max !== undefined ? 0 : 1);
        const max = a.max ?? Infinity;
        pass = evts.length >= min && evts.length <= max;
        const bits = [`${evts.length}× ${a.type} (allowed ${min}${max === Infinity ? '+' : `–${max}`})`];
        if (pass && a.payload) {
          for (const e of evts) {
            for (const [k, v] of Object.entries(a.payload)) {
              if (e.data[k] !== v) {
                pass = false;
                bits.push(`payload.${k}=${JSON.stringify(e.data[k])} ≠ ${JSON.stringify(v)} @${e.t}ms`);
              }
            }
          }
          if (pass) bits.push(`payload ${JSON.stringify(a.payload)} ⊂ all`);
        }
        if (pass && a.numberFields) {
          for (const e of evts) {
            for (const k of a.numberFields) {
              if (typeof e.data[k] !== 'number' || !Number.isFinite(e.data[k])) {
                pass = false;
                bits.push(`payload.${k} not a finite number @${e.t}ms`);
              }
            }
          }
          if (pass) bits.push(`numeric [${a.numberFields.join(',')}] ok`);
        }
        if (pass && a.minGapMs !== undefined && evts.length >= 2) {
          for (let i = 1; i < evts.length; i++) {
            const gap = evts[i].t - evts[i - 1].t;
            if (gap < a.minGapMs) {
              pass = false;
              bits.push(`gap ${gap}ms < ${a.minGapMs}ms between @${evts[i - 1].t}ms and @${evts[i].t}ms`);
            }
          }
          if (pass) {
            const gaps = evts.slice(1).map((e, i) => e.t - evts[i].t);
            bits.push(`min gap ${Math.min(...gaps)}ms ≥ ${a.minGapMs}ms`);
          }
        }
        detail = bits.join(' · ');
        break;
      }
      default:
        detail = `unknown metric "${a.metric}"`;
    }
    out.push({ id: a.id || a.metric, pass, detail });
  }
  return out;
}
