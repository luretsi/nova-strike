// ============================================================================
// boot-menu — load → menu screenshot → Enter → wave 1 start
// ----------------------------------------------------------------------------
// Smallest useful script: proves the harness boots, captures the title screen,
// confirms with Enter, and catches the WAVE 1 banner. Duration is short; there
// is no combat input.
// ============================================================================

export default {
  name: 'boot-menu',
  seed: 424242,
  duration: 6000,
  traceInterval: 100,

  screenshots: [
    { t: 500, id: 'menu' },        // title screen, before Enter
    { t: 1500, id: 'wave1-banner' }, // banner (2 s) is up by now
    { t: 3500, id: 'wave1-active' }, // banner cleared, drones inbound
  ],

  steps: [
    { t: 1000, do: 'key', key: 'enter', down: true },
    { t: 1100, do: 'key', key: 'enter', down: false },
  ],
};
