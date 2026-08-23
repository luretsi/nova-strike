// ============================================================================
// GAME — state machine + update orchestration + high score (T2.7, FR-1/FR-9)
// ----------------------------------------------------------------------------
//   menu ──Enter/click──▶ playing ──hull 0──▶ gameover ──Enter/click──▶ playing
//
// Only the starfield + camera render outside `playing`; in `playing` the game
// owns the exact system order the combat system (T2.6) needs:
//
//   combat.beginFrame()   snapshot pre-move positions (swept collision)
//   player.update         inertia + chase camera
//   projectiles.update    fire control + movement
//   enemies.update        AI + movement (contact handled by combat)
//   combat.update         swept collisions + damage + score/combo decay
//   powerups.update       orbs (magnet/pickup) + effect timers + nova visual
//   waves.update          spawn scheduling + wave flow
//
// (powerups AFTER combat so pickups apply post-collision, and BEFORE waves so
// a nova-cleared field is seen by the wave-complete check the same frame.)
//
// Player death keeps the world drifting for GAME.deathDelay seconds (enemy
// shots fly on, units exit — Phase 4 replaces the beat with the big explosion
// + slow-mo), then the field is cleared and the game-over screen appears.
// Restart is fully synchronous (player.reset + pool clears + waves.start) —
// well under the NF-5 one-second budget, no page reload.
//
// High score (FR-7): localStorage under GAME.highScoreKey, written only when
// beaten, read defensively (private-mode browsers can throw).
//
// API:
//   createGame({ player, projectiles, enemies, waves, combat, hud }) → game
//   game.update(dt)       — call from the main loop every frame
//   game.state            — 'menu' | 'playing' | 'gameover'
//   game.startGame()      — enter playing (also the restart entry point)
//   game.highScore        — current persisted best
// ============================================================================

import { TUNING } from './tuning.js';
import { gameBus } from './events.js';

const { GAME, WAVE_FLOW, FX } = TUNING;

function loadHighScore() {
  try {
    return parseInt(localStorage.getItem(GAME.highScoreKey), 10) || 0;
  } catch {
    return 0; // storage unavailable — session-only high score
  }
}

function saveHighScore(value) {
  try {
    localStorage.setItem(GAME.highScoreKey, String(value));
  } catch {
    /* unavailable — keep the in-memory value */
  }
}

export function createGame({ player, projectiles, enemies, waves, combat, hud, powerups }) {
  let state = 'menu';
  let deathTimer = 0;   // playing: seconds left on the death beat
  let slowMoTimer = 0;  // playing: seconds left on the death slow-mo
  let goTimer = 0;      // gameover: seconds since the screen appeared
  let timeScale = 1;    // last frame's world/FX time scale (main.js uses it for fx)
  let highScore = loadHighScore();

  // Wave flow → HUD (banner + wave indicator)
  waves.onWaveStart((n, label) => {
    hud.setWave(n, label);
    hud.showBanner(n, label);
  });

  // Combat → death beat: arm the timer the instant the player dies (the
  // playerDeath bus event fires synchronously inside combat.update, before
  // update()'s next alive-check sees player.alive === false). Until it drains,
  // the world keeps drifting; then enterGameOver runs — GAME.deathDelay apart.
  gameBus.on('playerDeath', () => {
    if (state === 'playing') {
      deathTimer = GAME.deathDelay;
      slowMoTimer = FX.playerDeath.slowMoDuration;
      player.root.visible = false; // the death explosion (src/fx.js) replaces the ship
    }
  });

  // -- Transitions ---------------------------------------------------------------

  function startGame() {
    const from = state;
    player.reset();          // position, velocity, hull, alive, camera re-snap
    projectiles.reset();     // all pools + weapon mode + cooldowns
    enemies.clear();         // every pooled unit released
    waves.clear();           // schedules + flow state back to idle
    combat.reset();          // score / combo / kills / i-frames
    powerups.reset();        // orbs + timed effects + shield + HUD indicators

    player.root.visible = true;
    hud.hideOverlays();
    hud.setState('playing');
    hud.setScore(0);
    hud.setCombo(1);
    hud.setHull(player.hull, player.hullMax);
    hud.setWave(0, '');      // cleared until onWaveStart fires

    deathTimer = 0;
    slowMoTimer = 0;
    state = 'playing';
    gameBus.emit('stateChange', { from, to: 'playing' });
    if (from === 'gameover') gameBus.emit('restart', { wave: waves.current });

    // LAST: waveStart fires synchronously inside start() and drives the HUD
    // (banner + wave indicator) — it must land after the resets above or
    // they would wipe the banner for wave 1.
    waves.start();
    console.info('[game] start — wave 1 inbound');
  }

  function enterGameOver() {
    const finalScore = combat.score;
    const isNewBest = finalScore > highScore;
    if (isNewBest) {
      highScore = finalScore;
      saveHighScore(highScore);
    }
    waves.clear();        // releases all enemies too
    projectiles.reset();  // no live ordnance behind the overlay
    powerups.reset();     // no orbs / effects / HUD indicators behind the overlay
    player.root.visible = false; // the ship died — Phase 4 adds the explosion
    hud.setState('gameover');
    hud.showGameOver(finalScore, highScore, isNewBest);
    goTimer = 0;
    state = 'gameover';
    gameBus.emit('stateChange', { from: 'playing', to: 'gameover' });
    console.info(`[game] game over — score ${finalScore}, best ${highScore}${isNewBest ? ' (new best)' : ''}`);
  }

  function onConfirm() {
    if (state === 'menu') startGame();
    else if (state === 'gameover' && goTimer >= GAME.restartInputDelay) startGame();
  }

  window.addEventListener('keydown', (e) => {
    if (e.code === 'Enter' || e.code === 'NumpadEnter') onConfirm();
  });
  window.addEventListener('mousedown', (e) => {
    if (e.button === 0) onConfirm();
  });

  // -- Per-state updates ------------------------------------------------------------

  function update(dt) {
    if (state === 'playing') {
      timeScale = slowMoTimer > 0 ? FX.playerDeath.slowMoFactor : 1;
      if (slowMoTimer > 0) slowMoTimer -= dt;
      const simDt = dt * timeScale;

      if (player.alive) {
        combat.beginFrame();
        player.update(simDt);
        projectiles.update(simDt, player);
        enemies.update(simDt, player);
        combat.update(simDt);
        powerups.update(simDt, player);
        waves.update(simDt);

        hud.setScore(combat.score);
        hud.setCombo(combat.comboMultiplier);
        hud.setHull(player.hull, player.hullMax);
      } else {
        // Death beat: the player is gone but the world keeps moving — enemy
        // shots fly on, units drift out, orbs expire (no magnet: player null).
        projectiles.update(simDt, null);
        enemies.update(simDt, null);
        powerups.update(simDt, null);

        hud.setScore(combat.score);
        hud.setCombo(combat.comboMultiplier);
        hud.setHull(player.hull, player.hullMax);

        deathTimer -= dt;
        if (deathTimer <= 0) enterGameOver();
      }
    } else if (state === 'gameover') {
      timeScale = 1;
      goTimer += dt;
    } else {
      timeScale = 1;
    }
    // menu: nothing to simulate — the starfield (main.js) is the backdrop.

    hud.update(dt); // banner countdown
  }

  function boot() {
    player.root.visible = false; // no ship on the title screen
    hud.setState('menu');
    hud.showMenu(highScore);
  }
  boot();

  return {
    update,
    startGame,
    get state() { return state; },
    get timeScale() { return timeScale; },
    get highScore() { return highScore; },
  };
}
