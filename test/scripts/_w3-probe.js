// One-off probe (not part of the suite): wave-3 pressure for a strafing,
// non-firing player — the "wave 3+ demands dodging" evidence for T5.1.
// Same A/D square-wave strafe as difficulty-active, but skips straight to
// wave 3 (GUNSHIPS) and runs 45 s.
export default {
  name: '_w3-probe',
  seed: 99,
  duration: 45000,
  traceInterval: 100,
  steps: [
    { t: 200, do: 'key', key: 'enter', down: true },
    { t: 300, do: 'key', key: 'enter', down: false },
    { t: 1000, do: 'eval', code: '() => window.__novaStrike.waves.skipToWave(3)' },
    ...(() => {
      const s = [];
      for (let t = 4000; t < 44000; t += 3000) {
        s.push({ t, do: 'key', key: 'a', down: true });
        s.push({ t: t + 1500, do: 'key', key: 'a', down: false });
        s.push({ t: t + 1500, do: 'key', key: 'd', down: true });
        s.push({ t: t + 3000, do: 'key', key: 'd', down: false });
      }
      return s;
    })(),
  ],
};
