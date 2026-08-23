// ============================================================================
// FX — pooled hit/death effects (T4.2, FR-8/FR-11)
// ----------------------------------------------------------------------------
// Visual feedback only: enemy hit-flashes are handled by enemies.js, while this
// system owns the shared particle bursts, shockwave rings, and light flashes
// triggered by game events.
//
// Everything is pre-allocated at boot and updated from the main render loop.
// The system is event-driven (enemyKilled / playerDeath / stateChange), so it
// never influences gameplay decisions or determinism.
// ============================================================================

import * as THREE from 'three';
import { TUNING } from './tuning.js';
import { gameBus } from './events.js';
import { createRng } from './rng.js';
import { getMove } from './input.js';

const { FX, PLAYER } = TUNING;
const baseExplosion = FX.explosion;
const bigExplosion = Object.assign({}, baseExplosion, FX.bigExplosion);
const trailSpec = FX.engineTrail;
const fxRng = createRng();
const trailRng = createRng();
const trailMove = { x: 0, y: 0 };
const trailNozzleOffsets = trailSpec.nozzles.map(([x, y, z]) => new THREE.Vector3(x, y, z));
const TRAIL_EXHAUST = new THREE.Vector3(0, 0, 1);
const _trailPos = new THREE.Vector3();
const _trailDir = new THREE.Vector3();
const _trailVel = new THREE.Vector3();

function makeSoftParticleTexture() {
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
  return new THREE.CanvasTexture(canvas);
}

export function createFx(scene) {
  // --- Particle pool ---------------------------------------------------------
  const maxParticles = FX.particlePool;
  const positions = new Float32Array(maxParticles * 3);
  const colors = new Float32Array(maxParticles * 3);
  const velocities = new Float32Array(maxParticles * 3);
  const baseColors = new Float32Array(maxParticles * 3);
  const life = new Float32Array(maxParticles);
  const maxLife = new Float32Array(maxParticles);
  let particleCursor = 0;
  let activeParticles = 0;
  const scratchColor = new THREE.Color();

  const particleGeometry = new THREE.BufferGeometry();
  particleGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  particleGeometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const particleMaterial = new THREE.PointsMaterial({
    size: baseExplosion.particleSize,
    vertexColors: true,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    sizeAttenuation: true,
  });
  const particles = new THREE.Points(particleGeometry, particleMaterial);
  particles.visible = false;
  scene.add(particles);

  function spawnParticle(x, y, z, vx, vy, vz, r, g, b, particleLife, intensity) {
    const i = particleCursor;
    particleCursor = (particleCursor + 1) % maxParticles;
    if (life[i] <= 0) activeParticles++;

    positions[i * 3] = x;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = z;
    velocities[i * 3] = vx;
    velocities[i * 3 + 1] = vy;
    velocities[i * 3 + 2] = vz;
    baseColors[i * 3] = r;
    baseColors[i * 3 + 1] = g;
    baseColors[i * 3 + 2] = b;
    colors[i * 3] = r * intensity;
    colors[i * 3 + 1] = g * intensity;
    colors[i * 3 + 2] = b * intensity;
    life[i] = particleLife;
    maxLife[i] = particleLife;
  }

  function updateParticles(dt) {
    if (activeParticles === 0) {
      particles.visible = false;
      return;
    }
    for (let i = 0; i < maxParticles; i++) {
      if (life[i] <= 0) continue;
      life[i] -= dt;
      if (life[i] <= 0) {
        activeParticles--;
        colors[i * 3] = 0;
        colors[i * 3 + 1] = 0;
        colors[i * 3 + 2] = 0;
        continue;
      }
      const fade = life[i] / maxLife[i];
      colors[i * 3] = baseColors[i * 3] * fade;
      colors[i * 3 + 1] = baseColors[i * 3 + 1] * fade;
      colors[i * 3 + 2] = baseColors[i * 3 + 2] * fade;
      positions[i * 3] += velocities[i * 3] * dt;
      positions[i * 3 + 1] += velocities[i * 3 + 1] * dt;
      positions[i * 3 + 2] += velocities[i * 3 + 2] * dt;
    }
    particles.visible = activeParticles > 0;
    particleGeometry.attributes.position.needsUpdate = true;
    particleGeometry.attributes.color.needsUpdate = true;
  }

  // --- Engine trail pool -----------------------------------------------------
  const maxTrail = trailSpec.pool;
  const trailPositions = new Float32Array(maxTrail * 3);
  const trailColors = new Float32Array(maxTrail * 3);
  const trailVelocities = new Float32Array(maxTrail * 3);
  const trailBaseColors = new Float32Array(maxTrail * 3);
  const trailLife = new Float32Array(maxTrail);
  const trailMaxLife = new Float32Array(maxTrail);
  const trailEmitAccum = new Float32Array(trailNozzleOffsets.length);
  let trailCursor = 0;
  let activeTrails = 0;
  const trailColor = new THREE.Color(trailSpec.color);

  const trailGeometry = new THREE.BufferGeometry();
  trailGeometry.setAttribute('position', new THREE.BufferAttribute(trailPositions, 3));
  trailGeometry.setAttribute('color', new THREE.BufferAttribute(trailColors, 3));
  const trailMaterial = new THREE.PointsMaterial({
    size: trailSpec.size,
    map: makeSoftParticleTexture(),
    vertexColors: true,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    sizeAttenuation: true,
  });
  const trails = new THREE.Points(trailGeometry, trailMaterial);
  trails.visible = false;
  scene.add(trails);

  function spawnTrailParticle(x, y, z, vx, vy, vz, intensity) {
    const i = trailCursor;
    trailCursor = (trailCursor + 1) % maxTrail;
    if (trailLife[i] <= 0) activeTrails++;

    trailPositions[i * 3] = x;
    trailPositions[i * 3 + 1] = y;
    trailPositions[i * 3 + 2] = z;
    trailVelocities[i * 3] = vx;
    trailVelocities[i * 3 + 1] = vy;
    trailVelocities[i * 3 + 2] = vz;
    trailBaseColors[i * 3] = trailColor.r * intensity;
    trailBaseColors[i * 3 + 1] = trailColor.g * intensity;
    trailBaseColors[i * 3 + 2] = trailColor.b * intensity;
    trailColors[i * 3] = trailBaseColors[i * 3];
    trailColors[i * 3 + 1] = trailBaseColors[i * 3 + 1];
    trailColors[i * 3 + 2] = trailBaseColors[i * 3 + 2];
    trailLife[i] = trailSpec.life;
    trailMaxLife[i] = trailSpec.life;
  }

  function updateTrails(dt, player) {
    if (player && player.alive !== false && player.root.visible) {
      getMove(trailMove);
      const thrust = Math.min(1, Math.hypot(trailMove.x, trailMove.y));
      const speed = Math.hypot(player.velocity.x, player.velocity.y);
      const activity = Math.min(1, Math.max(thrust, speed / PLAYER.maxSpeed));
      const rate = trailSpec.idleRatePerNozzle +
        (trailSpec.thrustRatePerNozzle - trailSpec.idleRatePerNozzle) * activity;
      const intensity = trailSpec.idleIntensity +
        (trailSpec.thrustIntensity - trailSpec.idleIntensity) * activity;

      for (let n = 0; n < trailNozzleOffsets.length; n++) {
        trailEmitAccum[n] += rate * dt;
        while (trailEmitAccum[n] >= 1) {
          trailEmitAccum[n] -= 1;
          _trailPos.copy(trailNozzleOffsets[n])
            .applyQuaternion(player.model.quaternion)
            .add(player.position);
          _trailDir.set(
            (trailRng.next() - 0.5) * trailSpec.jitter,
            (trailRng.next() - 0.5) * trailSpec.jitter,
            1,
          ).normalize().applyQuaternion(player.model.quaternion);
          const speedMul = 0.85 + trailRng.next() * 0.3;
          _trailVel.copy(_trailDir).multiplyScalar(trailSpec.speed * speedMul)
            .addScaledVector(player.velocity, trailSpec.velocityCoupling);
          spawnTrailParticle(
            _trailPos.x, _trailPos.y, _trailPos.z,
            _trailVel.x, _trailVel.y, _trailVel.z,
            intensity,
          );
        }
      }
    } else {
      trailEmitAccum.fill(0);
    }

    if (activeTrails === 0) {
      trails.visible = false;
      return;
    }
    for (let i = 0; i < maxTrail; i++) {
      if (trailLife[i] <= 0) continue;
      trailLife[i] -= dt;
      if (trailLife[i] <= 0) {
        activeTrails--;
        trailColors[i * 3] = 0;
        trailColors[i * 3 + 1] = 0;
        trailColors[i * 3 + 2] = 0;
        continue;
      }
      const fade = trailLife[i] / trailMaxLife[i];
      trailColors[i * 3] = trailBaseColors[i * 3] * fade;
      trailColors[i * 3 + 1] = trailBaseColors[i * 3 + 1] * fade;
      trailColors[i * 3 + 2] = trailBaseColors[i * 3 + 2] * fade;
      trailPositions[i * 3] += trailVelocities[i * 3] * dt;
      trailPositions[i * 3 + 1] += trailVelocities[i * 3 + 1] * dt;
      trailPositions[i * 3 + 2] += trailVelocities[i * 3 + 2] * dt;
    }
    trails.visible = activeTrails > 0;
    trailGeometry.attributes.position.needsUpdate = true;
    trailGeometry.attributes.color.needsUpdate = true;
  }

  // --- Shockwave ring pool ---------------------------------------------------
  const maxRings = FX.ringPool;
  const ringGeometry = new THREE.RingGeometry(
    Math.max(0, 1 - baseExplosion.ringWidth),
    1,
    32,
  );
  const rings = [];
  for (let i = 0; i < maxRings; i++) {
    const material = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(ringGeometry, material);
    mesh.visible = false;
    scene.add(mesh);
    rings.push({
      mesh,
      active: false,
      age: 0,
      life: 1,
      start: 0,
      end: 1,
      opacity: 1,
    });
  }
  let ringCursor = 0;
  let activeRings = 0;

  function spawnRing(x, y, z, start, end, ringLife, color, opacity) {
    const ring = rings[ringCursor];
    ringCursor = (ringCursor + 1) % maxRings;
    if (!ring.active) activeRings++;
    ring.active = true;
    ring.age = 0;
    ring.life = ringLife;
    ring.start = start;
    ring.end = end;
    ring.opacity = opacity;
    ring.mesh.position.set(x, y, z);
    ring.mesh.material.color.setHex(color);
    ring.mesh.material.opacity = opacity;
    ring.mesh.visible = true;
  }

  function updateRings(dt) {
    if (activeRings === 0) return;
    for (let i = 0; i < maxRings; i++) {
      const ring = rings[i];
      if (!ring.active) continue;
      ring.age += dt;
      const t = ring.age / ring.life;
      if (t >= 1) {
        activeRings--;
        ring.active = false;
        ring.mesh.visible = false;
        ring.mesh.material.opacity = 0;
        continue;
      }
      const eased = 1 - (1 - t) * (1 - t);
      const radius = ring.start + (ring.end - ring.start) * eased;
      ring.mesh.scale.setScalar(Math.max(radius, 0.01));
      ring.mesh.material.opacity = ring.opacity * (1 - t);
    }
  }

  // --- Light flash pool ------------------------------------------------------
  const maxLights = FX.lightPool;
  const lights = [];
  for (let i = 0; i < maxLights; i++) {
    const light = new THREE.PointLight(0xffffff, 0, baseExplosion.flashDistance, 2);
    light.visible = false;
    scene.add(light);
    lights.push({
      light,
      active: false,
      age: 0,
      life: 1,
      intensity: 1,
    });
  }
  let lightCursor = 0;
  let activeLights = 0;

  function spawnLight(x, y, z, intensity, flashLife, color, distance) {
    const entry = lights[lightCursor];
    lightCursor = (lightCursor + 1) % maxLights;
    if (!entry.active) activeLights++;
    entry.active = true;
    entry.age = 0;
    entry.life = flashLife;
    entry.intensity = intensity;
    entry.light.position.set(x, y, z);
    entry.light.color.setHex(color);
    entry.light.distance = distance;
    entry.light.intensity = intensity;
    entry.light.visible = true;
  }

  function updateLights(dt) {
    if (activeLights === 0) return;
    for (let i = 0; i < maxLights; i++) {
      const entry = lights[i];
      if (!entry.active) continue;
      entry.age += dt;
      const t = entry.age / entry.life;
      if (t >= 1) {
        activeLights--;
        entry.active = false;
        entry.light.visible = false;
        entry.light.intensity = 0;
        continue;
      }
      entry.light.intensity = entry.intensity * (1 - t) * (1 - t);
    }
  }

  // --- Public spawn helpers --------------------------------------------------
  function spawnBurst(x, y, z, count, speedMin, speedMax, particleLife, color, intensity) {
    scratchColor.setHex(color);
    const c = scratchColor;
    for (let i = 0; i < count; i++) {
      const u = fxRng.next() * 2 - 1;
      const theta = fxRng.next() * Math.PI * 2;
      const r = Math.sqrt(Math.max(0, 1 - u * u));
      const speed = fxRng.range(speedMin, speedMax);
      spawnParticle(
        x, y, z,
        r * Math.cos(theta) * speed,
        r * Math.sin(theta) * speed,
        u * speed,
        c.r, c.g, c.b,
        particleLife,
        intensity,
      );
    }
  }

  function spawnExplosion(x, y, z, config, color) {
    spawnBurst(
      x, y, z,
      config.particles,
      config.particleSpeedMin,
      config.particleSpeedMax,
      config.particleLife,
      color,
      config.particleIntensity,
    );
    spawnRing(
      x, y, z,
      config.ringStart,
      config.ringEnd,
      config.ringLife,
      color,
      config.ringOpacity,
    );
    spawnLight(
      x, y, z,
      config.flashIntensity,
      config.flashLife,
      color,
      config.flashDistance,
    );
  }

  function reset() {
    activeParticles = 0;
    life.fill(0);
    colors.fill(0);
    positions.fill(0);
    particleGeometry.attributes.position.needsUpdate = true;
    particleGeometry.attributes.color.needsUpdate = true;
    particles.visible = false;

    activeTrails = 0;
    trailLife.fill(0);
    trailColors.fill(0);
    trailPositions.fill(0);
    trailEmitAccum.fill(0);
    trailGeometry.attributes.position.needsUpdate = true;
    trailGeometry.attributes.color.needsUpdate = true;
    trails.visible = false;

    activeRings = 0;
    for (const ring of rings) {
      ring.active = false;
      ring.mesh.visible = false;
      ring.mesh.material.opacity = 0;
    }
    activeLights = 0;
    for (const entry of lights) {
      entry.active = false;
      entry.light.visible = false;
      entry.light.intensity = 0;
    }
  }

  // --- Event wiring ----------------------------------------------------------
  gameBus.on('enemyKilled', ({ type, x, y, z }) => {
    if (x === undefined) return;
    const big = type === 'heavy';
    spawnExplosion(x, y, z, big ? bigExplosion : baseExplosion, big ? bigExplosion.color : baseExplosion.color);
  });

  gameBus.on('playerDeath', ({ x, y, z }) => {
    if (x === undefined) return;
    spawnExplosion(x, y, z, bigExplosion, FX.playerDeath.color);
  });

  gameBus.on('stateChange', ({ to }) => {
    if (to === 'playing') reset();
  });

  function update(dt, player) {
    updateParticles(dt);
    updateTrails(dt, player);
    updateRings(dt);
    updateLights(dt);
  }

  // Live pool census for the DEV perf surface (T5.2). Mutates + returns a
  // prebuilt object — allocation-free, safe to poll every frame while sampling.
  const _liveCounts = { particles: 0, trails: 0, rings: 0, lights: 0 };
  function liveCounts() {
    _liveCounts.particles = activeParticles;
    _liveCounts.trails = activeTrails;
    _liveCounts.rings = activeRings;
    _liveCounts.lights = activeLights;
    return _liveCounts;
  }

  return {
    update,
    reset,
    spawnBurst,
    spawnExplosion,
    liveCounts,
  };
}
