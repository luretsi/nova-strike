// One-off verification: determinism (same seed, fresh page loads, event
// sequences must match) + held-input release after a run.
import { chromium } from 'playwright-core';

const SCRIPT = (await import('./scripts/wave1-kills.js')).default;

const browser = await chromium.launch({ channel: 'chrome', headless: true });

async function oneRun() {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto('http://localhost:5173');
  await page.waitForFunction(() => window.__novaStrike && window.__novaStrike.game);
  const runId = await page.evaluate((s) => window.__novaTest.run(s), SCRIPT);
  const result = await page.evaluate(
    (rid) => window.__novaTest.wait(rid).then(() => window.__novaTest.result(rid)),
    runId,
  );

  // Held-input release probe: script holds Space until t=29500 and the run
  // ends at t=30000 — if release worked, no NEW player shots appear after
  // the run (existing bolts expire within 1.6 s).
  await page.waitForTimeout(2500);
  const inputState = await page.evaluate(() => {
    const ns = window.__novaStrike;
    return {
      activePlayerShots: ns.projectiles.getActiveCounts(),
      keysDown: window.__novaTest ? undefined : undefined, // input.js Set is private; shots are the observable
    };
  });

  await page.close();
  return { result, inputState };
}

const A = await oneRun();
const B = await oneRun();
await browser.close();

const stripCoords = (data) => {
  const c = { ...data };
  delete c.x; delete c.y; delete c.z;
  return c;
};
const sig = (r) => r.events.map((e) => `${e.type} ${JSON.stringify(stripCoords(e.data))}`).join('\n');
const ta = sig(A.result);
const tb = sig(B.result);

console.log('=== RUN A events ===');
console.log(A.result.events.map((e) => `t=${e.t} ${e.type} ${JSON.stringify(e.data)}`).join('\n'));
console.log('\n=== RUN B events ===');
console.log(B.result.events.map((e) => `t=${e.t} ${e.type} ${JSON.stringify(e.data)}`).join('\n'));
console.log(`\nEvent DECISION sequences identical (type + data, coords/t stripped): ${ta === tb ? 'YES ✓' : 'NO ✗'}`);
if (ta !== tb) {
  const la = ta.split('\n'), lb = tb.split('\n');
  for (let i = 0; i < Math.max(la.length, lb.length); i++) {
    if (la[i] !== lb[i]) console.log(`first divergence @${i}:\n  A: ${la[i]}\n  B: ${lb[i]}`);
  }
}
for (let i = 0; i < A.result.events.length; i++) {
  const ea = A.result.events[i], eb = B.result.events[i];
  if (ea?.type === 'drop' && eb?.type === 'drop' && ea.data.type === eb.data.type) {
    const d = Math.hypot(ea.data.x - eb.data.x, ea.data.y - eb.data.y, ea.data.z - eb.data.z);
    console.log(`drop "${ea.data.type}" position drift between runs: ${d.toFixed(2)} m`);
  }
}
const tdrift = A.result.events.map((e, i) => Math.abs(e.t - B.result.events[i]?.t)).filter(Boolean);
console.log(`t drift between runs (ms): max=${Math.max(...tdrift, 0)} avg=${(tdrift.reduce((a, b) => a + b, 0) / (tdrift.length || 1)).toFixed(1)}`);
console.log(`\nfinal A=${JSON.stringify(A.result.final)}`);
console.log(`final B=${JSON.stringify(B.result.final)}`);
console.log(`\nInput-release probe (2.5s after run): activePlayerShots=${JSON.stringify(A.inputState.activePlayerShots)} (expect player:0 beam:0 → Space released ✓)`);
