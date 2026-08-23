import * as THREE from 'three';
import { createRng } from './rng.js';
import { TUNING } from './tuning.js';

// T0.2 — 3-layer parallax star field.
// Layers move toward the camera (+Z) at different speeds to fake forward
// flight through deep space. Soft round sprites, additive blending.
// Uses a DEDICATED rng stream: star recycling is cosmetic and frame-timing
// dependent — it must never interleave draws with the gameplay rng stream
// (that would desync seeded test runs). Layer tables live in
// TUNING.ATMOSPHERE.starfield since T4.6 (density tuned for the nebulae).

const { depth: DEPTH, wrapMargin: WRAP_MARGIN, layers: LAYERS } = TUNING.ATMOSPHERE.starfield;

function makeStarTexture() {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.25, 'rgba(255,255,255,0.6)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const rng = createRng(Date.now() ^ 0x5f3759df); // cosmetic stream (see header)

function createLayer(config, cameraZ, starTexture) {
  const { count, spread } = config;

  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const color = new THREE.Color();

  for (let i = 0; i < count; i++) {
    positions[i * 3 + 0] = rng.range(-spread, spread);
    positions[i * 3 + 1] = rng.range(-spread * 0.6, spread * 0.6);
    positions[i * 3 + 2] = cameraZ - WRAP_MARGIN - rng.next() * DEPTH;

    color.setHex(rng.pick(config.tints));
    const brightness = 0.35 + rng.next() * 0.55; // stay mostly under bloom threshold
    colors[i * 3 + 0] = color.r * brightness;
    colors[i * 3 + 1] = color.g * brightness;
    colors[i * 3 + 2] = color.b * brightness;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const material = new THREE.PointsMaterial({
    size: config.size,
    map: starTexture,
    vertexColors: true,
    transparent: true,
    opacity: config.opacity,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    sizeAttenuation: true,
    fog: false, // stars are the backdrop; parallax already gives depth
  });

  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  return { points, config, positions };
}

export function createStarfield(scene, camera) {
  const starTexture = makeStarTexture();
  const layers = LAYERS.map((config) => {
    const layer = createLayer(config, camera.position.z, starTexture);
    scene.add(layer.points);
    return layer;
  });

  return {
    update(dt) {
      for (const { config, positions } of layers) {
        const { count, spread, speed } = config;
        for (let i = 0; i < count; i++) {
          const zi = i * 3 + 2;
          positions[zi] += speed * dt;
          if (positions[zi] > camera.position.z + WRAP_MARGIN) {
            // Recycle far ahead with a fresh x/y so streaks never repeat visibly
            positions[i * 3 + 0] = rng.range(-spread, spread);
            positions[i * 3 + 1] = rng.range(-spread * 0.6, spread * 0.6);
            positions[zi] -= DEPTH + WRAP_MARGIN * 2;
          }
        }
      }
      for (const { points } of layers) points.geometry.attributes.position.needsUpdate = true;
    },
  };
}
