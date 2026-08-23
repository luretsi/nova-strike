// ============================================================================
// MAIN — renderer, scene, bloom pipeline, boot + game loop (T0.1/T0.3, updated T2.7)
// ----------------------------------------------------------------------------
// Preloads all models (T1.7), builds every gameplay system (player, projectiles,
// enemies, waves, combat), then hands the frame to the state machine (game.js):
// menu → playing → gameover → instant restart. This file owns rendering only —
// WHAT updates each frame is decided by game.update (src/game.js).
//
// Gameplay numbers live in src/tuning.js; so do the atmosphere constants
// (TUNING.ATMOSPHERE — background/fog/bloom/starfield/nebula, T4.6). The
// remaining literals here are renderer setup (tone-mapping, far plane), not
// gameplay or look tuning.
// ============================================================================

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { createStarfield } from './starfield.js';
import { createNebula } from './nebula.js';
import { TUNING } from './tuning.js';
import { loadAllModels } from './assets.js';
import { createPlayer } from './player.js';
import { createProjectiles } from './projectiles.js';
import { createEnemies } from './enemies.js';
import { createWaves } from './waves.js';
import { createCombat } from './combat.js';
import { createPowerups } from './powerups.js';
import { createHud } from './hud.js';
import { createGame } from './game.js';
import { createScreenShake } from './shake.js';
import { createFx } from './fx.js';
import { createAudio } from './audio.js';
import { gameBus } from './events.js';
import { initInput } from './input.js';
import { initHarness } from './test-harness.js';
import { createPerf } from './perf.js';

// --- Renderer ---------------------------------------------------------------
// antialias: false is deliberate (T5.2): everything renders through the
// EffectComposer into un-MSAA'd render targets — the default framebuffer only
// ever receives the OutputPass's screen-aligned blit quad, which MSAA cannot
// improve. `true` allocated a multisampled backbuffer for zero visual gain.
// maxPixelRatio clamps Retina DPR (TUNING.RENDER): pixel cost of the bloom
// chain scales with the square of the drawing buffer.
const renderer = new THREE.WebGLRenderer({ antialias: false });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, TUNING.RENDER.maxPixelRatio));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
document.body.appendChild(renderer.domElement);

// DEV-only scripted test harness (window.__novaTest). The ternary on
// import.meta.env.DEV is replaced with `false` in production builds, so the
// call — and with it the entire test-harness module — is tree-shaken out of
// dist/ (verify: grep __novaTest dist/ → nothing).
const harness = import.meta.env.DEV ? initHarness({ renderer }) : null;

// --- Scene & camera ----------------------------------------------------------

const scene = new THREE.Scene();
scene.background = new THREE.Color(TUNING.ATMOSPHERE.background); // deep space black/indigo

const camera = new THREE.PerspectiveCamera(
  TUNING.CAMERA.fov,
  window.innerWidth / window.innerHeight,
  0.1,
  1500,
);
// Initial pose ≈ the chase pose so the transition when the player spawns is
// invisible (the player re-snaps it on first update anyway).
camera.position.set(TUNING.CAMERA.chase.x, TUNING.CAMERA.chase.y, TUNING.CAMERA.chase.z);
camera.lookAt(TUNING.CAMERA.lookAhead.x, TUNING.CAMERA.lookAhead.y, TUNING.CAMERA.lookAhead.z);

// Subtle fog for depth on geometry (stars + nebulae ignore it by design)
scene.fog = new THREE.FogExp2(TUNING.ATMOSPHERE.background, TUNING.ATMOSPHERE.fog.density);

// --- Backdrop: star field (T0.2) + nebula sheets (T4.6) ------------------------

const starfield = createStarfield(scene, camera);
const nebula = createNebula(scene, camera);
const shake = createScreenShake(camera);
const fx = createFx(scene);

// --- Bloom pipeline (T0.3) ----------------------------------------------------

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));

// Dark space scene: high threshold so only bright emissives bloom (nebulae
// and stars stay below it by design — see TUNING.ATMOSPHERE.bloom).
const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(window.innerWidth, window.innerHeight),
  TUNING.ATMOSPHERE.bloom.strength,
  TUNING.ATMOSPHERE.bloom.radius,
  TUNING.ATMOSPHERE.bloom.threshold,
);
composer.addPass(bloomPass);
composer.addPass(new OutputPass());

// Faint ambient + key light so non-emissive geometry is visible but never blooms
scene.add(new THREE.AmbientLight(0x334455, 0.5));
const keyLight = new THREE.DirectionalLight(0x8899bb, 0.6);
keyLight.position.set(4, 6, 4);
scene.add(keyLight);

// DEV-only performance surface (window.__novaStrike.perf, T5.2): frame sampler
// + whole-frame renderer.info (autoReset disabled in DEV; reset once per frame
// before the composer so the after-render read totals ALL passes — scene,
// bloom mips and output). Same DEV-gated tree-shaking pattern as the harness —
// the module (and every "__novaStrike" string in it) is absent from dist/.
const perf = import.meta.env.DEV ? createPerf({ renderer, composer, scene }) : null;

// --- Game systems (Phase 2) ----------------------------------------------------

initInput();

let game = null;
let player = null;
let audio = null;

async function boot() {
  // Preload every model once (T1.7): consistent scale, nothing loads mid-game.
  await loadAllModels();

  player = await createPlayer(scene, camera);
  const projectiles = createProjectiles(scene);
  const enemies = await createEnemies(scene, projectiles); // pooled AI (T2.4)
  const waves = createWaves(enemies); // scheduling + flow events (T2.5)
  const combat = createCombat({ player, projectiles, enemies }); // T2.6
  const hud = createHud(); // DOM overlay (T2.7)
  const powerups = createPowerups({ scene, camera, player, projectiles, enemies, combat, hud }); // Phase 3
  game = createGame({ player, projectiles, enemies, waves, combat, hud, powerups }); // states

  // Audio (T4.4): WebAudio synth — pure observer of game events; the context
  // is created/resumed lazily on user gesture (autoplay policy). Music is
  // lookahead-scheduled from the rAF loop below (rAF stops → music stops).
  audio = createAudio({ projectiles, combat, hud });
  hud.setMuted(audio.muted); // persistent chip matches persisted mute at boot

  // Screen shake (T4.1): game events request magnitudes; the shared shake system
  // applies the decaying camera offset in the render loop. The same observers
  // drive the T4.5 HUD feedback: red damage vignette on hit, aggregated
  // "+N [×k]" floating popups on kills (HUD-only — no bus emissions).
  gameBus.on('playerHit', () => {
    shake.add(TUNING.SCREEN_SHAKE.playerHit);
    hud.damageFlash();
  });
  gameBus.on('playerDeath', () => shake.add(TUNING.SCREEN_SHAKE.playerDeath));
  gameBus.on('novaFired', () => shake.add(TUNING.SCREEN_SHAKE.nova));
  gameBus.on('enemyKilled', ({ x, y, z, score }) => {
    hud.addKillScore(score);
    if (x === undefined || !player) return;
    shake.addExplosion(x, y, z, player.position.x, player.position.y, player.position.z);
  });
  gameBus.on('stateChange', ({ to }) => {
    if (to === 'playing') shake.reset();
  });

  // DEBUG handle for the tester, DEV-only (tree-shaken from dist/ like the
  // harness — verify: grep __novaStrike dist/ → nothing). Try e.g.
  //   __novaStrike.game.state                  // 'menu' | 'playing' | 'gameover'
  //   __novaStrike.game.startGame()            // force-start / restart
  //   __novaStrike.combat.state()              // score/combo/hull/kills snapshot
  //   __novaStrike.combat.damagePlayer(50)     // test hull + i-frames + death
  //   __novaStrike.combat.debugKillAll()       // score a full wave instantly
  //   __novaStrike.projectiles.setPlayerWeaponMode('laser')
  //   __novaStrike.projectiles.debugStress(300)
  //   __novaStrike.waves.skipToWave(4)         // jump straight to HEAVY METAL
  //   __novaStrike.enemies.activeCount()
  //   __novaStrike.powerups.spawn('shield', { x, y, z })  // force a drop orb (Phase 3 tests)
  //   __novaStrike.audio.state()              // { supported, ctxState, muted, musicPlaying }
  //   __novaStrike.audio.setMuted(true)       // mute + persist (localStorage novastrike.muted)
  //   __novaStrike.audio.play('explosion')    // safe test hook — never throws
  //   __novaStrike.perf.start('label')        // T5.2 perf sampler (docs/TESTING.md):
  //   __novaStrike.perf.stop() / .summary()   //   frame-time stats (avgFps, p50/p95/max,
  //   __novaStrike.perf.report()              //   >33ms frames, longest >33ms run) + draw
  //                                            //   calls/triangles/peaks over the window
  //   __novaStrike.perf.snapshot()            //   post-render renderer.info + live counts
  //   __novaStrike.perf.markBaseline('tag')   //   restart-leak baselines (geometries,
  //   __novaStrike.perf.baselines()           //   textures, scene children, pool live counts)
  if (import.meta.env.DEV) {
    window.__novaStrike = { game, combat, hud, player, projectiles, enemies, waves, powerups, shake, fx, audio, camera, tuning: TUNING, perf: perf ? perf.api : undefined, composer, bloomPass };
  }
}

boot().catch((err) => console.error('[nova] boot failed:', err));

// --- Resize --------------------------------------------------------------------

function onResize() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.setSize(width, height);
  composer.setSize(width, height);
  bloomPass.setSize(width, height);
}
window.addEventListener('resize', onResize);

// --- Main loop -------------------------------------------------------------------
// Manual performance.now() timer (THREE.Clock is deprecated in this three
// version — see PROJECT_STATUS QA notes). dt clamped against tab-switch jumps.

let lastTime = performance.now();

function tick(now) {
  requestAnimationFrame(tick);
  const dt = Math.min((now - lastTime) / 1000, 0.05);
  lastTime = now;

  // Harness first: injected input lands synchronously, so this frame's
  // simulation already sees it. Zero cost when no run is active.
  if (harness) harness.frame(dt, now);
  // Backdrop is the eternal layer (menu/gameover/death beat included):
  // nebulae drift + starfield parallax in every state; everything
  // gameplay-facing is gated by the state machine: menu keeps the void calm,
  // playing runs the full pipeline, gameover leaves the drift.
  nebula.update(dt);
  starfield.update(dt);
  if (game) game.update(dt);
  fx.update(
    dt * (game ? game.timeScale : 1),
    game && game.state === 'playing' ? player : null,
  );
  shake.update(dt);
  if (audio) audio.update(); // music scheduler (no-op while paused/muted)

  if (perf) perf.beforeRender(); // whole-frame info accumulation starts here
  composer.render();

  // After render, same JS task: the perf surface reads whole-frame renderer
  // totals + frame time (DEV only — see src/perf.js), and the harness queues
  // due screenshots here (the runner captures them as full-page PNGs — see
  // src/test-harness.js).
  if (perf) perf.afterRender(now);
  if (harness) harness.afterRender(now);
}
requestAnimationFrame((t) => {
  lastTime = t;
  tick(t);
});
