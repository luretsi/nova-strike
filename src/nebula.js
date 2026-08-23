// ============================================================================
// NEBULA — additive backdrop sprites behind the play field (T4.6, FR-11)
// ----------------------------------------------------------------------------
// 3 large sprites textured with the pre-existing nebula albedo PNGs from
// Phase 1 (public/assets/textures/, T1.6 — no new art). Additive blending + low
// opacity means they can only ever ADD light: stars, enemies, projectiles,
// orbs and the HUD stay readable on top, and the low luminance never crosses
// the bloom threshold (no nebula bloom smear). The sheets ignore fog (they
// ARE the distant background) and draw before the starfield via negative
// renderOrder, so the scene layers as:
//
//   clear colour → nebulae → starfield → gameplay geometry → FX → HUD(DOM)
//
// Motion is purely time-based (slow rotation drift + gentle Y sway) plus
// chase-camera X/Y parallax — NO rng stream is consumed, so gameplay
// determinism is untouched. Every constant lives in TUNING.ATMOSPHERE.nebula.
//
// API:
//   createNebula(scene, camera) → { update(dt) }
//     update(dt) — call every frame in EVERY game state (menu / playing /
//     game over): the backdrop is what makes the states feel like one world.
// ============================================================================

import * as THREE from 'three';
import { TUNING } from './tuning.js';

const { ATMOSPHERE } = TUNING;
const DEG = Math.PI / 180;

export function createNebula(scene, camera) {
  const loader = new THREE.TextureLoader();
  const textures = new Map(); // path → shared Texture (one per PNG, not per sprite)

  const layers = ATMOSPHERE.nebula.layers.map((cfg, i) => {
    let map = textures.get(cfg.texture);
    if (!map) {
      map = loader.load(cfg.texture); // fills in async; blank until then, no error
      map.colorSpace = THREE.SRGBColorSpace;
      textures.set(cfg.texture, map);
    }
    const material = new THREE.SpriteMaterial({
      map,
      color: cfg.tint,
      transparent: true,
      opacity: cfg.opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false, // distant backdrop, not fog subject matter
    });
    const sprite = new THREE.Sprite(material);
    sprite.name = `nebula-${i}`;
    sprite.scale.set(cfg.size, cfg.size, 1);
    sprite.position.set(cfg.position.x, cfg.position.y, cfg.position.z);
    material.rotation = cfg.rotationDeg * DEG;
    sprite.renderOrder = cfg.renderOrder; // negative → before the starfield
    sprite.frustumCulled = false;         // full-sky quads — never cull-pop
    scene.add(sprite);
    return { sprite, material, cfg, t: i * 37.0 }; // fixed sway-phase stagger, no rng
  });

  return {
    update(dt) {
      for (const layer of layers) {
        layer.t += dt;
        const { sprite, material, cfg, t } = layer;
        // Parallax: follow a fraction of the chase camera so flying past a
        // nebula reads as distance (deeper layers follow less). Camera shake
        // rides along for free — the backdrop absorbs it invisibly.
        sprite.position.x = cfg.position.x + camera.position.x * cfg.parallax;
        sprite.position.y = cfg.position.y + camera.position.y * cfg.parallax
          + Math.sin(t * cfg.drift.swaySpeed * Math.PI * 2) * cfg.drift.swayAmp;
        material.rotation = (cfg.rotationDeg + t * cfg.drift.rotDegPerSec) * DEG;
      }
    },
  };
}
