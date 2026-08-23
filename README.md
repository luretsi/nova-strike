# Nova Strike

A 3D space shooter built with vanilla JS ES modules + three.js — no game engine.
Survive 10 waves of drones, fighters, charging heavies, and asteroid streams,
collect six power-ups, and unleash the nova. Neon/bloom presentation, HUD as a
DOM overlay, seeded deterministic gameplay.

**Status:** Phase 5 complete (2026-08-23) — all 10 waves, 6 power-ups, audio,
FX, and the performance pass are done; the production build is verified
playable. See [PROJECT_STATUS.md](PROJECT_STATUS.md) for the task board and
deferred non-blocking items.

## Run it

```sh
npm install
npm run dev        # dev server → http://localhost:5173
```

Production build (relative `base` — the `dist/` folder is playable from any
static host, or straight from `file://`):

```sh
npm run build      # → dist/  (copies public/ assets in)
npm run preview    # serve dist/ → http://localhost:4173
```

## Controls

| Input | Action |
|---|---|
| `WASD` / arrow keys | move |
| `Space` or left mouse button (hold) | fire |
| `M` | mute (persisted) |
| `Enter` | start / restart |

Power-ups (rapid, shield, repair, triple, orbs, nova) are collected in flight;
the nova clears the field. High score persists in `localStorage`.

## Project layout

- `index.html` + `src/main.js` — renderer, bloom pipeline, boot, rAF loop (rendering only)
- `src/game.js` — state machine (`menu → playing → gameover`)
- `src/tuning.js` — single source of truth for every gameplay constant
- `src/events.js` — `gameBus` (game-facing events)
- `src/rng.js` — seeded mulberry32 with per-decision-family streams
- `src/hud.js` — DOM overlay HUD (not WebGL)
- `src/perf.js` — DEV-gated performance surface (`window.__novaStrike.perf`, tree-shaken from `dist/`)
- `public/assets/` — runtime GLBs, textures, generated soundtrack, and SFX (copied into `dist/`)
- `art/models/` — MoGen `.mog` model sources
- `test/` — scripted test harness (`test/run.mjs`), one-off probes (`test/_*.mjs`)
- `docs/TESTING.md` — harness API, script format, bus events (authoritative)

## Testing

The game is real-time; QA is **scripted timelines** executed in the live page,
not interactive agent QA. See `docs/TESTING.md` for the full harness API.

```sh
npm run dev                          # must be running for the harness
node test/run.mjs <script> [more…]   # run test/scripts/<name>.js (fresh page each)
node test/compare-drops.mjs powerups-drops-a powerups-drops-b   # determinism check
```

Determinism: a script's `seed` seeds the gameplay RNG streams — same seed gives
the same *decisions* (assert on event sequences + decision payloads, never on
exact floats/timestamps).
