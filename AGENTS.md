# AGENTS.md — Nova Strike

3D space shooter: Vite + vanilla JS ES modules + three.js 0.185.1. No game engine.
Not a git repo. No lint/typecheck/test-framework scripts — verification is the
scripted test harness + a clean `npm run build`.

## Commands

- `npm run dev` — dev server on **:5173**. Must be running for the test harness; leave it alive between phases.
- `npm run build` — outputs `dist/` (relative `base`, works from `file://`).
- `node test/run.mjs <script> [more…]` — runs `test/scripts/<name>.js` against the dev server (fresh page per script). Needs local Chrome (`playwright-core`, `channel: 'chrome'`; override with `CHROME_PATH`). Artifacts → `test-runs/<name>/` (`result.json` + PNGs).
- `node test/compare-drops.mjs powerups-drops-a powerups-drops-b` — determinism check on two seeded runs.
- `test/_*.mjs` are one-off probes, not part of the suite.

## Testing (authoritative doc: `docs/TESTING.md`)

- The game is real-time; testing is **scripted timelines** executed in the live page via `window.__novaTest` — not interactive agent QA.
- Harness is **DEV-gated**: `window.__novaTest`/`window.__novaStrike` exist only in dev builds (tree-shaken from `dist/`). Verify: `grep "__novaTest\|__novaStrike" dist/` → nothing.
- **Determinism**: `seed` in a script seeds `src/rng.js` (per-decision-family streams: `spawnRng`, `dropRng`, `burstRng`). Same seed → same game *decisions*, but exact timestamps/coordinates drift (kill timing up to ~1 s; no fixed timestep by design). **Drop assertions compare event sequences + positions within the checker's 1.5 m per-axis tolerance (`test/compare-drops.mjs`); never assert exact floats/timestamps.**
- One script per fresh page load for reproducibility. For back-to-back runs in one page, start with `{ t: 0, do: 'eval', code: '() => window.__novaStrike.game.startGame()' }`.
- Debug handle in dev: `window.__novaStrike.{game, combat, player, projectiles, enemies, waves, powerups, hud, tuning}` — e.g. `waves.skipToWave(4)`, `combat.damagePlayer(50)`, `powerups.spawn('shield', {x,y,z})`.
- The game listens on **mouse button events, not pointer events** — harness/eval code must dispatch `mousedown`/`mouseup`.

## Architecture

- `index.html` → `src/main.js`: renderer, bloom pipeline, boot, rAF loop. Owns **rendering only**.
- `src/game.js` — state machine (`menu → playing → gameover`); decides what updates each frame.
- `src/tuning.js` — **single source of truth for every gameplay constant**. No gameplay number may be hardcoded elsewhere. Feel tweaks happen here, never in logic.
- `src/events.js` — `gameBus`, game-facing events (stateChange, waveStart, playerHit, drop, …). Add new events by emitting at the source; the harness logs them automatically.
- `src/rng.js` — seeded mulberry32. Gameplay decisions use the per-family streams; cosmetic randomness (spread jitter, starfield) lives on never-reseeded streams so it can't shift decisions.
- All models authored **forward = -Z**, centered at origin; `src/assets.js` loader normalizes scale/center.
- HUD is a DOM overlay (`src/hud.js`), not WebGL.
- `THREE.Clock` is deprecated in three 0.185 — `main.js` uses a manual `performance.now()` timer; dt clamped to 0.05 s.
- High score persists in `localStorage` under `novastrike.highscore`.

## 3D assets

- `.mog` sources live in `art/models/`; the game loads GLBs from `public/assets/models/` (textures in `public/assets/textures/`). `public/` is required — `vite build` only copies it into `dist/`, so runtime-fetched assets must live there (T5.3: the build was unplayable without it).
- Pipeline per model: edit `.mog` → `mogen check` (fix all diagnostics) → PBR textures via the hosted service (`python3 ~/.config/opencode/skills/mogen-remote-textures/scripts/remote_pbr.py <model.mog> --server http://192.168.10.90:8189`; token in `~/.zshrc`) → `mogen build` → `mogen thumbnail` (front + ¾) → **visually inspect PNGs** → copy `.glb` to `public/assets/models/`.
- A model must pass `mogen check` + thumbnail QA **before** it is used in the game.

## Docs

- `docs/TESTING.md` — harness API, script format, bus events (keep in sync when adding events/step types).
- `PROJECT_STATUS.md` — task board, decisions, QA notes, log. `IMPLEMENTATION_PLAN.md` — phase/task breakdown. `REQUIREMENTS.md` / `VISION.md` — spec.

## Gotchas

- Root-level `*.png` files, `test-runs/`, and `.playwright-mcp/` are QA evidence artifacts, not source.
- Don't kill the dev server on :5173 between work phases.
- `dist/` is a build artifact — never edit by hand.
