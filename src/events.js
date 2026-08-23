// ============================================================================
// EVENTS — minimal event emitter (shared by enemies/waves, T2.4/T2.5)
// ----------------------------------------------------------------------------
// Three methods, zero deps. Systems keep their own emitter instance so their
// events stay namespaced (enemies: 'killed'; waves: game-facing wave events).
//
//   const e = createEmitter();
//   const off = e.on('boom', (a, b) => …);   // returns an unsubscribe fn
//   e.emit('boom', x, y);                    // synchronous, max 3 payload args
//   e.off('boom', fn); off();
//
// Wildcard: on('*', (name, a, b, c) => …) subscribes to EVERY emit on that
// emitter — the test harness uses this to log the full event stream without
// knowing event names in advance.
//
// emit() iterates a snapshot, so handlers may subscribe/unsubscribe during a
// dispatch without skipping or double-calling entries.
//
// gameBus (below) is the GLOBAL game event bus: systems emit game-facing
// milestones on it (stateChange, playerHit, enemyKilled, waveStart, …) with a
// single plain-object payload. Per-system emitters stay untouched — gameBus
// emissions are ADDED at the source, next to the existing ones.
// ============================================================================

// Global game event bus (single payload object per event). The DEV test
// harness (src/test-harness.js) subscribes via '*' and timestamps whatever
// flows through. Event catalogue: see docs/TESTING.md.
export const gameBus = createEmitter();

export function createEmitter() {
  const handlers = new Map(); // name → Array<fn>

  function on(name, cb) {
    let list = handlers.get(name);
    if (!list) {
      list = [];
      handlers.set(name, list);
    }
    list.push(cb);
    return () => off(name, cb);
  }

  function off(name, cb) {
    const list = handlers.get(name);
    if (!list) return;
    const i = list.indexOf(cb);
    if (i !== -1) list.splice(i, 1);
  }

  function emit(name, a, b, c) {
    const list = handlers.get(name);
    if (list && list.length > 0) {
      const snapshot = list.slice(); // stable iteration across (un)subscribes
      for (let i = 0; i < snapshot.length; i++) snapshot[i](a, b, c);
    }
    const wild = handlers.get('*');
    if (wild && wild.length > 0) {
      const snapshot = wild.slice();
      for (let i = 0; i < snapshot.length; i++) snapshot[i](name, a, b, c);
    }
  }

  return { on, off, emit };
}
