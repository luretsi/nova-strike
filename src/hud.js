// ============================================================================
// HUD — DOM overlay: in-game readouts, wave banner, menu + game over (T2.7/T4.5)
// ----------------------------------------------------------------------------
// Pure DOM (FR-9), injected once, pointer-events: none (the game listens on
// window; clicks for menus fall straight through to it). T4.5 restyled the
// overlay to the full neon/scanline spec: glitching wave banner + menu title,
// staged hull damage colors (ok → warn → crit + pulsing vignette), stronger
// combo pulse (gold at max), red damage vignette on player hit, aggregated
// "+N [×k]" kill-score popups, corner-bracket chrome, scanline overlays, and
// a persistent mute chip (T4.4 follow-up). Feel timings/opacities come from
// TUNING.HUD; pure chrome values live in the CSS below. The HUD caches
// last-written values and skips identical DOM writes (the game loop calls
// the setters every frame). No gameplay logic lives here — the HUD is a pure
// presenter; combat popups arrive via hud.addKillScore (wired in main.js).
//
// API:
//   createHud() → hud
//   hud.setState(s)            'menu' | 'playing' | 'gameover' — toggles which
//                              layer group is visible; leaving playing also
//                              clears the damage vignette + crit stage
//   hud.setScore(n)            formatted 6-digit score (top-left, neon cyan)
//   hud.setCombo(m)            ×m chip beside the score; hidden at ×1,
//                              pulses on increase (FR-9), gold glow at
//                              COMBO.max
//   hud.setHull(cur, max)      hull bar bottom-left; hue green→red as it
//                              drops (TUNING.GAME hullColor*Deg) plus staged
//                              warn/crit classes (TUNING.HUD.hull) that drive
//                              label colors, a bar pulse and the persistent
//                              crit vignette
//   hud.setWave(n, label)      top-center "WAVE N · LABEL"; n < 1 hides it
//   hud.setPowerups(list)      bottom-right timed-powerup rows: label +
//                              draining timer bar. list = [{type, remaining,
//                              duration}] (reused objects — powerups.js feeds
//                              its prebuilt array every frame, Phase 3)
//   hud.setShield(charges)     3-pip shield indicator (bottom-right, above the
//                              timed rows); 0 charges hides it
//   hud.setMuted(muted)        persistent SOUND ON/OFF chip (top-right, all
//                              states) — fed by audio.setMuted (T4.4/T4.5)
//   hud.flash(color, opacity, life) full-screen color flash, fades over life
//                              (power-up collect / nova, Phase 3)
//   hud.damageFlash()          red screen-edge vignette, decays over
//                              TUNING.HUD.damageFlash.life (FR-8 player hit)
//   hud.addKillScore(points)   queues points into the aggregated kill popup —
//                              kills inside TUNING.HUD.killPopup.windowSec
//                              merge into one "+N [×k]" float (nova multi-kills
//                              read as a single award)
//   hud.floatLabel(text, color, opts?) floating combat text (FX.floatingText
//                              params; opts.sizePx overrides the font size).
//                              Playing-state only — suppressed in menu/game
//                              over (T4.6: mute chip is the feedback there)
//   hud.showBanner(n, label)   big centre "WAVE N" with glitch entrance —
//                              auto-hides after TUNING.WAVE_FLOW.bannerDuration
//                              via update(dt)
//   hud.update(dt)             banner + flash countdown + kill-popup flush
//   hud.showMenu(highScore)    title / start prompt / controls (incl. M mute) /
//                              high score
//   hud.showGameOver(score, highScore, isNewBest)
//   hud.hideOverlays()         menu + gameover off (entering playing)
// ============================================================================

import { TUNING } from './tuning.js';

const { GAME, WAVE_FLOW, DROPS, FX, HUD, COMBO } = TUNING;

const CSS = `
  #hud {
    position: fixed; inset: 0; z-index: 10;
    pointer-events: none;
    font-family: "Lucida Console", Monaco, monospace;
    color: #dfeaff;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    user-select: none;
  }
  #hud .hidden { display: none !important; }

  /* -- corner-bracket chrome (playing only, T4.5) --------------------------- */
  .hud-frame span {
    position: absolute; width: 26px; height: 26px;
    border: 1px solid rgba(89, 242, 255, 0.32);
  }
  .hud-frame .tl { top: 12px; left: 12px; border-right: 0; border-bottom: 0; }
  .hud-frame .tr { top: 12px; right: 12px; border-left: 0; border-bottom: 0; }
  .hud-frame .bl { bottom: 12px; left: 12px; border-right: 0; border-top: 0; }
  .hud-frame .br { bottom: 12px; right: 12px; border-left: 0; border-top: 0; }

  /* -- in-game readouts (playing only) ------------------------------------ */
  #hud .hud-ingame { display: none; }
  #hud.is-playing .hud-ingame { display: block; }

  .hud-score {
    position: absolute; top: 18px; left: 24px;
    font-size: 21px; font-weight: bold; color: #59f2ff;
    text-shadow: 0 0 6px rgba(89, 242, 255, 0.9), 0 0 18px rgba(89, 242, 255, 0.55),
      0 0 42px rgba(89, 242, 255, 0.3);
  }
  .hud-combo {
    display: inline-block; margin-left: 14px;
    font-size: 18px; color: #ff4fd8;
    text-shadow: 0 0 8px rgba(255, 79, 216, 0.85), 0 0 20px rgba(255, 79, 216, 0.5);
  }
  .hud-combo.pulse { animation: hud-combo-pulse ${HUD.comboPulseSec}s cubic-bezier(0.2, 1.6, 0.4, 1); }
  .hud-combo.max {
    color: #ffd23a;
    text-shadow: 0 0 8px rgba(255, 210, 58, 0.9), 0 0 22px rgba(255, 210, 58, 0.55);
  }
  @keyframes hud-combo-pulse {
    0% { transform: scale(2.1); filter: brightness(2.2); }
    55% { transform: scale(0.92); filter: brightness(1.2); }
    100% { transform: scale(1); filter: brightness(1); }
  }

  .hud-wave {
    position: absolute; top: 20px; left: 50%; transform: translateX(-50%);
    font-size: 14px; color: #dfeaff; opacity: 0.92;
    padding: 3px 18px;
    border-bottom: 1px solid rgba(89, 242, 255, 0.35);
    text-shadow: 0 0 10px rgba(120, 180, 255, 0.5);
    white-space: nowrap;
  }

  .hud-hull {
    position: absolute; bottom: 22px; left: 24px;
    font-size: 13px;
    display: flex; align-items: center; gap: 10px;
  }
  .hud-hull-label { color: rgba(223, 234, 255, 0.8); letter-spacing: 0.2em; }
  .hud-hull-num { min-width: 3ch; text-align: right; color: rgba(223, 234, 255, 0.85); }
  .hud-hull-bar {
    width: 220px; height: 12px;
    border: 1px solid rgba(89, 242, 255, 0.55);
    background: rgba(4, 6, 15, 0.65);
    box-shadow: 0 0 8px rgba(89, 242, 255, 0.2) inset;
    transform: skewX(-14deg);
  }
  .hud-hull-fill {
    height: 100%; width: 100%;
    background: hsl(120, 85%, 55%);
    box-shadow: 0 0 10px hsl(120, 90%, 55%);
    transition: width 0.15s ease-out;
  }
  .hud-hull.is-warn .hud-hull-label { color: #ffc23a; text-shadow: 0 0 10px rgba(255, 194, 58, 0.6); }
  .hud-hull.is-warn .hud-hull-bar { border-color: rgba(255, 194, 58, 0.7); }
  .hud-hull.is-crit .hud-hull-label { color: #ff5040; text-shadow: 0 0 10px rgba(255, 80, 64, 0.7); }
  .hud-hull.is-crit .hud-hull-num { color: #ff5040; }
  .hud-hull.is-crit .hud-hull-bar { border-color: rgba(255, 80, 64, 0.75); }
  .hud-hull.is-crit .hud-hull-fill { animation: hud-hull-crit 0.8s ease-in-out infinite; }
  @keyframes hud-hull-crit {
    0%, 100% { filter: brightness(1); }
    50% { filter: brightness(1.9); }
  }

  /* -- power-up indicators (Phase 3, FR-9 bottom-right) ------------------------ */
  .hud-powerups {
    position: absolute; bottom: 22px; right: 24px;
    display: flex; flex-direction: column; align-items: flex-end; gap: 8px;
  }
  .hud-pu { display: flex; flex-direction: column; align-items: flex-end; gap: 3px; }
  .hud-pu-label {
    font-size: 12px; font-weight: bold; letter-spacing: 0.22em;
    text-shadow: 0 0 10px currentColor;
  }
  .hud-pu-bar {
    width: 132px; height: 5px;
    border: 1px solid rgba(223, 234, 255, 0.35);
    background: rgba(4, 6, 15, 0.6);
    transform: skewX(-14deg);
  }
  .hud-pu-fill { height: 100%; width: 100%; box-shadow: 0 0 8px currentColor; }

  .hud-pips { display: flex; gap: 6px; }
  .hud-pip {
    width: 13px; height: 13px; transform: rotate(45deg);
    border: 1px solid rgba(89, 242, 255, 0.6);
    background: rgba(4, 6, 15, 0.5);
  }
  .hud-pip.on {
    background: #3a8cff;
    border-color: #9fc6ff;
    box-shadow: 0 0 10px rgba(58, 140, 255, 0.9);
  }

  /* -- persistent mute chip (T4.4 follow-up, visible in every state) ----------- */
  .hud-audio {
    position: absolute; top: 16px; right: 24px;
    font-size: 11px; letter-spacing: 0.22em;
    color: rgba(150, 170, 210, 0.55);
    border: 1px solid rgba(150, 170, 210, 0.25);
    padding: 5px 10px;
    background: rgba(4, 6, 15, 0.5);
  }
  .hud-audio.is-muted {
    color: #ffb443;
    border-color: rgba(255, 180, 67, 0.6);
    text-shadow: 0 0 10px rgba(255, 180, 67, 0.65);
    box-shadow: 0 0 14px rgba(255, 180, 67, 0.18);
    animation: hud-audio-in 0.25s ease-out;
  }
  @keyframes hud-audio-in {
    0% { transform: scale(1.15); }
    100% { transform: scale(1); }
  }

  /* -- damage vignette (FR-8 hit flash) + persistent crit warning (T4.5) ------- */
  .hud-damage, .hud-crit { position: absolute; inset: 0; opacity: 0; }
  .hud-damage {
    background: radial-gradient(ellipse at center,
      rgba(255, 32, 52, 0) 38%, rgba(255, 32, 52, 0.9) 100%);
  }
  .hud-crit {
    background: radial-gradient(ellipse at center,
      rgba(255, 32, 52, 0) 46%, rgba(255, 32, 52, 0.75) 100%);
  }
  .hud-crit.on { animation: hud-crit-pulse ${HUD.critVignette.pulseSec}s ease-in-out infinite; }
  @keyframes hud-crit-pulse {
    0%, 100% { opacity: 0.04; }
    50% { opacity: ${HUD.critVignette.peakOpacity}; }
  }

  /* -- full-screen flash (power-up collect / nova, Phase 3) -------------------- */
  .hud-flash {
    position: absolute; inset: 0; opacity: 0;
  }

  /* -- floating combat text (kill popups + collect labels, FR-9) --------------- */
  .hud-floats {
    position: absolute; top: 62%; left: 0; right: 0;
    display: flex; flex-direction: column; align-items: center; gap: 4px;
    pointer-events: none;
  }
  .hud-float {
    font-size: 18px; font-weight: bold; letter-spacing: 0.3em;
    text-shadow: 0 0 12px currentColor;
    opacity: 0;
  }
  .hud-float.anim { animation: hud-float-up var(--float-life, 0.9s) ease-out forwards; }
  @keyframes hud-float-up {
    0% { opacity: 1; transform: translateY(0); }
    80% { opacity: 0.9; }
    100% { opacity: 0; transform: translateY(var(--float-rise, -27px)); }
  }

  /* -- wave banner: glitch entrance (T4.5) -------------------------------------- */
  .hud-banner {
    position: absolute; top: 34%; left: 0; right: 0;
    text-align: center; opacity: 0;
    transition: opacity 0.25s ease;
  }
  .hud-banner.on { opacity: 1; }
  .hud-banner-title {
    position: relative;
    font-size: 64px; font-weight: bold; color: #ffffff;
    text-shadow: 0 0 24px #59f2ff, 0 0 60px rgba(89, 242, 255, 0.45);
    letter-spacing: 0.18em;
  }
  .hud-banner.on .hud-banner-title {
    animation: hud-banner-enter ${HUD.bannerGlitchSec}s cubic-bezier(0.2, 1.3, 0.35, 1) both;
  }
  .hud-banner-title::before, .hud-banner-title::after {
    content: attr(data-text);
    position: absolute; left: 0; top: 0; right: 0;
    opacity: 0; pointer-events: none;
  }
  .hud-banner.on .hud-banner-title::before {
    color: #59f2ff;
    animation: hud-banner-glitch-a ${HUD.bannerGlitchSec}s steps(1, end) both;
  }
  .hud-banner.on .hud-banner-title::after {
    color: #ff4fd8;
    animation: hud-banner-glitch-b ${HUD.bannerGlitchSec}s steps(1, end) both;
  }
  @keyframes hud-banner-enter {
    0% { transform: scale(1.8); opacity: 0; }
    45% { transform: scale(0.96); opacity: 1; }
    62% { transform: scale(1.05) translateX(-6px); }
    78% { transform: scale(1) translateX(4px); }
    100% { transform: scale(1) translateX(0); }
  }
  @keyframes hud-banner-glitch-a {
    0% { opacity: 0.85; clip-path: inset(8% 0 66% 0); transform: translateX(-10px); }
    22% { opacity: 0.8; clip-path: inset(58% 0 10% 0); transform: translateX(8px); }
    44% { opacity: 0.6; clip-path: inset(28% 0 48% 0); transform: translateX(-5px); }
    66% { opacity: 0.4; clip-path: inset(74% 0 4% 0); transform: translateX(6px); }
    88% { opacity: 0.2; clip-path: inset(40% 0 40% 0); transform: translateX(-2px); }
    100% { opacity: 0; clip-path: inset(50% 0 50% 0); transform: translateX(0); }
  }
  @keyframes hud-banner-glitch-b {
    0% { opacity: 0.8; clip-path: inset(62% 0 8% 0); transform: translateX(9px); }
    22% { opacity: 0.75; clip-path: inset(10% 0 62% 0); transform: translateX(-7px); }
    44% { opacity: 0.55; clip-path: inset(48% 0 26% 0); transform: translateX(5px); }
    66% { opacity: 0.35; clip-path: inset(4% 0 76% 0); transform: translateX(-6px); }
    88% { opacity: 0.2; clip-path: inset(38% 0 44% 0); transform: translateX(3px); }
    100% { opacity: 0; clip-path: inset(50% 0 50% 0); transform: translateX(0); }
  }
  .hud-banner-sub {
    margin-top: 8px; font-size: 20px; color: #59f2ff;
    text-shadow: 0 0 14px rgba(89, 242, 255, 0.7);
    letter-spacing: 0.3em;
  }
  .hud-banner.on .hud-banner-sub { animation: hud-banner-sub-in 0.4s ease-out 0.12s both; }
  @keyframes hud-banner-sub-in {
    0% { opacity: 0; transform: translateY(10px); }
    100% { opacity: 1; transform: translateY(0); }
  }

  /* -- full-screen overlays (menu / game over): scanlines + glitch title ------- */
  .hud-overlay {
    position: absolute; inset: 0;
    display: flex; flex-direction: column;
    align-items: center; justify-content: center; gap: 14px;
    background: radial-gradient(ellipse at 50% 38%, rgba(10, 14, 32, 0.8), rgba(3, 4, 10, 0.94));
    text-align: center;
  }
  .hud-overlay::after {
    content: '';
    position: absolute; inset: 0; pointer-events: none;
    background: repeating-linear-gradient(0deg,
      rgba(160, 200, 255, 0.028) 0 1px, transparent 1px 3px);
  }
  .hud-title {
    position: relative;
    font-size: 88px; font-weight: bold; margin: 0;
    color: #ffffff;
    text-shadow: 0 0 18px #59f2ff, 0 0 70px rgba(89, 242, 255, 0.5),
      0 0 3px #ff4fd8;
    letter-spacing: 0.14em;
  }
  .hud-title::before, .hud-title::after {
    content: attr(data-text);
    position: absolute; left: 0; top: 0; right: 0;
    opacity: 0; pointer-events: none;
  }
  .hud-title::before { color: #59f2ff; animation: hud-title-glitch-a 4.2s steps(1, end) infinite; }
  .hud-title::after { color: #ff4fd8; animation: hud-title-glitch-b 4.2s steps(1, end) infinite; }
  @keyframes hud-title-glitch-a {
    0%, 86%, 96%, 100% { opacity: 0; }
    87% { opacity: 0.8; clip-path: inset(10% 0 64% 0); transform: translateX(-8px); }
    90% { opacity: 0.7; clip-path: inset(56% 0 8% 0); transform: translateX(6px); }
    93% { opacity: 0.4; clip-path: inset(32% 0 44% 0); transform: translateX(-3px); }
  }
  @keyframes hud-title-glitch-b {
    0%, 86%, 96%, 100% { opacity: 0; }
    88% { opacity: 0.8; clip-path: inset(60% 0 10% 0); transform: translateX(7px); }
    91% { opacity: 0.7; clip-path: inset(8% 0 62% 0); transform: translateX(-6px); }
    94% { opacity: 0.4; clip-path: inset(44% 0 32% 0); transform: translateX(3px); }
  }
  .hud-subtitle { font-size: 15px; color: #59f2ff; letter-spacing: 0.5em; margin: 0 0 26px; }
  .hud-prompt {
    font-size: 18px; color: #dfeaff;
    animation: hud-blink 1.4s ease-in-out infinite;
  }
  @keyframes hud-blink { 50% { opacity: 0.35; } }
  .hud-controls {
    margin-top: 26px; font-size: 13px; line-height: 2.1;
    color: rgba(223, 234, 255, 0.75);
  }
  .hud-controls b { color: #ff4fd8; font-weight: normal; }
  .hud-highscore { margin-top: 22px; font-size: 16px; color: #ff4fd8; }
  .hud-final { font-size: 26px; color: #59f2ff; text-shadow: 0 0 14px rgba(89, 242, 255, 0.6); }
  .hud-newbest {
    font-size: 15px; color: #3aff7a; letter-spacing: 0.3em;
    text-shadow: 0 0 12px rgba(58, 255, 122, 0.7);
  }
  .hud-gameover-title {
    position: relative;
    font-size: 58px; font-weight: bold; margin: 0 0 10px; color: #ff4fd8;
    text-shadow: 0 0 22px rgba(255, 79, 216, 0.6);
    letter-spacing: 0.16em;
  }
  .hud-gameover-title::before, .hud-gameover-title::after {
    content: attr(data-text);
    position: absolute; left: 0; top: 0; right: 0;
    opacity: 0; pointer-events: none;
  }
  .hud-gameover-title::before { color: #59f2ff; animation: hud-go-glitch-a 0.6s steps(1, end) both; }
  .hud-gameover-title::after { color: #ffffff; animation: hud-go-glitch-b 0.6s steps(1, end) both; }
  @keyframes hud-go-glitch-a {
    0% { opacity: 0.85; clip-path: inset(12% 0 60% 0); transform: translateX(-10px); }
    30% { opacity: 0.7; clip-path: inset(56% 0 10% 0); transform: translateX(8px); }
    60% { opacity: 0.4; clip-path: inset(30% 0 46% 0); transform: translateX(-4px); }
    100% { opacity: 0; clip-path: inset(50% 0 50% 0); transform: translateX(0); }
  }
  @keyframes hud-go-glitch-b {
    0% { opacity: 0.7; clip-path: inset(64% 0 6% 0); transform: translateX(8px); }
    35% { opacity: 0.55; clip-path: inset(8% 0 66% 0); transform: translateX(-7px); }
    70% { opacity: 0.3; clip-path: inset(44% 0 34% 0); transform: translateX(4px); }
    100% { opacity: 0; clip-path: inset(50% 0 50% 0); transform: translateX(0); }
  }
`;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function createHud() {
  // -- one-time DOM + style injection ------------------------------------------
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);

  const root = el('div');
  root.id = 'hud';

  // In-game layer
  const ingame = el('div', 'hud-ingame');

  const frame = el('div', 'hud-frame');
  frame.append(el('span', 'tl'), el('span', 'tr'), el('span', 'bl'), el('span', 'br'));

  const scoreVal = el('span', null, '000000');
  const comboChip = el('span', 'hud-combo hidden', '×1');
  const scoreBox = el('div', 'hud-score', 'SCORE ');
  scoreBox.append(scoreVal, comboChip);

  const waveBox = el('div', 'hud-wave hidden', '');

  const hullLabel = el('span', 'hud-hull-label', 'HULL');
  const hullFill = el('div', 'hud-hull-fill');
  const hullBar = el('div', 'hud-hull-bar');
  hullBar.appendChild(hullFill);
  const hullNum = el('span', 'hud-hull-num', '100');
  const hullBox = el('div', 'hud-hull');
  hullBox.append(hullLabel, hullBar, hullNum);

  // Power-up indicators (Phase 3): shield pips row + timed rows stack
  // (pip count from tuning — TUNING.POWERUPS.shield.maxCharges)
  const puPipCount = TUNING.POWERUPS.shield.maxCharges;
  const puPips = [];
  const pipsBox = el('div', 'hud-pips hidden');
  for (let i = 0; i < puPipCount; i++) {
    const pip = el('div', 'hud-pip');
    pipsBox.appendChild(pip);
    puPips.push(pip);
  }
  const puRows = el('div'); // timed rows appended/removed by setPowerups
  const puBox = el('div', 'hud-powerups');
  puBox.append(pipsBox, puRows);

  // Full-screen flash + floating combat labels (kill popups share the pool)
  const flashBox = el('div', 'hud-flash');
  const floatPool = [];
  const floatsBox = el('div', 'hud-floats');
  for (let i = 0; i < 6; i++) {
    const f = el('div', 'hud-float');
    floatsBox.appendChild(f);
    floatPool.push({ el: f, free: true });
  }

  ingame.append(frame, scoreBox, waveBox, hullBox, puBox);

  // Damage vignette (hit flash) + persistent crit warning (T4.5)
  const critBox = el('div', 'hud-crit');
  const damageBox = el('div', 'hud-damage');

  // Persistent mute chip (T4.4 follow-up) — outside the in-game layer so it
  // reads in menu, playing AND game over. Fed by audio.setMuted/boot sync.
  const audioChip = el('div', 'hud-audio', 'SOUND ON · M');

  // Wave banner
  const bannerTitle = el('div', 'hud-banner-title', 'WAVE 1');
  bannerTitle.dataset.text = 'WAVE 1';
  const bannerSub = el('div', 'hud-banner-sub', '');
  const banner = el('div', 'hud-banner');
  banner.append(bannerTitle, bannerSub);

  // Menu overlay
  const menu = el('div', 'hud-overlay');
  menu.id = 'hud-menu';
  const menuTitle = el('h1', 'hud-title', 'NOVA STRIKE');
  menuTitle.dataset.text = 'NOVA STRIKE';
  menu.append(
    menuTitle,
    el('p', 'hud-subtitle', 'WAVE DEFENSE PROTOCOL'),
    el('div', 'hud-prompt', 'CLICK / PRESS ENTER TO START'),
    el('div', 'hud-controls',
      'WASD / ARROWS — MOVE\nHOLD SPACE / CLICK — FIRE\nM — SOUND ON / OFF'),
    // whitespace pre-line keeps the \n line breaks
  );
  menu.querySelector('.hud-controls').style.whiteSpace = 'pre-line';
  const menuHigh = el('div', 'hud-highscore', '');
  menu.appendChild(menuHigh);

  // Game-over overlay
  const gameover = el('div', 'hud-overlay hidden');
  gameover.id = 'hud-gameover';
  const goFinal = el('div', 'hud-final', '');
  const goBest = el('div', 'hud-highscore', '');
  const goNewBest = el('div', 'hud-newbest hidden', 'NEW HIGH SCORE');
  const goTitle = el('h1', 'hud-gameover-title', 'GAME OVER');
  goTitle.dataset.text = 'GAME OVER';
  gameover.append(
    goTitle,
    goFinal,
    goNewBest,
    goBest,
    el('div', 'hud-prompt', 'PRESS ENTER TO RESTART'),
  );

  root.append(ingame, critBox, damageBox, banner, menu, gameover, flashBox, floatsBox, audioChip);
  document.body.appendChild(root);

  // -- cached values — DOM is only touched when something changes ---------------
  const last = { score: -1, combo: -1, hull: -1, hullMax: -1, wave: -1 };

  // Current game state ('menu' | 'playing' | 'gameover'). Floating combat text
  // is play-only feedback: outside `playing` the only float source is the
  // audio mute toggle, whose transient label overlapped the menu control
  // summary / game-over text (T4.5 QA) — the persistent SOUND chip is the
  // feedback there, so floatLabel is a no-op until the next flight (T4.6).
  let hudState = 'menu';

  let bannerTimer = 0;

  // Flash state (hud.flash): opacity decays over `life` in update(dt)
  let flashTime = 0;
  let flashLife = 1;
  let flashPeak = 0;

  // Damage vignette (hud.damageFlash): same decay pattern, peak/life in tuning
  let damageTime = 0;

  // Kill popup accumulator (hud.addKillScore): points earned inside
  // HUD.killPopup.windowSec merge into ONE "+N [×k]" float, flushed in update.
  let killScore = 0;
  let killCount = 0;
  let killTimer = 0;

  function setState(s) {
    hudState = s;
    root.classList.toggle('is-playing', s === 'playing');
    if (s !== 'playing') {
      // Game-over/menu: no lingering hit vignette or crit warning behind the
      // overlay (setHull re-derives the classes on the next playing frame).
      damageTime = 0;
      damageBox.style.opacity = '0';
      critBox.classList.remove('on');
      hullBox.classList.remove('is-warn', 'is-crit');
    }
  }

  function setScore(n) {
    if (n === last.score) return;
    last.score = n;
    scoreVal.textContent = String(Math.max(0, Math.floor(n))).padStart(6, '0');
  }

  function setCombo(m) {
    if (m === last.combo) return;
    const increased = m > last.combo && last.combo > 0;
    last.combo = m;
    if (m > 1) {
      comboChip.classList.remove('hidden');
      comboChip.textContent = `×${m}`;
      comboChip.classList.toggle('max', m >= COMBO.max);
      if (increased) {
        comboChip.classList.remove('pulse');
        void comboChip.offsetWidth; // restart the CSS animation
        comboChip.classList.add('pulse');
      }
    } else {
      comboChip.classList.add('hidden');
      comboChip.classList.remove('max');
    }
  }

  function setHull(cur, max) {
    if (cur === last.hull && max === last.hullMax) return;
    last.hull = cur;
    last.hullMax = max;
    const frac = Math.max(0, Math.min(1, cur / max));
    const hue = GAME.hullColorMinDeg + (GAME.hullColorMaxDeg - GAME.hullColorMinDeg) * frac;
    hullFill.style.width = `${(frac * 100).toFixed(1)}%`;
    hullFill.style.background = `hsl(${hue.toFixed(0)}, 85%, 55%)`;
    hullFill.style.boxShadow = `0 0 10px hsl(${hue.toFixed(0)}, 90%, 55%)`;
    hullNum.textContent = String(Math.max(0, Math.round(cur)));
    // Damage stages (T4.5): smooth hue shift + discrete warn/crit feedback.
    const crit = frac < HUD.hull.critFrac;
    const warn = !crit && frac < HUD.hull.warnFrac;
    hullBox.classList.toggle('is-warn', warn);
    hullBox.classList.toggle('is-crit', crit);
    critBox.classList.toggle('on', crit);
  }

  function setWave(n, label) {
    if (n === last.wave) return;
    last.wave = n;
    if (n < 1) {
      waveBox.classList.add('hidden');
      return;
    }
    waveBox.classList.remove('hidden');
    waveBox.textContent = `WAVE ${n}${label ? ` · ${label}` : ''}`;
  }

  function showBanner(n, label) {
    const text = `WAVE ${n}`;
    bannerTitle.textContent = text;
    bannerTitle.dataset.text = text; // glitch pseudo copies read attr(data-text)
    bannerSub.textContent = label || '';
    bannerTimer = WAVE_FLOW.bannerDuration;
    banner.classList.remove('on');
    void bannerTitle.offsetWidth; // restart the entrance/glitch animations
    banner.classList.add('on');
  }

  // -- Power-up indicators (Phase 3) ---------------------------------------------
  const cssColor = {};
  for (const type of Object.keys(DROPS.colors)) {
    cssColor[type] = '#' + DROPS.colors[type].toString(16).padStart(6, '0');
  }

  // Timed rows keyed by type; DOM touched only when the row set or its bar
  // fraction changes (the game loop calls this every frame — zero allocation:
  // rows are stamped with the call id instead of building a per-call Set).
  const puRowMap = new Map();
  let puStamp = 0;

  function sweepStaleRows(row, type) {
    if (row.stamp !== puStamp) {
      row.box.remove();
      puRowMap.delete(type); // delete-during-iteration is safe on Maps
    }
  }

  function setPowerups(list) {
    puStamp++;
    for (let i = 0; i < list.length; i++) {
      const pu = list[i];
      let row = puRowMap.get(pu.type);
      if (!row) {
        const label = el('div', 'hud-pu-label', pu.type.toUpperCase());
        const fill = el('div', 'hud-pu-fill');
        fill.style.background = 'currentColor';
        const bar = el('div', 'hud-pu-bar');
        bar.appendChild(fill);
        const box = el('div', 'hud-pu');
        box.style.color = cssColor[pu.type] || '#dfeaff'; // label + bar glow inherit
        box.append(label, bar);
        puRows.appendChild(box);
        row = { fill, box, lastFrac: -1, stamp: 0 };
        puRowMap.set(pu.type, row);
      }
      row.stamp = puStamp;
      const frac = Math.max(0, Math.min(1, pu.remaining / pu.duration));
      if (Math.abs(frac - row.lastFrac) > 0.004) { // ~0.5% of bar width
        row.lastFrac = frac;
        row.fill.style.width = `${(frac * 100).toFixed(1)}%`;
      }
    }
    puRowMap.forEach(sweepStaleRows);
  }

  const SHIELD_PIPS = puPips.length;

  function setShield(charges) {
    const on = charges > 0;
    pipsBox.classList.toggle('hidden', !on);
    if (!on) return;
    for (let i = 0; i < SHIELD_PIPS; i++) {
      puPips[i].classList.toggle('on', i < charges);
    }
  }

  function setMuted(muted) {
    audioChip.classList.toggle('is-muted', muted);
    audioChip.textContent = muted ? 'SOUND OFF · M' : 'SOUND ON · M';
  }

  function flash(color, opacity = 0.3, life = 0.3) {
    flashPeak = opacity;
    flashLife = life;
    flashTime = life;
    flashBox.style.background = color;
  }

  function damageFlash() {
    damageTime = HUD.damageFlash.life; // opacity decays in update(dt)
  }

  function addKillScore(points) {
    killScore += points;
    killCount++;
    if (killTimer <= 0) killTimer = HUD.killPopup.windowSec;
  }

  function floatLabel(text, color, opts) {
    if (hudState !== 'playing') return; // play-only feedback (see hudState note)
    for (let i = 0; i < floatPool.length; i++) {
      const f = floatPool[i];
      if (!f.free) continue;
      f.free = false;
      f.el.textContent = text;
      f.el.style.color = color || '#dfeaff';
      f.el.style.setProperty('--float-life', `${FX.floatingText.life}s`);
      f.el.style.setProperty('--float-rise', `${(FX.floatingText.riseSpeed * FX.floatingText.life).toFixed(0)}px`);
      f.el.style.fontSize = `${(opts && opts.sizePx) || FX.floatingText.sizePx}px`;
      f.el.classList.remove('anim');
      void f.el.offsetWidth; // restart the CSS animation
      f.el.classList.add('anim');
      f.el.dataset.freeAt = String(performance.now() + FX.floatingText.life * 1000);
      return;
    }
  }

  function update(dt) {
    if (bannerTimer > 0) {
      bannerTimer -= dt;
      if (bannerTimer <= 0) banner.classList.remove('on');
    }
    if (flashTime > 0) {
      flashTime -= dt;
      const frac = Math.max(0, flashTime / flashLife);
      flashBox.style.opacity = String((flashPeak * frac * frac).toFixed(3));
      if (flashTime <= 0) flashBox.style.opacity = '0';
    }
    if (damageTime > 0) {
      damageTime -= dt;
      const frac = Math.max(0, damageTime / HUD.damageFlash.life);
      damageBox.style.opacity = String((HUD.damageFlash.opacity * Math.pow(frac, 1.4)).toFixed(3));
      if (damageTime <= 0) damageBox.style.opacity = '0';
    }
    // Kill popup flush: everything earned inside the window becomes one float.
    if (killTimer > 0) {
      killTimer -= dt;
      if (killTimer <= 0) {
        const text = killCount > 1 ? `+${killScore} ×${killCount}` : `+${killScore}`;
        floatLabel(text, HUD.killPopup.color, { sizePx: HUD.killPopup.sizePx });
        killScore = 0;
        killCount = 0;
      }
    }
    // Recycle float labels once their CSS animation has played.
    const now = performance.now();
    for (let i = 0; i < floatPool.length; i++) {
      const f = floatPool[i];
      if (f.free) continue;
      if (Number(f.el.dataset.freeAt) <= now) {
        f.free = true;
        f.el.classList.remove('anim');
      }
    }
  }

  function showMenu(highScore) {
    gameover.classList.add('hidden');
    menu.classList.remove('hidden');
    menuHigh.textContent = highScore > 0 ? `HIGH SCORE ${highScore}` : '';
  }

  function showGameOver(score, highScore, isNewBest) {
    menu.classList.add('hidden');
    gameover.classList.remove('hidden');
    goFinal.textContent = `FINAL SCORE ${score}`;
    goBest.textContent = `HIGH SCORE ${highScore}`;
    goNewBest.classList.toggle('hidden', !isNewBest);
  }

  function hideOverlays() {
    menu.classList.add('hidden');
    gameover.classList.add('hidden');
    banner.classList.remove('on');
    bannerTimer = 0;
    killScore = 0; // drop any pending popup across a restart
    killCount = 0;
    killTimer = 0;
  }

  return {
    setState,
    setScore,
    setCombo,
    setHull,
    setWave,
    setPowerups,
    setShield,
    setMuted,
    flash,
    damageFlash,
    addKillScore,
    floatLabel,
    showBanner,
    update,
    showMenu,
    showGameOver,
    hideOverlays,
  };
}
