#!/usr/bin/env node
// ============================================================================
// test/compare-drops.mjs — determinism check for the two drop-run artifacts
// ----------------------------------------------------------------------------
// Usage: node test/compare-drops.mjs <run-a-name> <run-b-name>
//
// Compares the gameBus 'drop' events of two harness runs (see
// test/scripts/powerups-drops-a/b.js): type sequence must match EXACTLY,
// positions within 1.5 m (variable frame dt → slight coordinate drift is
// expected; decisions must not drift — see docs/TESTING.md).
// Exit code 0 = identical (within tolerance), 1 = divergence.
// ============================================================================

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const [aName, bName] = process.argv.slice(2);
if (!aName || !bName) {
  console.error('usage: node test/compare-drops.mjs <run-a> <run-b>');
  process.exit(1);
}

const read = async (name) => {
  const raw = await readFile(path.join(ROOT, 'test-runs', name, 'result.json'), 'utf8');
  const result = JSON.parse(raw);
  return result.events.filter((e) => e.type === 'drop').map((e) => e.data);
};

const [a, b] = [await read(aName), await read(bName)];

const posOk = (p, q) =>
  Math.abs(p.x - q.x) <= 1.5 && Math.abs(p.y - q.y) <= 1.5 && Math.abs(p.z - q.z) <= 1.5;

let ok = true;
if (a.length !== b.length) {
  ok = false;
  console.error(`drop COUNT differs: ${aName}=${a.length} vs ${bName}=${b.length}`);
}
for (let i = 0; i < Math.min(a.length, b.length); i++) {
  const sameType = a[i].type === b[i].type;
  const samePos = posOk(a[i], b[i]);
  if (!sameType || !samePos) {
    ok = false;
    console.error(`drop #${i} differs:`, JSON.stringify(a[i]), 'vs', JSON.stringify(b[i]));
  }
}

if (ok) {
  console.log(`determinism OK — ${a.length} drop(s) identical across runs:`);
  for (const d of a) console.log(`  ${d.type} @ (${d.x}, ${d.y}, ${d.z})`);
} else {
  console.error(`${aName}:`, a.map((d) => d.type).join(','));
  console.error(`${bName}:`, b.map((d) => d.type).join(','));
}
process.exit(ok ? 0 : 1);
