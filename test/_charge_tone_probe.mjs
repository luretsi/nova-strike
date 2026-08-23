// One-off probe (T5.0): exercises the FR-4 chargeTelegraph rising tone with a
// RUNNING AudioContext (real Playwright keystrokes are trusted gestures, so
// audio.js's lazy context resumes — unlike harness-injected synthetic input,
// where play() silently no-ops and never reaches the builder).
// Checks:
//   1. ctx reaches 'running' from a real keydown
//   2. play('chargeTelegraph', {dur}) and play('chargeTelegraph') (fallback
//      dur) both return TRUE = the swell builder ran without throwing
//   3. end-to-end: a spawned heavy entering charge wind-up emits
//      'enemyChargeTelegraph' on gameBus while the game is playing
//   4. heavy killed mid-windup (explosion masks the tone tail) → no errors
//   5. zero page errors / console errors throughout
import { chromium } from 'playwright-core';

const errors = [];
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

await page.goto('http://localhost:5173');
await page.waitForFunction(() => window.__novaStrike && window.__novaStrike.game);

// 1. Real trusted keydown (KeyQ is unbound) resumes the context.
await page.keyboard.press('KeyQ');
await page.waitForFunction(
  () => window.__novaStrike.audio.state().ctxState === 'running',
  null,
  { timeout: 5000 },
);
console.log('ctx running:', (await page.evaluate(() => window.__novaStrike.audio.state())).ctxState);

// 2. Builder executes cleanly (play() returns false on any exception).
let r1 = await page.evaluate(() => window.__novaStrike.audio.play('chargeTelegraph', { dur: 1.6 }));
await page.waitForTimeout(300); // cooldown 0.2s
let r2 = await page.evaluate(() => window.__novaStrike.audio.play('chargeTelegraph'));
await page.waitForTimeout(300);
let r3 = await page.evaluate(() => window.__novaStrike.audio.play('enemyCharge')); // release sweep pairing
console.log('play chargeTelegraph {dur:1.6}:', r1, '| fallback dur:', r2, '| enemyCharge:', r3);

// 3. End-to-end: heavy wind-up emits the bus event while playing.
await page.evaluate(() => {
  window.__ctEvents = [];
  window.__novaTest.bus.on('enemyChargeTelegraph', (d) => window.__ctEvents.push(d));
  window.__novaStrike.game.startGame();
  const rec = window.__novaStrike.enemies.spawn('heavy', { x: 0, y: 0, z: -30 });
  rec.chargeTimer = 0.02; // first charge cycle starts next frame (in range)
});
await page.waitForTimeout(1000);
const evts = await page.evaluate(() => window.__ctEvents);
console.log('bus events during wind-up:', JSON.stringify(evts));

// 4. Kill the heavy mid-windup → explosion masking; tone tail is acceptable.
await page.evaluate(() => window.__novaStrike.combat.debugKillAll());
await page.waitForTimeout(2500); // let the tone + release fully ring out
await page.evaluate(() => window.__novaStrike.combat.damagePlayer(200)); // game over mid-ring
await page.waitForTimeout(1500);

const state = await page.evaluate(() => window.__novaStrike.audio.state());
console.log('final audio state:', JSON.stringify(state));
await browser.close();

const pass = r1 === true && r2 === true && r3 === true && evts.length >= 1
  && state.ctxState === 'running' && errors.length === 0;
console.log('errors:', errors.length ? errors : 'none');
console.log(pass ? 'PROBE PASS' : 'PROBE FAIL');
process.exit(pass ? 0 : 1);
