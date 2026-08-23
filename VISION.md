# VISION — Nova Strike (working title)

## Elevator pitch

A browser-based 3D space shooter with a sleek, neon-soaked futuristic look.
You pilot a lone fighter through escalating waves of hostile craft and
asteroid fields, chaining kills for combo multipliers, grabbing power-ups
with satisfying burst effects, and surviving as long as you can.

Simple to understand in five seconds. Deep enough to keep you hunting for
the next high score.

## Experience goals

What the player should feel:

1. **Weight and control** — the ship has inertia and banks into turns.
   Dodging is a physical act, not a teleport.
2. **Readable chaos** — the screen gets busy, but every threat is
   telegraphed and every enemy behavior is distinct and learnable.
3. **Escalating pressure** — waves get denser, faster, and meaner.
   The player should always know *why* a wave is harder than the last.
4. **Juice on everything** — hits flash, kills explode, power-ups burst,
   the screen shakes, the audio responds. Nothing happens silently.
5. **One more wave** — the loop (fly → dodge → shoot → grab → survive →
   die → restart) is fast to re-enter. Game over in under a second,
   restart instantly.

## Design pillars

| Pillar | Meaning in practice |
|---|---|
| **Readable chaos** | Telegraphed attacks, distinct enemy silhouettes/colors, no unfair deaths |
| **Weighty controls** | Inertia, banking, smooth camera — the ship feels like a machine |
| **Escalating pressure** | Wave-based difficulty curve with a clear identity per wave |
| **Juice** | Particles, bloom, screen shake, hit-flash, synth audio on every event |

## Art direction

- **Palette**: deep space black/indigo backdrop; cyan + magenta neon
  accents; warm orange for danger (enemy weapons, charge shots); weathered
  dark metal hulls with PBR texture detail.
- **Light**: emissive-driven. Engine glows, cockpit strips, weapon lights,
  and power-up orbs carry the mood. Bloom ties it all together.
- **Atmosphere**: parallax star field, drifting nebula sprites, subtle fog
  for depth. The void should feel vast even in a small play area.
- **Ships**: angular, faceted, "concept-art fighter" silhouettes — no
  rounded blob shapes. Player = cyan accents, enemies = red/orange.

## Mood references

- *Star Fox* — chase-cam arcade flight, power-up excitement
- *Galaga* — pattern-based enemy waves, combo scoring
- *No Man's Sky* / *Elite Dangerous* — the visual mood of deep space
- *Halo* — the *feel* of the shield bubble and the Master Chief's
  "one more" loop (mechanically, not literally)

## Scope philosophy

- **Polish over features.** A tight loop with great feel beats a sprawling
  one with mediocre feel.
- **No content production bottleneck.** All 3D assets are procedural
  (MoGen DSL → GLB) with AI-generated PBR textures — the art pipeline is
  fast and repeatable.
- **No external runtime dependencies** beyond three.js. Audio is
  synthesized in the browser. The game is a static site after build.
