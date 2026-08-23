// One-off probe: records the exact run-clock moments when fighter telegraphs
// (teleTime > 0) and heavy charge wind-ups (chargeState === 1) are active,
// plus when shots actually fire. Used to calibrate wave4-telegraphs.js
// screenshot times for seed 2024. Not part of the harness.
import { chromium } from 'playwright-core';

const SCRIPT = {
  name: 'probe-wave4',
  seed: 2024,
  duration: 34000,
  traceInterval: 1000,
  steps: [
    { t: 0, do: 'eval', code: `() => {
      const e = window.__novaStrike.enemies;
      const orig = e.update;
      window.__tel = [];
      const seen = new Set();
      e.update = (dt, player) => {
        const t = window.__novaTest.status().t;
        for (const rec of e.byType.fighter) {
          if (!rec.active) continue;
          const key = 'ft' + rec.id;
          if (rec.teleTime > 0 && !seen.has(key)) { seen.add(key); window.__tel.push({ t, what: 'fighter-telegraph', id: rec.id, dur: rec.teleTime }); }
          if (rec.burstLeft > 0) { const k2 = 'fb' + rec.id + '-' + rec.shotTimer; if (!seen.has(k2)) { seen.add(k2); window.__tel.push({ t, what: 'fighter-burst', id: rec.id }); } }
        }
        for (const rec of e.byType.heavy) {
          if (!rec.active) continue;
          const key = 'hc' + rec.id;
          if (rec.chargeState === 1 && !seen.has(key)) { seen.add(key); window.__tel.push({ t, what: 'heavy-telegraph', id: rec.id, dur: rec.chargeTime }); }
          const k3 = 'hs' + rec.id + '-' + rec.spreadTimer.toFixed(2);
          if (!seen.has(k3)) { seen.add(k3); window.__tel.push({ t, what: 'heavy-spread', id: rec.id }); }
        }
        return orig(dt, player);
      };
    }` },
    { t: 200, do: 'key', key: 'enter', down: true },
    { t: 300, do: 'key', key: 'enter', down: false },
    { t: 1000, do: 'eval', code: '() => window.__novaStrike.waves.skipToWave(4)' },
    { t: 1500, do: 'key', key: 'space', down: true },
    { t: 20000, do: 'key', key: 'a', down: true },
    { t: 22500, do: 'key', key: 'a', down: false },
    { t: 22500, do: 'key', key: 'd', down: true },
    { t: 25000, do: 'key', key: 'd', down: false },
    { t: 33500, do: 'key', key: 'space', down: false },
  ],
};

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
await page.goto('http://localhost:5173');
await page.waitForFunction(() => window.__novaStrike && window.__novaStrike.game);
const runId = await page.evaluate((s) => window.__novaTest.run(s), SCRIPT);
await page.evaluate((rid) => window.__novaTest.wait(rid), runId);
const tel = await page.evaluate(() => window.__tel);
console.log(JSON.stringify(tel, null, 1));
await browser.close();
