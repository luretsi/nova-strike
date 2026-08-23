// ============================================================================
// ASSETS — GLB loader utility (T1.7)
// ----------------------------------------------------------------------------
// Loads a model by its tuning key, then:
//   1. re-centers it so its bounding-box centre sits at the origin,
//   2. uniformly scales it so its LARGEST bounding-box dimension equals
//      TUNING.MODELS[name].referenceSize (wingspan for ships),
//   3. leaves orientation untouched — every GLB is authored forward = -Z.
//
// API:
//   loadModel(name)      → Promise<THREE.Group> — a fresh clone per call,
//                          geometry/materials shared with the template
//                          (memory-friendly; clone materials per instance if
//                          you need per-enemy emissive hit-flashes).
//   loadAllModels()      → Promise<{ [name]: Group }> — loads every model in
//                          TUNING.MODELS once and returns fresh instances.
//                          Call at boot so nothing loads mid-game.
//
// Templates are cached by promise; a failed load is evicted so it can retry.
// ============================================================================

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { TUNING } from './tuning.js';

const loader = new GLTFLoader();
const templates = new Map(); // name → Promise<THREE.Group> (normalized template)

function normalizeTemplate(gltf, spec, name) {
  const scene = gltf.scene || (gltf.scenes && gltf.scenes[0]);
  if (!scene) throw new Error(`[assets] "${name}" contains no scene`);

  scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(scene);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z) || 1;
  const scale = spec.referenceSize / maxDim;

  const wrapper = new THREE.Group();
  wrapper.name = name;
  scene.position.sub(center); // re-center to origin
  wrapper.add(scene);
  wrapper.scale.setScalar(scale); // uniform — no aspect distortion
  wrapper.userData = {
    modelName: name,
    referenceSize: spec.referenceSize,
    // Conservative bounding-sphere radius of the normalized model (half
    // diagonal). Gameplay collisions use TUNING.MODELS[name].collisionRadius.
    boundingRadius: (size.length() * 0.5) * scale,
  };
  return wrapper;
}

export function loadModel(name) {
  const spec = TUNING.MODELS[name];
  if (!spec) {
    return Promise.reject(new Error(`[assets] unknown model "${name}"`));
  }

  let template = templates.get(name);
  if (!template) {
    template = loader.loadAsync(spec.path).then((gltf) => normalizeTemplate(gltf, spec, name));
    templates.set(name, template);
    template.catch(() => templates.delete(name)); // allow retry on failure
  }

  // Fresh instance per caller; shares geometry + materials with the template.
  return template.then((t) => t.clone());
}

export function loadAllModels() {
  const names = Object.keys(TUNING.MODELS);
  return Promise.all(names.map((n) => loadModel(n))).then((groups) => {
    const map = {};
    for (let i = 0; i < names.length; i++) map[names[i]] = groups[i];
    return map;
  });
}
