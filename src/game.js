import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import META from '../build/meta.json';
import GLB from '../build/town.glb';
import RIG from '../vendor/Xbot.glb';
import * as SND from './sounds.js';
import * as MUS from './music.js';
import { initBoard, submitRun, runStarted, waveStarted } from './board.js';

const $ = (id) => document.getElementById(id);
// every roll the simulation makes goes through rng, so an agent can seed a run and have it play out the same again
let rng = Math.random;
const rand = (a, b) => a + rng() * (b - a);
const pick = (arr) => arr[(rng() * arr.length) | 0];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const FX = 1; // layer for sprites, foliage and lines: drawn normally, skipped by the AO pass

// ================================================================ renderer
const canvas = $('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
let pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
renderer.setPixelRatio(pixelRatio);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.62;

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0xd9a878, 0.0042);
const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 1500);
camera.rotation.order = 'YXZ';
camera.layers.enableAll();
scene.add(camera);

const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(4, 4, { samples: 4, type: THREE.HalfFloatType }));
composer.addPass(new RenderPass(scene, camera));
const gtao = new GTAOPass(scene, camera, 4, 4);
gtao.updateGtaoMaterial({ radius: 0.45, distanceExponent: 1.4, thickness: 1.2, scale: 1.25, samples: 12 });
gtao.blendIntensity = 0.95;
{ const run = gtao.render.bind(gtao); gtao.render = (...a) => { camera.layers.set(0); run(...a); camera.layers.enableAll(); }; }
composer.addPass(gtao);
composer.addPass(new ShaderPass({ // tame the sun disc before bloom so glare stays a glow, not a white-out
  uniforms: { tDiffuse: { value: null } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: 'uniform sampler2D tDiffuse; varying vec2 vUv; void main(){ vec4 c = texture2D(tDiffuse, vUv); float m = max(c.r, max(c.g, c.b)); gl_FragColor = vec4(c.rgb * (m > 1.4 ? (1.4 + 0.45 * log(m / 1.4)) / m : 1.0), 1.0); }',
}));
composer.addPass(new UnrealBloomPass(new THREE.Vector2(4, 4), 0.14, 0.45, 1.9));
composer.addPass(new OutputPass());
const grade = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, time: { value: 0 }, hurt: { value: 0 }, supp: { value: 0 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: `uniform sampler2D tDiffuse; uniform float time, hurt, supp; varying vec2 vUv;
    float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)) + time) * 43758.5453); }
    void main(){
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      float l = dot(c, vec3(0.299,0.587,0.114));
      c = mix(vec3(l), c, 1.08);                                  // a little saturation
      c = mix(c, c * c * (3.0 - 2.0 * c), 0.25);                  // gentle S-curve
      c += vec3(0.012, 0.0, -0.012) * (l - 0.4);                  // warm highlights, cool shadows
      float d = distance(vUv, vec2(0.5));
      c *= mix(1.0, 0.5 - 0.3 * supp, smoothstep(0.38 - 0.16 * supp, 0.95, d)); // vignette; rounds passing close pull it in
      c = mix(c, vec3(l) * vec3(1.0, 0.55, 0.5), hurt * 0.65);
      c += (h(vUv * 911.0) - 0.5) * 0.045;                        // film grain
      gl_FragColor = vec4(c, 1.0);
    }`,
});
composer.addPass(grade);

function resize() {
  const w = canvas.clientWidth || window.innerWidth, h = canvas.clientHeight || window.innerHeight;
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(w, h, false);
  composer.setPixelRatio(pixelRatio);
  composer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);

// ================================================================ sky, sun, image-based light
const sunDir = V(-0.88, 0.25, -0.3).normalize();
const sky = new Sky();
sky.scale.setScalar(3000);
sky.material.uniforms.turbidity.value = 4;
sky.material.uniforms.rayleigh.value = 2.4;
sky.material.uniforms.mieCoefficient.value = 0.005;
sky.material.uniforms.mieDirectionalG.value = 0.8;
sky.material.uniforms.sunPosition.value.copy(sunDir);
if (sky.material.uniforms.cloudCoverage) { sky.material.uniforms.cloudCoverage.value = 0.42; sky.material.uniforms.cloudDensity.value = 0.5; sky.material.uniforms.cloudElevation.value = 0.55; }
sky.layers.set(FX);
scene.add(sky);
{
  const pm = new THREE.PMREMGenerator(renderer), s = new THREE.Scene(), k = sky.clone();
  k.material = sky.material.clone(); if (k.material.uniforms.showSunDisc) k.material.uniforms.showSunDisc.value = 0; // the sun is the directional light; keeping its disc here causes specular fireflies
  k.material.uniforms.mieCoefficient.value = 0.002;
  k.layers.set(0); s.add(k);
  // the sky alone lights every shadow blue; half of what a wall sees is sunlit sand
  const sand = new THREE.Mesh(new THREE.CircleGeometry(4000, 24).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: new THREE.Color(0xc99b6b).multiplyScalar(1.25) }));
  sand.position.y = -3; s.add(sand);
  scene.environment = pm.fromScene(s, 0, 1, 5000).texture;
  scene.environmentIntensity = 1.1;
  pm.dispose();
}
const hemi = new THREE.HemisphereLight(0xd0d8f4, 0xd0a070, 0.85); scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffc48a, 4.8);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
Object.assign(sun.shadow.camera, { left: -48, right: 48, top: 48, bottom: -48, near: 5, far: 300 });
sun.shadow.bias = -0.0012;
sun.shadow.normalBias = 0.09;
scene.add(sun, sun.target);
function aimSun(p) {
  const s = 96 / 4096 * 4; // snap so shadow edges do not swim
  sun.target.position.set(Math.round(p.x / s) * s, 0, Math.round(p.z / s) * s);
  sun.position.copy(sun.target.position).addScaledVector(sunDir, 150);
}

function canvasTex(w, h, draw, srgb = true) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); if (srgb) t.colorSpace = THREE.SRGBColorSpace; return t;
}

// ================================================================ world
const ARENA = { x: 34, z: 56 };
const colliders = [];
const addCollider = (cx, cz, sx, sz, h) => colliders.push({ minX: cx - sx / 2, maxX: cx + sx / 2, minZ: cz - sz / 2, maxZ: cz + sz / 2, h });
const T = {};
let rotor = null;
const buildings = [];
function onBoards(x, z) { // indoors or on a boardwalk: wood underfoot
  for (const b of buildings) if (Math.abs(z - b.z) < (b.maxZ - b.minZ) / 2 + 0.6 && (x - b.door.x) * b.side > -2.75 && (x - b.door.x) * b.side < b.maxX - b.minX + 0.6) return true;
  return false;
}
function insideOf(x, z, pad = 0) { for (const b of buildings) if (x > b.minX - pad && x < b.maxX + pad && z > b.minZ - pad && z < b.maxZ + pad) return b; return null; }

function terrainH(x, z) {
  const d = Math.max(Math.abs(x) - ARENA.x - 6, Math.abs(z) - ARENA.z - 26, 0), k = smooth(0, 110, d);
  return k * (6 * Math.sin(x * 0.013 + 1) * Math.cos(z * 0.011) + 2.4 * Math.sin(x * 0.05 + z * 0.03) + 0.7 * Math.sin(x * 0.13) * Math.sin(z * 0.11) + 1.5);
}
function place(name, x, z, rotY = 0, scale = 1, y = null) {
  const o = T[name].clone();
  o.position.set(x, y === null ? terrainH(x, z) : y, z); o.rotation.y = rotY;
  if (typeof scale === 'number') o.scale.setScalar(scale); else o.scale.copy(scale);
  scene.add(o);
  return o;
}
// many copies of one Blender object as instanced meshes
function instanced(name, list, shadows = true) {
  if (!list.length) return;
  const t = T[name]; t.updateMatrixWorld(true);
  const inv = t.matrixWorld.clone().invert(), m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  t.traverse((c) => {
    if (!c.isMesh) return;
    const im = new THREE.InstancedMesh(c.geometry, c.material, list.length), rel = inv.clone().multiply(c.matrixWorld);
    list.forEach((it, i) => {
      m.compose(V(it.x, it.y ?? terrainH(it.x, it.z), it.z), q.setFromEuler(e.set(0, it.r || 0, 0)), it.s instanceof THREE.Vector3 ? it.s : V(it.s || 1, it.s || 1, it.s || 1));
      im.setMatrixAt(i, m.multiply(rel));
    });
    im.castShadow = shadows; im.receiveShadow = true; im.frustumCulled = false;
    scene.add(im);
  });
}
function inCollider(x, z, pad = 0) {
  return colliders.some((c) => x > c.minX - pad && x < c.maxX + pad && z > c.minZ - pad && z < c.maxZ + pad);
}

function buildTown() {
  // ---- ground
  const sandMat = T.SandSwatch.material.clone();
  for (const t of [sandMat.map, sandMat.normalMap]) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(420, 420); t.anisotropy = 8; }
  sandMat.normalScale.set(1.4, 1.4); sandMat.vertexColors = true; sandMat.envMapIntensity = 0.3;
  const gg = new THREE.PlaneGeometry(1800, 1800, 220, 220).rotateX(-Math.PI / 2), gp = gg.attributes.position, gc = new Float32Array(gp.count * 3);
  for (let i = 0; i < gp.count; i++) {
    const x = gp.getX(i), z = gp.getZ(i);
    gp.setY(i, terrainH(x, z));
    const v = 0.86 + 0.1 * Math.sin(x * 0.021 + 2) * Math.cos(z * 0.017) + 0.07 * Math.sin(x * 0.09 + z * 0.07);
    gc[i * 3] = v; gc[i * 3 + 1] = v * 0.97; gc[i * 3 + 2] = v * 0.93;
  }
  gg.setAttribute('color', new THREE.BufferAttribute(gc, 3)); gg.computeVertexNormals();
  const ground = new THREE.Mesh(gg, sandMat); ground.receiveShadow = true; scene.add(ground);
  // packed-dirt street with wheel ruts, feathered into the sand
  const streetMat = new THREE.MeshStandardMaterial({
    map: sandMat.map.clone(), normalMap: sandMat.normalMap.clone(), color: 0x9a8474, roughness: 1, transparent: true, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, envMapIntensity: 0.3,
    alphaMap: canvasTex(128, 16, (g, w, h) => {
      const gr = g.createLinearGradient(0, 0, w, 0);
      gr.addColorStop(0, '#000'); gr.addColorStop(0.16, '#999'); gr.addColorStop(0.5, '#bbb'); gr.addColorStop(0.84, '#999'); gr.addColorStop(1, '#000');
      g.fillStyle = gr; g.fillRect(0, 0, w, h);
      g.fillStyle = '#fff'; for (const x of [44, 52, 76, 84]) g.fillRect(x, 0, 3, h);
    }, false),
  });
  streetMat.map.repeat.set(5, 60); streetMat.normalMap.repeat.set(5, 60); streetMat.normalScale.set(2, 2);
  const street = new THREE.Mesh(new THREE.PlaneGeometry(20, 240).rotateX(-Math.PI / 2), streetMat);
  street.position.y = 0.01; street.receiveShadow = true; street.layers.set(FX); scene.add(street);

  // ---- buildings
  const FRONT = 11;
  const west = ['Saloon', 'Store', 'Hotel'], east = ['Marshal', 'Bank', 'Gunsmith'];
  [-25, 0, 25].forEach((z, i) => {
    for (const [name, side] of [[west[i], -1], [east[i], 1]]) {
      // the model's own frame has x across the frontage and y running back from the street door
      const m = META[name], cx = side * (FRONT + m.d / 2), at = (bx, by, y = 0) => V(cx + side * by, y, z + side * bx);
      const obj = place(name, cx, z, side === -1 ? Math.PI / 2 : -Math.PI / 2, 1, 0);
      for (const [bx, by, sx, sy, h] of [...m.walls, ...m.solids]) { const p = at(bx, by); addCollider(p.x, p.z, sy, sx, h); }
      for (const pz of [-1, 1]) addCollider(side * (FRONT - 2.55), z + pz * (m.w / 2 + 0.15), 0.2, 0.2, 2.9); // porch corner posts
      const L = obj.getObjectByName(name + 'DoorL'), R = obj.getObjectByName(name + 'DoorR');
      if (!m.batwing) { L.rotation.y = 1.9; R.rotation.y = -1.9; } // ordinary doors stand open into the room
      buildings.push({ name, side, z, cx, minX: cx - m.d / 2 + 0.25, maxX: cx + m.d / 2 - 0.25, minZ: z - m.w / 2 + 0.25, maxZ: z + m.w / 2 - 0.25, ceil: m.ceil,
        door: V(side * FRONT, 0, z), leaves: m.batwing ? [L, R] : null, swing: 0, swingV: 0, lamps: m.lamps.map(([bx, by, y]) => at(bx, by, y)), loot: m.loot.map(([bx, by, y, kind]) => ({ p: at(bx, by, y), kind, item: null })) });
    }
  });
  place('Church', 0, -84, 0);
  place('Barn', -16, 86, Math.PI * 0.92);
  const mill = place('Windmill', 23, 43, 0.5, 1, 0); rotor = mill.getObjectByName('WindmillRotor');
  addCollider(23, 43, 2.4, 2.4, 9); addCollider(23 + 2.6 * Math.cos(0.5), 43 - 2.6 * Math.sin(0.5), 2.6, 2.6, 0.7);
  place('Hatch', -27, 42, Math.PI / 2, 1, 0); addCollider(-27, 42, 3.3, 3.3, 2.8);
  place('Wagon', 4.8, 31, 0.25, 1, 0); addCollider(4.8, 31, 2.3, 4.2, 2.6);
  place('Wagon', -24, -38, 1.9, 1, 0); addCollider(-24, -38, 4.2, 2.6, 2.6);

  // ---- cover and street furniture
  const barrels = [[-7.3, -12], [7, -20], [7.5, -19.3], [-7, 14], [-3, -37], [-7, 33], [7.2, -3], [20, 13], [-20, 12], [-2.2, 11], [2.6, -9]];
  const crates = [[-6.5, -14], [-6.5, -13.1], [6.5, 12], [6.5, 13], [3, -38], [-4, 40], [-7, 2], [-21, -12], [22, -13], [-2.9, 10.3], [2, -9.9]];
  instanced('Barrel', barrels.map(([x, z]) => ({ x, z, y: 0, r: rand(0, 6) })));
  instanced('Crate', [...crates.map(([x, z]) => ({ x, z, y: 0, r: rand(-0.2, 0.2) })), { x: 6.52, z: 12.5, y: 0.88, r: 0.4, s: 0.9 }, { x: -6.5, z: -13.5, y: 0.88, r: -0.3, s: 0.85 }]);
  for (const [x, z] of [...barrels, ...crates]) addCollider(x, z, 0.8, 0.8, 0.95);
  const troughs = [[-7.6, -20], [7.6, 20], [-7.6, 5.5], [7.6, -6]];
  instanced('Trough', troughs.map(([x, z]) => ({ x, z, y: 0, r: Math.PI / 2 })));
  for (const [x, z] of troughs) addCollider(x, z, 0.8, 2.3, 0.7);
  const hitches = [[-7.7, -27], [7.7, -24], [-7.7, -4], [7.7, 3], [-7.7, 28], [7.7, 27]];
  instanced('Hitch', hitches.map(([x, z]) => ({ x, z, y: 0, r: Math.PI / 2 })));
  for (const [x, z] of hitches) addCollider(x, z, 0.25, 2.7, 1.1);
  // telegraph line running out of town, with sagging wires
  const poles = []; for (let z = -150; z <= 150; z += 30) poles.push({ x: -9.4, z: z + 13, r: Math.PI / 2 });
  instanced('Telegraph', poles);
  for (const p of poles) if (Math.abs(p.z) < ARENA.z) addCollider(p.x, p.z, 0.3, 0.3, 8);
  const wire = [];
  for (let i = 0; i < poles.length - 1; i++) for (const off of [-0.75, -0.3, 0.3, 0.75]) for (let s = 0; s < 10; s++) for (const t of [s / 10, (s + 1) / 10]) {
    const a = poles[i], b = poles[i + 1], z = a.z + off + (b.z - a.z) * t;
    wire.push(-9.4, terrainH(-9.4, z) + 7.5 - Math.sin(t * Math.PI) * 0.7, z);
  }
  const wg = new THREE.BufferGeometry(); wg.setAttribute('position', new THREE.Float32BufferAttribute(wire, 3));
  const wires = new THREE.LineSegments(wg, new THREE.LineBasicMaterial({ color: 0x1a1512 })); wires.layers.set(FX); scene.add(wires);
  // rail fence down both flanks; discreet perimeter markers behind it
  const fences = [], markers = [];
  for (let z = -ARENA.z - 20; z <= ARENA.z + 20; z += 3.1) for (const s of [-1, 1]) if (rng() > 0.08) fences.push({ x: s * (ARENA.x + 1.2), z, r: Math.PI / 2 + rand(-0.03, 0.03) });
  instanced('Fence', fences);
  for (let z = -ARENA.z; z <= ARENA.z; z += 16) for (const s of [-1, 1]) markers.push({ x: s * (ARENA.x + 3.5), z });
  instanced('Marker', markers);

  // ---- desert
  const rocksA = [], rocksB = [], cactA = [], cactB = [];
  for (const [x, z, s] of [[-29, -50, 1.5], [29, 49, 1.2], [-30, 30, 1], [30, -45, 1.2], [-29, 12, 1.2], [29, -12, 1], [16, 50, 0.9], [-14, -50, 1]]) {
    (rng() < 0.5 ? rocksA : rocksB).push({ x, z, s, r: rand(0, 6), y: -0.05 }); addCollider(x, z, 1.5 * s, 1.5 * s, 0.7 * s);
  }
  for (let i = 0; i < 160; i++) {
    const a = rand(0, 6.283), r = rand(46, 420), x = Math.cos(a) * r, z = Math.sin(a) * r * 1.15;
    if (Math.abs(x) < ARENA.x + 4 && Math.abs(z) < ARENA.z + 30) continue;
    if (Math.abs(x) < 12) continue;
    if (rng() < 0.35) (rng() < 0.5 ? cactA : cactB).push({ x, z, r: rand(0, 6), s: rand(0.7, 1.5) });
    else (rng() < 0.5 ? rocksA : rocksB).push({ x, z, r: rand(0, 6), s: V(rand(0.6, 4), rand(0.5, 2.6), rand(0.6, 4)) });
  }
  for (const [x, z] of [[-27, -40], [26, 36], [-25, 50], [28, -34], [-31, 0]]) cactA.push({ x, z, r: rand(0, 6), s: 1.1 });
  instanced('RockA', rocksA); instanced('RockB', rocksB); instanced('CactusA', cactA); instanced('CactusB', cactB);
  const mesas = { MesaA: [], MesaB: [] };
  for (let i = 0; i < 13; i++) {
    const a = (i / 13) * 6.283 + rand(-0.15, 0.15), r = rand(420, 760), x = Math.cos(a) * r, z = Math.sin(a) * r;
    mesas[pick(['MesaA', 'MesaB'])].push({ x, z, y: terrainH(x, z) - 4, r: rand(0, 6), s: V(rand(70, 150), rand(90, 170), rand(70, 150)) });
  }
  instanced('MesaA', mesas.MesaA, false); instanced('MesaB', mesas.MesaB, false);

  // ---- dry brush and bunch grass (instanced crossed cards)
  const tuft = canvasTex(128, 128, (g, w, h) => {
    for (let i = 0; i < 90; i++) {
      const x = w / 2 + rand(-1, 1) * w * 0.18, a = rand(-0.7, 0.7), len = rand(0.45, 0.98) * h;
      g.strokeStyle = `hsl(${rand(38, 62)},${rand(25, 45)}%,${rand(38, 66)}%)`; g.lineWidth = rand(1, 2.6);
      g.beginPath(); g.moveTo(x, h); g.quadraticCurveTo(x + Math.sin(a) * len * 0.35, h - len * 0.6, x + Math.sin(a) * len * 0.8, h - len); g.stroke();
    }
  });
  const card = new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0), parts = [card, card.clone().rotateY(Math.PI / 3), card.clone().rotateY(-Math.PI / 3)];
  const bg = new THREE.BufferGeometry(), pos = [], uv = [], idx = [], nor = [];
  parts.forEach((p, k) => { pos.push(...p.attributes.position.array); uv.push(...p.attributes.uv.array); for (let i = 0; i < 4; i++) nor.push(0, 1, 0); idx.push(...[...p.index.array].map((i) => i + k * 4)); });
  bg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); bg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  bg.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); bg.setIndex(idx);
  const N = 5200, brush = new THREE.InstancedMesh(bg, new THREE.MeshStandardMaterial({ map: tuft, alphaTest: 0.45, side: THREE.DoubleSide, roughness: 1, envMapIntensity: 0.4 }), N);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), c = new THREE.Color();
  for (let i = 0; i < N; i++) {
    let x, z, tries = 0;
    do { const r = Math.pow(rng(), 1.6) * 330 + 4, a = rand(0, 6.283); x = Math.cos(a) * r; z = Math.sin(a) * r * 1.2; tries++; }
    while (tries < 20 && ((Math.abs(x) < 9.5 && Math.abs(z) < 200) || inCollider(x, z, 0.4) || insideOf(x, z, 3)));
    const s = rand(0.35, 1.25) * (rng() < 0.12 ? 1.8 : 1);
    m4.compose(V(x, terrainH(x, z) - 0.03, z), q.setFromEuler(e.set(0, rand(0, 6.283), 0)), V(s * rand(0.9, 1.5), s, s * rand(0.9, 1.5)));
    brush.setMatrixAt(i, m4); brush.setColorAt(i, c.setHSL(rand(0.09, 0.2), rand(0.15, 0.4), rand(0.42, 0.7)));
  }
  brush.receiveShadow = true; brush.frustumCulled = false; brush.layers.set(FX); scene.add(brush);
}

// wind-blown dust motes
const dust = (() => {
  const n = 420, g = new THREE.BufferGeometry(), p = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { p[i * 3] = rand(-40, 40); p[i * 3 + 1] = rand(0, 9); p[i * 3 + 2] = rand(-40, 40); }
  g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  const m = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffe2bd, size: 1.6, sizeAttenuation: false, transparent: true, opacity: 0.35, depthWrite: false }));
  m.frustumCulled = false; m.layers.set(FX); scene.add(m); return m;
})();

// ================================================================ collision and rays
function resolveCircle(pos, r, feet = 0) { // anything whose top is at or below the feet can be stood on, so it does not block
  for (const c of colliders) {
    if (c.h <= feet + STEP_UP) continue;
    const nx = clamp(pos.x, c.minX, c.maxX), nz = clamp(pos.z, c.minZ, c.maxZ);
    const dx = pos.x - nx, dz = pos.z - nz, d2 = dx * dx + dz * dz;
    if (d2 >= r * r) continue;
    if (d2 > 1e-8) { const d = Math.sqrt(d2); pos.x = nx + (dx / d) * r; pos.z = nz + (dz / d) * r; }
    else {
      const l = pos.x - c.minX, rr = c.maxX - pos.x, n = pos.z - c.minZ, f = c.maxZ - pos.z, m = Math.min(l, rr, n, f);
      if (m === l) pos.x = c.minX - r; else if (m === rr) pos.x = c.maxX + r; else if (m === n) pos.z = c.minZ - r; else pos.z = c.maxZ + r;
    }
  }
  pos.x = clamp(pos.x, -ARENA.x, ARENA.x); pos.z = clamp(pos.z, -ARENA.z, ARENA.z);
}
function groundAt(x, z, feet) { // height of whatever is underfoot
  let g = 0;
  for (const c of colliders) if (c.h > g && c.h <= feet + STEP_UP && x > c.minX - 0.2 && x < c.maxX + 0.2 && z > c.minZ - 0.2 && z < c.maxZ + 0.2) g = c.h;
  return g;
}
const hitN = V(0, 1, 0);
let hitWood = false, hitC = null, boxOut = 0, boxEnter = 0, boxExit = 0;
function rayBox(o, d, c, nOut) {
  let t0 = 0, t1 = Infinity, ax = -1;
  const lo = [c.minX, 0, c.minZ], hi = [c.maxX, c.h, c.maxZ], oo = [o.x, o.y, o.z], dd = [d.x, d.y, d.z];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(dd[i]) < 1e-9) { if (oo[i] < lo[i] || oo[i] > hi[i]) return Infinity; continue; }
    let a = (lo[i] - oo[i]) / dd[i], b = (hi[i] - oo[i]) / dd[i];
    if (a > b) [a, b] = [b, a];
    if (a > t0) { t0 = a; ax = i; }
    t1 = Math.min(t1, b);
    if (t0 > t1) return Infinity;
  }
  if (nOut && ax >= 0) nOut.set(ax === 0 ? -Math.sign(dd[0]) : 0, ax === 1 ? -Math.sign(dd[1]) : 0, ax === 2 ? -Math.sign(dd[2]) : 0);
  boxOut = t1;
  return t0;
}
const _n = V(0, 0, 0);
function rayWorld(o, d, wantNormal = false) {
  let t = d.y < -1e-6 ? -o.y / d.y : Infinity;
  if (wantNormal) { hitN.set(0, 1, 0); hitWood = false; hitC = null; }
  for (const c of colliders) {
    const tc = rayBox(o, d, c, wantNormal ? _n : null);
    if (tc < t) { t = tc; if (wantNormal) { hitN.copy(_n); hitWood = true; hitC = c; boxEnter = tc; boxExit = boxOut; } }
  }
  return t;
}
const _a = V(0, 0, 0), _b = V(0, 0, 0), _c = V(0, 0, 0);
function clearLine(from, to) {
  _a.subVectors(to, from); const len = _a.length(); _a.divideScalar(len);
  return rayWorld(from, _a) >= len - 0.05;
}

// ================================================================ audio
let actx = null, master = null, verb = null, windG = null, windF = null;
let mkbuf = null;
const SB = {}; // rendered sample buffers, see sounds.js
function initAudio() {
  if (actx) { actx.resume && actx.resume(); return; }
  try {
    actx = new (window.AudioContext || window.webkitAudioContext)();
    const sr = actx.sampleRate, comp = actx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 5; comp.attack.value = 0.002; comp.release.value = 0.18; comp.connect(actx.destination);
    master = actx.createGain(); master.gain.value = 0.7; master.connect(comp);
    const buf = mkbuf = (...chs) => { const b = actx.createBuffer(chs.length, chs[0].length, sr); chs.forEach((c, i) => b.getChannelData(i).set(c)); return b; };
    Object.assign(SB, {
      pistol: [buf(SND.gunshot(sr, SND.PISTOL)), buf(SND.gunshot(sr, SND.PISTOL_B))], rifle: [buf(SND.gunshot(sr, SND.RIFLE))], shotgun: [buf(SND.gunshot(sr, SND.SHOTGUN))],
      lever: buf(SND.lever(sr)), breech: buf(SND.breakOpen(sr)), shell: buf(SND.shellIn(sr)),
      cock: buf(SND.cock(sr)), dry: buf(SND.dryFire(sr)), load: buf(SND.loadRound(sr)), clink: buf(SND.clink(sr)),
      whiz: [3, 4, 5].map((s) => buf(SND.whiz(sr, s))), rico: [8, 9].map((s) => buf(SND.ricochet(sr, s))),
      dirt: buf(SND.thud(sr, SND.DIRT)), wood: buf(SND.thud(sr, SND.WOOD)), flesh: buf(SND.thud(sr, SND.FLESH)), bodyfall: buf(SND.thud(sr, SND.BODYFALL)),
      step: [SND.STEP, SND.STEP_B, SND.STEP_C].map((o) => buf(SND.thud(sr, o))), land: buf(SND.thud(sr, SND.LAND)), hurt: buf(SND.thud(sr, SND.HURT)),
      swing: buf(SND.whoosh(sr, SND.SWING)), cloth: buf(SND.whoosh(sr, SND.CLOTH)), bell: buf(SND.bell(sr)),
      stepWood: [SND.STEP_WOOD, SND.STEP_WOOD_B].map((o) => buf(SND.thud(sr, o))), spur: buf(SND.spur(sr)), coins: buf(SND.coins(sr)), ammoBox: buf(SND.ammoBox(sr)), casing: buf(SND.casing(sr)), tick: buf(SND.tick(sr)),
      hinge: [SND.HINGE, SND.HINGE_B].map((o) => buf(SND.creak(sr, o))), mill: buf(SND.creak(sr, SND.MILL)), grunt: [SND.GRUNT, SND.GRUNT_B].map((o) => buf(SND.voice(sr, o))), groan: [SND.GROAN, SND.GROAN_B].map((o) => buf(SND.voice(sr, o))),
      hawk: buf(SND.hawk(sr)), heart: buf(SND.heartbeat(sr)), gust: buf(SND.whoosh(sr, SND.GUST)),
    });
    verb = actx.createConvolver(); verb.buffer = buf(SND.canyonIR(sr, 0), SND.canyonIR(sr, 1));
    const vg = actx.createGain(); vg.gain.value = 0.5; verb.connect(vg).connect(master);
    // wind
    const nb = actx.createBuffer(1, sr * 4, sr), nd = nb.getChannelData(0); for (let i = 0; i < nd.length; i++) nd[i] = rng() * 2 - 1;
    const src = actx.createBufferSource(); src.buffer = nb; src.loop = true;
    const f = actx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 380; f.Q.value = 0.4;
    const g = actx.createGain(); g.gain.value = 0.08; windG = g; windF = f;
    const lfo = actx.createOscillator(), lg = actx.createGain(); lfo.frequency.value = 0.13; lg.gain.value = 0.04; lfo.connect(lg).connect(g.gain); lfo.start();
    src.connect(f).connect(g).connect(master); src.start();
    initMusic(sr);
  } catch (e) { actx = null; }
}
function play(b, o = {}) {
  if (!actx || !b) return;
  if (Array.isArray(b)) b = pick(b);
  const t = actx.currentTime + (o.delay || 0), s = actx.createBufferSource(); s.buffer = b; s.playbackRate.value = (o.rate || 1) * rand(0.97, 1.03);
  let n = s;
  if (o.lp && o.lp < 15000) { const f = actx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = o.lp; f.Q.value = 0.5; n.connect(f); n = f; }
  const g = actx.createGain(); g.gain.value = o.vol ?? 1; n.connect(g); n = g;
  if (o.pan && actx.createStereoPanner) { const p = actx.createStereoPanner(); p.pan.value = clamp(o.pan, -1, 1); n.connect(p); n = p; }
  n.connect(master);
  if (o.wet && verb) { const w = actx.createGain(); w.gain.value = o.wet * (1 - 0.6 * indoor); n.connect(w).connect(verb); } // four walls keep the canyon out
  s.start(t);
}
// where a world position sits in the stereo field and how the air treats it on the way to the listener
const _ear = V(0, 0, 0);
function heard(p, o = {}) {
  _ear.copy(p).sub(camera.position); const d = _ear.length() || 1;
  const pan = (_ear.x * Math.cos(player.yaw) - _ear.z * Math.sin(player.yaw)) / d;
  return { ...o, vol: (o.vol ?? 1) / (1 + d / (o.ref || 14)), pan: pan * 0.85, lp: clamp(17000 * Math.exp(-d / (o.air || 38)), 650, 17000), delay: (o.delay || 0) + d / 343, wet: (o.wet || 0) * (1 + d / 30) };
}
const sfx = {
  shot(kind) { play(SB[kind], { vol: kind === 'pistol' ? 1 : 1.1, wet: 0.5 }); },
  shotAt(p, kind) { play(SB[kind], heard(p, { vol: kind === 'pistol' ? 1.05 : 1.25, wet: 0.45, ref: 22, rate: kind === 'pistol' ? 0.94 : 0.97 })); },
  lever() { play(SB.lever, { vol: 0.5 }); },
  breech() { play(SB.breech, { vol: 0.5 }); },
  shell() { play(SB.shell, { vol: 0.5 }); },
  loadAt(p) { play(SB.load, heard(p, { vol: 0.5, ref: 5 })); },
  whiz(pan) { play(SB.whiz, { vol: 0.75, pan, wet: 0.08 }); },
  impact(p, wood) { play(wood ? SB.wood : SB.dirt, heard(p, { vol: wood ? 0.8 : 0.6, ref: 7, wet: 0.05 })); if (wood ? rng() < 0.1 : rng() < 0.22) play(SB.rico, heard(p, { vol: 0.35, ref: 9, wet: 0.2 })); },
  flesh(p) { play(SB.flesh, heard(p, { vol: 0.9, ref: 16 })); },
  bodyfall(p) { play(SB.bodyfall, heard(p, { vol: 0.8, ref: 9, delay: 0.45 })); },
  thud() { play(SB.wood, { vol: 0.9, rate: 0.6 }); },
  hurt() { play(SB.hurt, { vol: 1 }); play(SB.flesh, { vol: 0.7, rate: 0.8 }); },
  cock() { play(SB.cock, { vol: 0.4 }); },
  cockAt(p) { play(SB.cock, heard(p, { vol: 0.5, ref: 5 })); },
  dry() { play(SB.dry, { vol: 0.4 }); },
  load() { play(SB.load, { vol: 0.42 }); },
  step(run, wood) { play(wood ? SB.stepWood : SB.step, { vol: (run ? 0.3 : 0.17) * (wood ? 1.2 : 1), rate: run ? 1.08 : 1 }); if (!player.crouching) play(SB.spur, { vol: run ? 0.07 : 0.04, delay: 0.03, rate: rand(0.9, 1.1) }); },
  stepAt(p) { play(onBoards(p.x, p.z) ? SB.stepWood : SB.step, heard(p, { vol: 0.5, ref: 4 })); },
  door(p) { play(SB.hinge, heard(p, { vol: 0.5, ref: 6 })); },
  coins() { play(SB.coins, { vol: 0.45 }); },
  ammo() { play(SB.ammoBox, { vol: 0.5 }); },
  casing(n = 1) { for (let i = 0; i < n; i++) play(SB.casing, { vol: 0.15, delay: 0.28 + i * 0.09 + rand(0, 0.05), rate: rand(0.9, 1.15), pan: 0.3 }); },
  grunt(p) { play(SB.grunt, heard(p, { vol: 0.8, ref: 10, rate: rand(0.9, 1.12) })); },
  groan(p) { play(SB.groan, heard(p, { vol: 0.9, ref: 11, rate: rand(0.88, 1.1) })); },
  jump() { play(SB.cloth, { vol: 0.16 }); play(SB.step, { vol: 0.25, rate: 1.2 }); },
  land(hard) { play(SB.land, { vol: 0.3 + hard * 0.45 }); },
  pickup() { play(SB.clink, { vol: 0.35 }); },
  wave() { play(SB.bell, { vol: 0.3, wet: 0.6, lp: 3200 }); },
  swing() { play(SB.swing, { vol: 0.55 }); },
};

// ---- music: a step sequencer over buffers rendered from music.js; the arrangement follows the fight
const MB = {}, MUSIC_VOL = 0.5, MGAIN = { nylon: 0.5, twang: 0.34, mute: 0.4, bass: 0.6, tack: 0.42, whistle: 0.4, snare: 0.38, tom: 0.5, shake: 0.2, tamb: 0.24, clop: 0.4, bell: 0.35 };
const music = { on: (() => { try { return localStorage.getItem('dustfall.music') !== 'off'; } catch (e) { return true; } })(), bus: null, I: 0, S: 0, step: 0, next: 0, ready: false, todo: [], bar: [] };
function initMusic(sr) {
  music.bus = actx.createGain(); music.bus.gain.value = music.on ? MUSIC_VOL : 0; music.bus.connect(master);
  const wet = actx.createGain(); wet.gain.value = 0.2; music.bus.connect(wet).connect(verb);
  const seen = new Set(['bell']);
  const want = (e) => { const k = MUS.key(e); if (seen.has(k)) return; seen.add(k); music.todo.push(() => { MB[k] = mkbuf(MUS.render(sr, e.inst, e.midi, e.dur)); }); };
  for (let b = 0; b < MUS.BARS; b++) MUS.events(b).forEach(want);
  for (const k in MUS.STINGS) for (const [, inst, midi] of MUS.STINGS[k]) want({ inst, midi, dur: 4 });
}
function note(k, when, vol, rate = 1) {
  const b = k === 'bell' ? SB.bell : MB[k]; if (!b) return;
  const src = actx.createBufferSource(), g = actx.createGain(); src.buffer = b; src.playbackRate.value = rate; g.gain.value = vol; src.connect(g).connect(music.bus); src.start(when);
}
function tickMusic(dt) {
  if (!actx || !music.bus || actx.state !== 'running') return;
  if (!music.ready) { // the instruments are rendered a few at a time so the first seconds of play do not stutter
    const t0 = performance.now(); while (music.todo.length && performance.now() - t0 < 4) music.todo.shift()();
    if (!music.todo.length) { music.ready = true; music.next = actx.currentTime + 0.4; music.step = 0; }
    return;
  }
  const fight = state === 'play' && enemies.some((e) => !e.dead) ? 1 : 0, sal = state === 'play' && player.inside && player.inside.name === 'Saloon' ? 1 : 0;
  music.I += (fight - music.I) * (1 - Math.exp(-dt * (fight ? 0.8 : 0.3))); music.S += (sal - music.S) * (1 - Math.exp(-dt * 1.2));
  if (music.next < actx.currentTime - 0.05) music.next = actx.currentTime + 0.05;
  const I = music.I, S = music.S, mix = { calm: (1 - 0.75 * I) * (1 - 0.8 * S), lead: (1 - I) * (1 - S), fight: I * 0.72 * (1 - 0.5 * S), saloon: S * (1 - 0.6 * I) };
  while (music.next < actx.currentTime + 0.3) {
    const st = music.step % 16;
    if (st === 0) music.bar = MUS.events(Math.floor(music.step / 16));
    for (const e of music.bar) if (e.step === st) { const g = mix[e.layer] * e.vel * MGAIN[e.inst]; if (g > 0.012) note(MUS.key(e), music.next + (e.inst === 'nylon' || e.inst === 'tack' ? rand(0, 0.009) : 0), g, e.inst === 'bell' ? 0.749 : 1); }
    music.next += MUS.STEP_SEC; music.step = (music.step + 1) % (16 * MUS.BARS);
  }
}
function sting(name) { if (!music.ready) return; const t = actx.currentTime + 0.05; for (const [at, inst, midi, v] of MUS.STINGS[name]) note(`${inst}:${midi}`, t + at, v * MGAIN[inst] * 1.3); }
function toggleMusic() {
  music.on = !music.on; try { localStorage.setItem('dustfall.music', music.on ? 'on' : 'off'); } catch (e) { /* storage unavailable */ }
  if (music.bus) music.bus.gain.setTargetAtTime(music.on ? MUSIC_VOL : 0, actx.currentTime, 0.15);
  feed(music.on ? 'Music on' : 'Music off');
}
// ---- the place itself: birds, the windmill, a clock indoors, your own pulse
let hawkT = 14, millT = 2, tickT = 0, tock = false, heartT = 0, gustT = 9;
function updateAmbience(dt) {
  if (!actx) return;
  if (windG) { windG.gain.value = 0.08 * (1 - 0.7 * indoor); windF.frequency.value = 380 - 170 * indoor; }
  if (state !== 'play') return;
  const b = player.inside;
  if ((hawkT -= dt) <= 0) { hawkT = rand(28, 70); if (!b) play(SB.hawk, { vol: rand(0.1, 0.2), pan: rand(-0.8, 0.8), wet: 0.6, lp: 6500, rate: rand(0.92, 1.05) }); }
  if ((gustT -= dt) <= 0) { gustT = rand(12, 26); play(SB.gust, { vol: 0.14 * (1 - 0.7 * indoor), pan: rand(-0.6, 0.6), rate: rand(0.8, 1.1) }); }
  if ((millT -= dt) <= 0) { millT = rand(2.7, 3.3); if (Math.hypot(player.pos.x - 23, player.pos.z - 43) < 45) play(SB.mill, heard(_ear2.set(23, 8, 43), { vol: 0.45, ref: 8 })); }
  if (b && b.name !== 'Saloon' && b.name !== 'Gunsmith' && (tickT -= dt) <= 0) { tickT = 1; tock = !tock; play(SB.tick, { vol: 0.1, rate: tock ? 1 : 0.84 }); }
  if (player.hp < 35 && (heartT -= dt) <= 0) { heartT = 0.6 + player.hp * 0.012; play(SB.heart, { vol: 0.3 + 0.4 * (1 - player.hp / 35) }); }
}
const _ear2 = V(0, 0, 0);

// ================================================================ effects
const softTex = canvasTex(64, 64, (g) => { const r = g.createRadialGradient(32, 32, 0, 32, 32, 32); r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.4, 'rgba(255,255,255,.5)'); r.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = r; g.fillRect(0, 0, 64, 64); });
const flashTex = canvasTex(128, 128, (g) => {
  g.translate(64, 64);
  const r = g.createRadialGradient(0, 0, 0, 0, 0, 60); r.addColorStop(0, '#fff'); r.addColorStop(0.25, 'rgba(255,220,150,.9)'); r.addColorStop(1, 'rgba(255,120,30,0)');
  g.fillStyle = r; for (let i = 0; i < 7; i++) { g.rotate(rand(0.5, 1.2)); g.beginPath(); g.moveTo(0, -6); g.lineTo(rand(40, 62), 0); g.lineTo(0, 6); g.fill(); }
  g.beginPath(); g.arc(0, 0, 22, 0, 6.3); g.fill();
});
const puffs = [];
for (let i = 0; i < 70; i++) {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: softTex, transparent: true, depthWrite: false, opacity: 0 }));
  s.visible = false; s.layers.set(FX); scene.add(s); puffs.push({ s, life: 0, max: 1, v: V(0, 0, 0), grow: 1, a: 1, size: 1 });
}
let puffI = 0;
function puff(p, color, size, life, vel, grow = 2, alpha = 0.5) {
  const o = puffs[puffI = (puffI + 1) % puffs.length];
  o.s.position.copy(p); o.s.material.color.set(color); o.s.scale.setScalar(size); o.s.visible = true; o.s.material.rotation = rand(0, 6);
  o.life = o.max = life; o.v.copy(vel); o.grow = grow; o.a = alpha; o.size = size;
}
function dustBurst(p, n, color = 0xcbb090) {
  for (let i = 0; i < n; i++) puff(p, color, rand(0.15, 0.3), rand(0.5, 1.1), V(rand(-0.6, 0.6), rand(0.3, 1.4), rand(-0.6, 0.6)).addScaledVector(hitN, 1.2), 3.5, 0.45);
}
function updatePuffs(dt) {
  for (const o of puffs) {
    if (o.life <= 0) continue;
    o.life -= dt; const k = 1 - o.life / o.max;
    o.s.position.addScaledVector(o.v, dt); o.v.multiplyScalar(Math.exp(-dt * 2.5)); o.v.x += dt * 0.5;
    o.s.scale.setScalar(o.size * (1 + k * o.grow)); o.s.material.opacity = o.a * (1 - k) * Math.min(1, k * 12);
    if (o.life <= 0) o.s.visible = false;
  }
}
const sparks = (() => {
  const N = 240, g = new THREE.BufferGeometry();
  const pos = new Float32Array(N * 3).fill(-999), vel = new Float32Array(N * 3), life = new Float32Array(N);
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const pts = new THREE.Points(g, new THREE.PointsMaterial({ color: new THREE.Color(0xffb060).multiplyScalar(3), size: 0.035, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
  pts.frustumCulled = false; pts.layers.set(FX); scene.add(pts);
  let next = 0;
  return {
    emit(p, n, speed = 4) {
      for (let k = 0; k < n; k++) {
        const i = next; next = (next + 1) % N;
        pos[i * 3] = p.x; pos[i * 3 + 1] = p.y; pos[i * 3 + 2] = p.z;
        vel[i * 3] = rand(-1, 1) * speed; vel[i * 3 + 1] = rand(-0.2, 1.2) * speed; vel[i * 3 + 2] = rand(-1, 1) * speed; life[i] = rand(0.15, 0.45);
      }
    },
    update(dt) {
      for (let i = 0; i < N; i++) {
        if (life[i] <= 0) continue;
        life[i] -= dt; vel[i * 3 + 1] -= 12 * dt;
        pos[i * 3] += vel[i * 3] * dt; pos[i * 3 + 1] += vel[i * 3 + 1] * dt; pos[i * 3 + 2] += vel[i * 3 + 2] * dt;
        if (life[i] <= 0 || pos[i * 3 + 1] < 0) { life[i] = 0; pos[i * 3 + 1] = -999; }
      }
      g.attributes.position.needsUpdate = true;
    },
  };
})();
// bullet streaks
const streaks = [];
const streakGeo = new THREE.CylinderGeometry(1, 1, 1, 4, 1, true).rotateX(Math.PI / 2);
function streak(from, to, w = 0.006, life = 0.06) {
  const m = new THREE.Mesh(streakGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffe6b0).multiplyScalar(1.6), transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false }));
  m.position.copy(from).add(to).multiplyScalar(0.5); m.scale.set(w, w, from.distanceTo(to)); m.lookAt(to);
  m.layers.set(FX); scene.add(m); streaks.push({ m, life });
}
// muzzle flashes down the street: pooled sprites, and two lights that are always in the scene so the shaders never recompile
const eFlashes = [], eLights = [];
for (let i = 0; i < 6; i++) {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: flashTex, color: new THREE.Color(0xffd9a0).multiplyScalar(3), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
  s.visible = false; s.layers.set(FX); scene.add(s); eFlashes.push({ s, life: 0 });
}
for (let i = 0; i < 2; i++) { const l = new THREE.PointLight(0xffb060, 0, 20, 2); scene.add(l); eLights.push(l); }
let eFlashI = 0;
function enemyFlash(p, dir, dist) {
  const f = eFlashes[eFlashI = (eFlashI + 1) % eFlashes.length];
  f.s.position.copy(p).addScaledVector(dir, 0.12); f.s.scale.setScalar(rand(0.5, 0.7) + dist * 0.012); f.s.material.rotation = rand(0, 6); f.s.visible = true; f.life = 0.07;
  const l = eLights[eFlashI % 2]; l.position.copy(p).addScaledVector(dir, 0.3); l.intensity = 70;
}
function updateFlashes(dt) {
  for (const f of eFlashes) if (f.life > 0 && (f.life -= dt) <= 0) f.s.visible = false;
  for (const l of eLights) l.intensity *= Math.exp(-dt * 40);
}
function bloodPuff(at, dir) {
  for (let i = 0; i < 3; i++) puff(at, 0x4a0906, rand(0.07, 0.13), rand(0.35, 0.6), dir.clone().multiplyScalar(rand(0.5, 2.2)).add(V(rand(-0.5, 0.5), rand(0, 0.8), rand(-0.5, 0.5))), 2.5, 0.75);
  puff(at, 0xb8a58c, 0.14, 0.5, dir.clone().multiplyScalar(-1).add(V(0, 0.5, 0)), 3, 0.3); // dust knocked out of the cloth
}
// bullet holes
const holes = [];
const holeGeo = new THREE.CircleGeometry(0.035, 8), holeMat = new THREE.MeshBasicMaterial({ color: 0x0c0a08, transparent: true, opacity: 0.85, polygonOffset: true, polygonOffsetFactor: -4, depthWrite: false });
function bulletHole(p, n) {
  let m = holes.length >= 50 ? holes.shift() : null;
  if (!m) { m = new THREE.Mesh(holeGeo, holeMat); m.layers.set(FX); scene.add(m); }
  m.position.copy(p).addScaledVector(n, 0.012); m.lookAt(_c.copy(p).add(n)); m.scale.setScalar(rand(0.7, 1.3)); holes.push(m);
}
function impact(p) { // uses hitN / hitWood from the last rayWorld(…, true)
  sfx.impact(p, hitWood);
  if (hitWood) { dustBurst(p, 3, 0x9a8468); sparks.emit(p, 2, 2); bulletHole(p, hitN); } else dustBurst(p, 6, 0xcdb190);
}

// ================================================================ ballistics
// Every round is a real projectile: it takes time to arrive, it drops, and it hits whatever is actually in its way.
function rayCapsule(ro, rd, pa, pb, r) { // distance along the ray to a capsule, or -1
  const bax = pb.x - pa.x, bay = pb.y - pa.y, baz = pb.z - pa.z, oax = ro.x - pa.x, oay = ro.y - pa.y, oaz = ro.z - pa.z;
  const baba = bax * bax + bay * bay + baz * baz, bard = bax * rd.x + bay * rd.y + baz * rd.z, baoa = bax * oax + bay * oay + baz * oaz;
  const rdoa = rd.x * oax + rd.y * oay + rd.z * oaz, oaoa = oax * oax + oay * oay + oaz * oaz;
  const a = baba - bard * bard, b = baba * rdoa - baoa * bard, c = baba * oaoa - baoa * baoa - r * r * baba, h = b * b - a * c;
  if (h >= 0 && a > 1e-9) {
    const t = (-b - Math.sqrt(h)) / a, y = baoa + t * bard;
    if (y > 0 && y < baba) return t;
    const ox = y <= 0 ? oax : ro.x - pb.x, oy = y <= 0 ? oay : ro.y - pb.y, oz = y <= 0 ? oaz : ro.z - pb.z;
    const b2 = rd.x * ox + rd.y * oy + rd.z * oz, h2 = b2 * b2 - (ox * ox + oy * oy + oz * oz - r * r);
    if (h2 > 0) return -b2 - Math.sqrt(h2);
  }
  return -1;
}
function gauss() { let s = 0; for (let i = 0; i < 4; i++) s += rng(); return (s - 2) * 1.732; } // near enough to a unit normal
const bullets = [], tracerPool = [];
const tracerMats = [0.42, 0.6].map((o, i) => new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffe6b0).multiplyScalar(i ? 2 : 1.5), transparent: true, opacity: o, blending: THREE.AdditiveBlending, depthWrite: false }));
function spawnBullet(from, dir, o) {
  let m = tracerPool.pop();
  if (!m) { m = new THREE.Mesh(streakGeo, tracerMats[0]); m.layers.set(FX); m.frustumCulled = false; scene.add(m); }
  m.material = tracerMats[o.owner ? 1 : 0]; m.visible = false;
  bullets.push({ p: from.clone(), v: dir.clone().multiplyScalar(o.speed), o, m, dist: 0, whiz: false, mul: 1, pierced: false });
}
function clearBullets() { for (const b of bullets) { b.m.visible = false; tracerPool.push(b.m); } bullets.length = 0; }
function hitEnemy(ro, rd, maxT) {
  let best = null;
  for (const e of enemies) {
    if (e.dead) continue;
    _c.copy(e.j.chest).sub(ro); const tc = _c.dot(rd);
    if (tc < -1.6 || tc > maxT + 1.6 || _c.lengthSq() - tc * tc > 2.2) continue;
    for (const z of e.zones) { const t = rayCapsule(ro, rd, z.a, z.b, z.r * e.scale); if (t >= 0 && t < maxT && (!best || t < best.t)) best = { t, e, zone: z.k }; }
  }
  return best;
}
const _bd = V(0, 0, 0), _bs = V(0, 0, 0), _be = V(0, 0, 0), _capA = V(0, 0, 0), _capB = V(0, 0, 0);
function updateBullets(dt) {
  _capA.set(player.pos.x, player.y + 0.2, player.pos.z); _capB.set(player.pos.x, player.y + player.eye - 0.12, player.pos.z);
  for (let i = bullets.length - 1; i >= 0; i--) {
    const b = bullets[i], o = b.o;
    b.v.y -= 9.8 * dt;
    const sp = b.v.length(), d = _bd.copy(b.v).divideScalar(sp), len = sp * dt;
    _bs.copy(b.p);
    let alive = true, go = len;
    const tw = rayWorld(b.p, d, true), cHit = hitC;
    if (!o.owner) {
      const h = hitEnemy(b.p, d, Math.min(tw, len));
      if (h) {
        go = h.t; alive = false;
        const at = b.p.clone().addScaledVector(d, h.t), fo = o.wpn.falloff, k = fo ? 1 - (1 - fo[2]) * clamp((b.dist + h.t - fo[0]) / (fo[1] - fo[0]), 0, 1) : 1;
        if (!o.shot.hit) { o.shot.hit = true; hits++; }
        flashHitmarker(h.zone === 'head');
        h.e.damage(o.dmg * k * b.mul, h.zone, at, d.clone(), o.wpn);
      }
    } else if (state === 'play') {
      const tp = rayCapsule(b.p, d, _capA, _capB, 0.2);
      if (tp >= 0 && tp < Math.min(tw, len)) { go = tp; alive = false; hurt(o.dmg, o.owner.pos); }
    }
    if (alive && tw < len) {
      impact(b.p.clone().addScaledVector(d, tw)); go = tw; alive = false;
      // a rifle round goes clean through a crate or a barrel and carries on, weaker
      if (o.pen && cHit && cHit.thin && !b.pierced) { b.pierced = true; b.mul = o.pen; alive = true; go = Math.max(tw, boxExit) + 0.03; hitN.copy(d); dustBurst(_c.copy(b.p).addScaledVector(d, go), 3, 0x9a8468); }
    }
    b.p.addScaledVector(d, go); b.dist += go;
    _be.copy(b.p);
    // near misses: yours make them flinch, theirs crack past your ear
    if (!o.owner) {
      for (const e of enemies) {
        if (e.dead || o.shot.near.has(e)) continue;
        _c.copy(e.j.chest).sub(_bs); const tc = clamp(_c.dot(d), 0, go);
        if (_c.lengthSq() - 2 * tc * _c.dot(d) + tc * tc < 1.5) { o.shot.near.add(e); e.suppress(0.5); }
      }
    } else if (!b.whiz) {
      _c.copy(camera.position).sub(_bs); const tc = _c.dot(d);
      if (tc > 0 && tc <= go) {
        const off = Math.sqrt(Math.max(0, _c.lengthSq() - tc * tc));
        if (off < 2.6) { b.whiz = true; _c.copy(_bs).addScaledVector(d, tc).sub(camera.position); sfx.whiz(clamp((_c.x * Math.cos(player.yaw) - _c.z * Math.sin(player.yaw)) / Math.max(off, 0.3), -1, 1)); player.supp = Math.min(1, player.supp + 0.6 - off * 0.15); }
      }
    }
    if (!alive || b.dist > 500 || b.p.y < -2) { b.m.visible = false; tracerPool.push(b.m); bullets.splice(i, 1); continue; }
    // the streak trails the round; yours starts at the muzzle and converges on the line of sight
    const tl = Math.min(b.dist, sp * 0.011), w = o.owner ? 0.008 : 0.005;
    _bs.copy(b.p).addScaledVector(d, -tl);
    if (o.off) { const k = Math.max(0, 1 - b.dist / 14); _be.addScaledVector(o.off, k); _bs.addScaledVector(o.off, Math.max(0, 1 - (b.dist - tl) / 14)); }
    let show = b.dist > 1.2;
    if (show && o.owner) { // a round coming at you is a flicker down the street, never a bar across your face
      _c.copy(camera.position).sub(_bs); const sl = _bs.distanceTo(_be), tc = clamp(_c.dot(d), 0, sl);
      show = _c.lengthSq() - 2 * tc * _c.dot(d) + tc * tc > 16;
    }
    b.m.visible = show; b.m.position.copy(_bs).add(_be).multiplyScalar(0.5); b.m.scale.set(w, w, Math.max(0.01, _bs.distanceTo(_be))); b.m.lookAt(_be);
  }
}

// ================================================================ player
const EYE = 1.7, EYE_CROUCH = 0.98, GRAV = 16, JUMP = 5.9, STEP_UP = 0.22; // the jump tops out near 1.1 m, and you mantle the last hand's width onto a ledge
// hipPos/adsPos place the model's origin in view space; adsPos puts the sight notch on the eye line
const WEAPONS = [
  { id: 'revolver', name: '.45 single action', model: 'Revolver', mag: 6, reserve: Infinity, dmg: 55, speed: 290, pellets: 1, cone: 0, cool: 0.46, hip: 0.027, adsSpread: 0.0012, fov: 50, adsRate: 13, moveAds: 2.8,
    kickView: 0.034, kickGun: 0.42, kickBack: 0.03, hipPos: [0.105, -0.105, -0.3], adsPos: [0, -0.0553, -0.46], hipYaw: 0.035, muzzle: [0, 0.03, -0.24], flash: 0.2, sway: 1, pen: 0, snd: 'pistol',
    reloadStart: 0.55, reloadEach: 0.26, rl: [0.75, 0.3, 0.5, 0.05], run: [-0.35, 0, 0.25], falloff: [25, 70, 0.7], knock: 0.9, smoke: 4 },
  { id: 'rifle', name: '.44-40 lever action', model: 'PRifle', mag: 8, reserve: 24, max: 48, dmg: 110, speed: 420, pellets: 1, cone: 0, cool: 0.8, hip: 0.042, adsSpread: 0.0005, fov: 36, adsRate: 9, moveAds: 2.2,
    kickView: 0.046, kickGun: 0.12, kickBack: 0.05, hipPos: [0.1, -0.125, -0.2], adsPos: [0, -0.0213, -0.36], hipYaw: 0.05, muzzle: [0, 0, -0.67], flash: 0.26, sway: 0.7, pen: 0.6, snd: 'rifle',
    reloadStart: 0.6, reloadEach: 0.42, rl: [0.12, 0.38, 0.6, -0.035], run: [0.12, 0.5, 0.2], knock: 1.4, smoke: 5 },
  { id: 'shotgun', name: '12 bore coach gun', model: 'PShotgun', mag: 2, reserve: 10, max: 24, dmg: 24, speed: 370, pellets: 9, cone: 0.045, cool: 0.34, hip: 0.018, adsSpread: 0.004, fov: 56, adsRate: 11, moveAds: 2.6,
    kickView: 0.08, kickGun: 0.26, kickBack: 0.07, hipPos: [0.1, -0.125, -0.22], adsPos: [0, -0.0212, -0.4], hipYaw: 0.05, muzzle: [0, 0, -0.52], flash: 0.38, sway: 0.9, pen: 0, snd: 'shotgun',
    reloadStart: 0.65, reloadEach: 0.55, rl: [0.28, 0.42, 0.3, -0.07], run: [0.12, 0.5, 0.2], falloff: [8, 30, 0.3], knock: 2.6, smoke: 7 },
];
const inv = WEAPONS.map((w) => ({ ammo: w.mag, reserve: w.reserve }));
let cur = 0, W = WEAPONS[0];
const player = {
  pos: V(0, 0, 44), vel: V(0, 0, 0), y: 0, vy: 0, air: false, jumpBuf: 0, land: 0, yaw: 0, pitch: 0, hp: 100, lastHit: -99, supp: 0,
  reload: 0, cool: 0, kick: 0, recoil: 0, recoilTo: 0, bloom: 0, bob: 0, ads: 0, aiming: false, crouch: 0, crouching: false, eye: EYE,
  spin: 0, spinTo: 0, hammer: 1, hammerTo: 1, cockT: 0, cycle: 0, open: 0, swap: null, swapK: 0, swayX: 0, swayY: 0, aimX: 0, aimY: 0, spread: 0.03,
};
const keys = {};
const guns = [];
let gun = null, gunPivot = null, gunCyl = null, gunHammer = null, gunLever = null, gunBarrels = null, muzzleLight = null, muzzleFlash = null, shake = 0, hurtFx = 0, stepPhase = 0, gunRl = 0, crossGap = -1;
const aimPoint = (out) => out.set(player.pos.x, player.y + player.eye - 0.32, player.pos.z); // where a shot at the player is aimed: the chest

function setupGun() {
  gunPivot = new THREE.Group(); camera.add(gunPivot); // turns about the eye, so the sights stay on the line of the bore
  for (const w of WEAPONS) {
    const g = T[w.model].clone(); g.traverse((o) => { o.castShadow = false; o.frustumCulled = false; });
    g.visible = false; gunPivot.add(g); guns.push(g);
  }
  gunCyl = guns[0].getObjectByName('RevCylinder'); gunHammer = guns[0].getObjectByName('RevHammer');
  gunLever = guns[1].getObjectByName('PRifleLever'); gunBarrels = guns[2].getObjectByName('PShotgunBarrels');
  muzzleLight = new THREE.PointLight(0xffb060, 0, 18, 2); muzzleLight.position.set(0.1, 0, -0.9); camera.add(muzzleLight);
  muzzleFlash = new THREE.Sprite(new THREE.SpriteMaterial({ map: flashTex, color: new THREE.Color(0xffd9a0).multiplyScalar(2.5), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false }));
  muzzleFlash.visible = false; muzzleFlash.layers.set(FX);
  equip(0);
}
function equip(i) {
  if (gun) gun.visible = false;
  cur = i; W = WEAPONS[i]; gun = guns[i]; gun.visible = state === 'play';
  gun.add(muzzleFlash); muzzleFlash.position.set(W.muzzle[0], W.muzzle[1], W.muzzle[2] - 0.03); muzzleFlash.visible = false;
  player.reload = 0; player.cycle = 0; player.bloom = 0;
  drawAmmo(true);
}
function switchTo(i) {
  if (state !== 'play' || i === cur || player.swap || i < 0 || i >= WEAPONS.length) return;
  player.swap = { to: i, t: 0, done: false }; player.reload = 0; player.aiming = keys.KeyQ || rmb;
  play(SB.cloth, { vol: 0.2 });
}

const _fx = V(0, 0, 0), _fy = V(0, 0, 0), _fz = V(0, 0, 0);
function fire() {
  const st = inv[cur];
  if (state !== 'play' || player.cool > 0 || player.swap) return;
  if (player.reload > 0) { // a partial reload can be cut short
    if (st.ammo <= 0) return;
    player.reload = 0;
    if (W.id === 'shotgun') { player.cool = 0.4; sfx.breech(); return; } // the gun has to be closed first
  }
  if (st.ammo <= 0) { sfx.dry(); player.cool = 0.25; startReload(); return; }
  st.ammo--; player.cool = W.cool; player.kick = 1; shots++;
  if (W.id === 'revolver') { player.hammer = player.hammerTo = 0; player.cockT = 0.19; }
  else if (W.id === 'rifle') player.cycle = 0.6;
  sfx.shot(W.snd); drawAmmo();
  // the round leaves along the barrel: wherever the sights have drifted when aimed, a loose cone from the hip
  camera.updateMatrixWorld(); camera.matrixWorld.extractBasis(_fx, _fy, _fz);
  const a = player.ads, sp = player.spread, ang = rand(0, 6.283), rad = Math.sqrt(rng()) * sp;
  const o = camera.position.clone(), d = _fz.clone().negate().addScaledVector(_fx, player.aimX * a + Math.cos(ang) * rad).addScaledVector(_fy, player.aimY * a + Math.sin(ang) * rad).normalize();
  gun.updateWorldMatrix(true, false);
  const mz = gun.localToWorld(V(W.muzzle[0], W.muzzle[1], W.muzzle[2])), off = mz.clone().sub(o), shot = { hit: false, near: new Set() };
  for (let i = 0; i < W.pellets; i++) {
    const pd = d.clone();
    if (W.cone) { const pa = rand(0, 6.283), pr = Math.sqrt(rng()) * W.cone; pd.addScaledVector(_fx, Math.cos(pa) * pr).addScaledVector(_fy, Math.sin(pa) * pr).normalize(); }
    spawnBullet(o, pd, { speed: W.speed * rand(0.97, 1.03), dmg: W.dmg, owner: null, pen: W.pen, wpn: W, off, shot });
  }
  muzzleLight.intensity = 60 + W.flash * 120; muzzleFlash.visible = true; muzzleFlash.scale.setScalar(rand(0.8, 1.2) * W.flash * (1 - a * 0.35)); muzzleFlash.material.rotation = rand(0, 6);
  for (let i = 0; i < W.smoke; i++) puff(mz.clone().addScaledVector(d, 0.2 + i * 0.2), 0xd8d4cc, 0.09 + i * 0.04, rand(0.7, 1.5), d.clone().multiplyScalar(2.6 - i * 0.35).add(V(rand(-0.3, 0.3), 0.35, rand(-0.3, 0.3))), 3.2, 0.17 * (1 - a * 0.4));
  // the muzzle climbs and most of it settles back; a little stays with you
  player.recoilTo += W.kickView + (1 - a) * 0.012; player.pitch = clamp(player.pitch + W.kickView * 0.2, -1.45, 1.45); player.yaw += rand(-1, 1) * W.kickView * 0.15; player.bloom = Math.min(0.05, player.bloom + 0.028);
  shake = Math.min(1, shake + 0.15 + W.kickView * 3);
}
function startReload() {
  const st = inv[cur];
  if (player.reload > 0 || st.ammo >= W.mag || st.reserve <= 0 || state !== 'play' || player.swap || player.cycle > 0) return;
  player.reload = W.reloadStart; if (W.id === 'shotgun') { sfx.breech(); sfx.casing(W.mag - inv[cur].ammo); }
}

let dmgTimer = 0;
function hurt(dmg, from) {
  if (state !== 'play') return;
  player.hp -= dmg; player.lastHit = time; sfx.hurt(); hurtFx = 1; shake = Math.min(1, shake + dmg / 22);
  player.recoilTo += rand(-0.02, 0.03); player.yaw += rand(-0.015, 0.015); // being hit throws the aim
  if (from) {
    const dx = from.x - player.pos.x, dz = from.z - player.pos.z, sy = Math.sin(player.yaw), cy = Math.cos(player.yaw);
    const a = Math.atan2(dx * cy - dz * sy, -dx * sy - dz * cy); // bearing relative to view: 0 = ahead, + = right
    const el = $('dmgdir'); el.style.transform = `rotate(${a}rad)`; el.classList.add('show');
    clearTimeout(dmgTimer); dmgTimer = setTimeout(() => el.classList.remove('show'), 900);
  }
  drawHealth();
  if (player.hp <= 0) gameOver();
}

function updatePlayer(dt) {
  const st = inv[cur];
  const f = (keys.KeyW || keys.ArrowUp ? 1 : 0) - (keys.KeyS || keys.ArrowDown ? 1 : 0);
  const r = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
  const wantRun = (keys.ShiftLeft || keys.ShiftRight) && f > 0 && !player.aiming;
  if (wantRun && player.crouching) player.crouching = false;
  const sprint = wantRun && !player.air;
  const sp = sprint ? 7.4 : player.crouching ? 2.3 : player.aiming ? W.moveAds : 4.6;
  const sy = Math.sin(player.yaw), cy = Math.cos(player.yaw);
  let wx = -sy * f + cy * r, wz = -cy * f - sy * r;
  const l = Math.hypot(wx, wz); if (l > 0) { wx /= l; wz /= l; }
  // in the air you keep your momentum and can only nudge it
  if (!player.air) { const k = 1 - Math.exp(-dt * 11); player.vel.x += (wx * sp - player.vel.x) * k; player.vel.z += (wz * sp - player.vel.z) * k; }
  else if (l > 0) { const k = 1 - Math.exp(-dt * 1.6), keep = Math.max(Math.hypot(player.vel.x, player.vel.z), 3); player.vel.x += (wx * keep - player.vel.x) * k; player.vel.z += (wz * keep - player.vel.z) * k; }
  { // I J K L turn the view from the keyboard, for anyone without a mouse
    const tr = (keys.KeyJ ? 1 : 0) - (keys.KeyL ? 1 : 0), up = (keys.KeyI ? 1 : 0) - (keys.KeyK ? 1 : 0);
    if (tr) player.yaw += tr * 1.5 * dt; if (up) player.pitch = clamp(player.pitch + up * 0.9 * dt, -1.45, 1.45);
  }
  player.jumpBuf -= dt;
  if (player.jumpBuf > 0 && !player.air) { player.vy = JUMP; player.air = true; player.jumpBuf = 0; player.crouching = false; sfx.jump(); }
  player.pos.x += player.vel.x * dt; player.pos.z += player.vel.z * dt;
  resolveCircle(player.pos, 0.42, player.y);
  for (const e of enemies) { // nobody walks through anybody
    if (e.dead || player.y > 1.3) continue;
    const ex = player.pos.x - e.pos.x, ez = player.pos.z - e.pos.z, ed = Math.hypot(ex, ez), min = 0.42 + 0.3 * e.scale;
    if (ed < min && ed > 1e-4) { player.pos.x += (ex / ed) * (min - ed); player.pos.z += (ez / ed) * (min - ed); }
  }
  const ground = groundAt(player.pos.x, player.pos.z, player.y);
  player.inside = insideOf(player.pos.x, player.pos.z, 0.1);
  if (player.air) {
    player.vy -= GRAV * dt; player.y += player.vy * dt;
    if (player.inside && player.vy > 0 && player.y + player.eye > player.inside.ceil - 0.22) { player.y = player.inside.ceil - 0.22 - player.eye; player.vy = 0; } // head against the ceiling
    if (player.y <= ground && player.vy <= 0) {
      const hard = clamp(-player.vy / 9, 0, 1);
      player.y = ground; player.air = false; player.vy = 0; player.land = Math.max(player.land, hard); sfx.land(hard);
      player.vel.x *= 0.72; player.vel.z *= 0.72; // landing costs you a step
      if (hard > 0.45) { hitN.set(0, 1, 0); dustBurst(_a.set(player.pos.x, ground + 0.05, player.pos.z), 4); }
    }
  } else if (player.y > ground + 0.03) { player.air = true; player.vy = 0; } // walked off an edge
  else player.y = ground;
  const speed = Math.hypot(player.vel.x, player.vel.z);
  if (!player.air) {
    player.bob += speed * dt * (player.crouching ? 2.6 : 1.9);
    if (speed > 1.2 && Math.floor(player.bob / Math.PI) !== stepPhase) { stepPhase = Math.floor(player.bob / Math.PI); sfx.step(sprint, onBoards(player.pos.x, player.pos.z)); }
  }
  player.cool -= dt;
  // changing guns: the one in hand drops out of view, the next comes up
  if (player.swap) {
    const s = player.swap; s.t += dt;
    if (!s.done && s.t >= 0.2) { equip(s.to); s.done = true; }
    player.swapK = s.done ? Math.max(0, 1 - (s.t - 0.2) / 0.26) : Math.min(1, s.t / 0.2);
    if (s.t >= 0.46) { player.swap = null; player.swapK = 0; player.cool = Math.max(player.cool, 0.05); }
  }
  if (player.cockT > 0 && (player.cockT -= dt) <= 0 && inv[0].ammo > 0 && cur === 0) { sfx.cock(); player.hammerTo = 1; player.spinTo += Math.PI / 3; } // thumb the hammer back for the next round
  if (player.cycle > 0) { const c0 = player.cycle; player.cycle -= dt; if (c0 > 0.48 && player.cycle <= 0.48) { sfx.lever(); sfx.casing(); } } // work the lever
  if (player.reload > 0) {
    player.reload -= dt;
    if (player.reload <= 0 && st.ammo < W.mag && st.reserve > 0) {
      st.ammo++; st.reserve--; (W.id === 'shotgun' ? sfx.shell : sfx.load)(); drawAmmo(); if (cur === 0) player.spinTo += Math.PI / 3;
      if (st.ammo < W.mag && st.reserve > 0) player.reload = W.reloadEach;
      else { player.reload = 0; player.cool = 0.4; if (cur === 0) player.cockT = 0.15; else if (W.id === 'shotgun') sfx.breech(); else { player.cycle = 0.5; } }
    }
  } else if (cur === 0 && st.ammo > 0 && player.hammerTo === 0 && player.cockT <= 0) player.cockT = 0.12; // reload cut short
  player.crouch += ((player.crouching ? 1 : 0) - player.crouch) * (1 - Math.exp(-dt * 11));
  player.eye = EYE + (EYE_CROUCH - EYE) * player.crouch;
  const canAim = player.aiming && !sprint && player.reload <= 0 && !player.swap;
  player.ads += ((canAim ? 1 : 0) - player.ads) * (1 - Math.exp(-dt * W.adsRate));
  player.kick = Math.max(0, player.kick - dt * 5.5);
  player.recoilTo *= Math.exp(-dt * 5.5); player.recoil += (player.recoilTo - player.recoil) * (1 - Math.exp(-dt * 38));
  player.bloom = Math.max(0, player.bloom - dt * 0.07);
  player.land = Math.max(0, player.land - dt * 3.2);
  player.spin += (player.spinTo - player.spin) * (1 - Math.exp(-dt * 20));
  player.hammer += (player.hammerTo - player.hammer) * (1 - Math.exp(-dt * 28));
  player.open += ((cur === 2 && player.reload > 0 ? 1 : 0) - player.open) * (1 - Math.exp(-dt * 16));
  player.supp = Math.max(0, player.supp - dt * 0.7);
  if (time - player.lastHit > 6 && player.hp < 50) { const h = Math.round(player.hp); player.hp = Math.min(50, player.hp + dt * 5); if (Math.round(player.hp) !== h) drawHealth(); } // catch your breath
  shake = Math.max(0, shake - dt * 3.5);
  hurtFx = Math.max(0, hurtFx - dt * 1.4);
  const a = player.ads, bobA = player.air ? 0 : Math.min(1, speed / 5) * (1 - a * 0.75);
  // the sights never sit dead still: breathing, plus the roll of your walk
  const steady = (1 - player.crouch * 0.45) * (1 + Math.min(speed, 5) * 0.5) * (player.air ? 3 : 1) * 0.0027 * W.sway * (1 + player.supp * 0.8);
  player.aimX = (Math.sin(time * 0.93) * 1.3 + Math.sin(time * 2.31 + 1) * 0.5) * steady + Math.cos(player.bob) * 0.004 * bobA;
  player.aimY = (Math.sin(time * 1.37 + 2) + Math.sin(time * 2.9) * 0.35) * steady + Math.abs(Math.sin(player.bob)) * 0.004 * bobA;
  const hip = W.hip - player.crouch * 0.008 + Math.min(0.03, speed * 0.0042) + (player.air ? 0.05 : 0) + player.bloom;
  player.spread = hip + (W.adsSpread + (player.air ? 0.02 : 0) + speed * 0.001 - hip) * a;
  camera.position.set(player.pos.x + rand(-1, 1) * shake * 0.012, player.y + player.eye + Math.sin(player.bob * 2) * 0.028 * bobA - Math.sin(player.land * Math.PI) * 0.11 + rand(-1, 1) * shake * 0.012, player.pos.z);
  camera.rotation.set(clamp(player.pitch + player.recoil, -1.5, 1.5), player.yaw, Math.cos(player.bob) * 0.006 * bobA);
  const fov = 70 - a * (70 - W.fov) + (sprint ? 5 : 0);
  if (Math.abs(camera.fov - fov) > 0.05) { camera.fov += (fov - camera.fov) * (1 - Math.exp(-dt * 12)); camera.updateProjectionMatrix(); }
  // view-model: from the hip it rides low and right; aimed, the sight notch comes up onto the eye line
  gunRl += ((player.reload > 0 ? 1 : 0) - gunRl) * (1 - Math.exp(-dt * 9));
  player.swayX *= Math.exp(-dt * 9); player.swayY *= Math.exp(-dt * 9);
  const R = gunRl, h = 1 - a, lag = 1 - a * 0.8, run = (sprint ? 1 : 0) * (1 - R), air = clamp(player.vy * 0.004, -0.02, 0.02) * (player.air ? 1 : 0), sw = player.swapK;
  const lev = cur === 1 && player.cycle > 0 && player.cycle < 0.48 ? Math.sin((1 - player.cycle / 0.48) * Math.PI) : 0;
  const hp = W.hipPos, ap = W.adsPos, rl = W.rl, rn = W.run;
  gunPivot.rotation.set(player.aimY * a, -player.aimX * a, 0);
  gun.position.set(hp[0] * h + ap[0] * a + Math.cos(player.bob) * 0.005 * bobA * h - player.swayX * 0.5 * lag,
    hp[1] * h + ap[1] * a + Math.abs(Math.sin(player.bob)) * 0.006 * bobA * h - R * rl[3] - run * 0.03 + player.swayY * 0.4 * lag - air - Math.sin(player.land * Math.PI) * 0.02 * h - sw * 0.3 - lev * 0.012,
    hp[2] * h + ap[2] * a + player.kick * W.kickBack);
  gun.rotation.set(player.kick * W.kickGun * (1 - a * 0.5) + R * rl[0] + run * rn[0] - player.swayY * 1.2 * lag - sw * 0.9 - lev * 0.05, W.hipYaw * h + R * rl[1] + run * rn[1] + player.swayX * 1.6 * lag, -R * rl[2] + run * rn[2] - player.swayX * 2 * lag + lev * 0.06);
  gunCyl.rotation.z = player.spin;
  if (gunHammer) gunHammer.rotation.x = player.hammer * 0.75;
  if (gunLever) gunLever.rotation.x = lev * 0.85;
  if (gunBarrels) gunBarrels.rotation.x = -player.open * 0.6;
  muzzleLight.intensity *= Math.exp(-dt * 45);
  if (player.cool < W.cool - 0.05) muzzleFlash.visible = false;
  // hip-fire reticle opens with the cone and fades as the sights come up
  const gap = Math.round(Math.tan(player.spread + W.cone * 0.7) / Math.tan((camera.fov * Math.PI) / 360) * canvas.clientHeight * 0.5);
  if (gap !== crossGap) { crossGap = gap; $('cross').style.setProperty('--gap', gap + 'px'); }
  $('cross').style.opacity = clamp(1 - a * 2.2, 0, 1) * (sprint ? 0.35 : 1);
}

// ================================================================ townsfolk
const enemies = [];
let enemySeq = 0;
let rig = null, rigMeshes = [], rigRegions = [];
const TYPES = { // sigma: how far their aim wanders (radians); lag: how far behind a moving target their aim trails (seconds)
  gunhand: { hp: 100, walk: 1.5, run: 4.7, scale: 1, score: 100, weapon: 'Sixgun', muzzle: [0, 0.275, 0.042], label: 'Gunhand', rMin: 7, rPref: 17, rMax: 32, dmg: 20, sigma: 0.032, lag: 0.22, speed: 270, rounds: 6, reload: 3.2, snd: 'pistol' },
  bruiser: { hp: 240, walk: 1.7, run: 5.2, scale: 1.15, score: 250, weapon: 'Sledge', label: 'Bruiser', dmg: 26 },
  rifleman: { hp: 100, walk: 1.5, run: 4.4, scale: 1, score: 200, weapon: 'Rifle', muzzle: [0, 0.78, 0.02], label: 'Rifleman', rMin: 20, rPref: 36, rMax: 56, dmg: 40, sigma: 0.008, lag: 0.1, speed: 420, rounds: 5, reload: 3.6, aimT: 1.3, cycle: 1.3, volley: 1, long: true, snd: 'rifle' },
  scatter: { hp: 100, walk: 1.6, run: 4.9, scale: 1.03, score: 150, weapon: 'Scatter', muzzle: [0, 0.59, 0.022], label: 'Shotgunner', rMin: 4, rPref: 9, rMax: 20, dmg: 9, pellets: 6, cone: 0.05, sigma: 0.03, lag: 0.2, speed: 350, rounds: 2, reload: 3.0, aimT: 0.6, cycle: 0.55, volley: 2, long: true, snd: 'shotgun' },
};
const SKIN_TONES = [0xa9764f, 0x9a6844, 0x7f5435, 0xb98560, 0x5e3d27], HAIR_TONES = [0x231a14, 0x3a2a1c, 0x14110f, 0x5a4630, 0x77706a];
const OUTFITS = {
  gunhand: [
    { shirt: 0x8d8573, pants: 0x34343e, hat: 0x3a2e26, kit: ['Mask', 'Vest'], vest: 0x2b241f, mask: 0x6a1d18 },
    { shirt: 0x7a2f25, pants: 0x4b4034, hat: 0x1c1815, kit: ['Mustache', 'Poncho', 'Bandana'] },
    { shirt: 0xb5aa92, pants: 0x2e3340, hat: 0x6b5a45, kit: ['Mask', 'Vest'], vest: 0x5b4733, mask: 0x1f2b3c },
    { shirt: 0x4b5b6b, pants: 0x574739, hat: 0x2b2420, kit: ['Beard', 'Bandana'] },
    { shirt: 0x6b6a52, pants: 0x3a3029, hat: 0x8a7a60, kit: ['Mustache', 'Vest', 'Bandana'], vest: 0x3c3a36 },
  ],
  rifleman: [
    { shirt: 0x6e6352, pants: 0x2e2a28, hat: 0xb8a888, kit: ['Beard', 'Duster', 'DusterTail'], coat: 0x6e6352 },
    { shirt: 0x3e3934, pants: 0x4a4038, hat: 0x15120f, kit: ['Mask', 'Duster', 'DusterTail'], coat: 0x3e3934, mask: 0x2b2b2b },
  ],
  scatter: [
    { shirt: 0x5a5148, pants: 0x2b2a2e, hat: 0x2a2018, kit: ['Beard', 'Vest'], vest: 0x4a2f22 },
    { shirt: 0x9a8f78, pants: 0x3d3229, hat: 0x4a4238, kit: ['Mask', 'Poncho'], mask: 0x3a3226 },
  ],
  bruiser: [
    { shirt: 0x8f8d80, pants: 0x3a332c, hat: null, bald: true, sleeves: false, kit: ['Beard', 'ApronBib', 'ApronSkirt'], apron: 0x3a2a1e },
    { shirt: 0x6a3a2a, pants: 0x2c2c30, hat: null, sleeves: false, kit: ['Mustache', 'ApronBib', 'ApronSkirt'], apron: 0x2a2522 },
  ],
};
{ let n = 0; for (const t in OUTFITS) for (const o of OUTFITS[t]) { o.skin = SKIN_TONES[n % 5]; o.hair = HAIR_TONES[(n * 2 + 1) % 5]; n++; } }
const KIT_BONE = { Face: 'Head', Hair: 'Head', Mustache: 'Head', Beard: 'Head', Mask: 'Head', Vest: 'Spine1', Duster: 'Spine1', ApronBib: 'Spine1', DusterTail: 'Hips', ApronSkirt: 'Hips' };
const kitRest = {}, kitMatCache = {}, geoCache = {};
const clothMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0, envMapIntensity: 0.6 });
const LEG = 0.888; // hip to ankle, metres at scale 1

// The rig is one smooth figure. Painting it by the bone each vertex follows gives it skin, a shirt, trousers and boots.
function prepareRig(gltf) {
  rig = gltf; gltf.scene.updateMatrixWorld(true);
  const p = V(0, 0, 0);
  gltf.scene.traverse((m) => {
    if (!m.isSkinnedMesh) return;
    m.skeleton.update();
    const g = m.geometry, n = g.attributes.position.count, si = g.attributes.skinIndex, sw = g.attributes.skinWeight, reg = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      let best = 0, bw = -1;
      for (let k = 0; k < 4; k++) { const w = sw.getComponent(i, k); if (w > bw) { bw = w; best = si.getComponent(i, k); } }
      const name = m.skeleton.bones[best].name;
      m.getVertexPosition(i, p).applyMatrix4(m.matrixWorld);
      reg[i] = /Head|Neck/.test(name) ? 0 : /Hand/.test(name) ? 1 : /ForeArm/.test(name) ? 3 : /Shoulder|Arm|Spine/.test(name) ? 2 : /Foot|Toe/.test(name) ? 5 : /Leg/.test(name) && !/UpLeg/.test(name) ? (p.y < 0.36 ? 5 : 4) : /Hips/.test(name) && p.y > 1.0 && p.y < 1.06 ? 6 : 4;
    }
    rigMeshes.push(m); rigRegions.push(reg); m.material = clothMat;
  });
  for (const bn of new Set(Object.values(KIT_BONE))) {
    const b = gltf.scene.getObjectByName('mixamorig' + bn); p.setFromMatrixPosition(b.matrixWorld);
    kitRest[bn] = b.matrixWorld.clone().invert().multiply(new THREE.Matrix4().makeTranslation(p.x, p.y, p.z)); // upright, metre-scale item space -> bone space
  }
}
function outfitGeos(type, i) {
  const key = type + i; if (geoCache[key]) return geoCache[key];
  const o = OUTFITS[type][i], C = (h) => new THREE.Color(h), skin = C(o.skin), shirt = C(o.shirt);
  const cols = [skin, skin, shirt, o.sleeves === false ? skin : shirt, C(o.pants), C(0x241810), C(0x1c130d)];
  return geoCache[key] = rigMeshes.map((m, k) => {
    const src = m.geometry, g = new THREE.BufferGeometry(), reg = rigRegions[k], n = reg.length, c = new Float32Array(n * 3);
    for (const a in src.attributes) g.setAttribute(a, src.attributes[a]);
    g.setIndex(src.index); g.boundingSphere = src.boundingSphere; g.boundingBox = src.boundingBox;
    for (let j = 0; j < n; j++) { const col = cols[reg[j]], sh = reg[j] < 2 ? 1 : 0.9 + 0.2 * Math.abs(Math.sin(j * 12.9898) * 43758.5453 % 1); c[j * 3] = col.r * sh; c[j * 3 + 1] = col.g * sh; c[j * 3 + 2] = col.b * sh; }
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    return g;
  });
}
function kitMat(src, hex) {
  const key = src.name + hex;
  return kitMatCache[key] || (kitMatCache[key] = Object.assign(src.clone(), { color: new THREE.Color(hex) }));
}

const Yaxis = V(0, 1, 0), _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion(), _m1 = new THREE.Matrix4(), _ax = V(1, 0, 0);
function boneAxis(bone) { // the rig's bones do not share one lengthwise axis, so read it from the child's offset
  if (!bone.userData.axis) { const c = bone.children.find((k) => /Middle1|ForeArm|Hand$/.test(k.name)) || bone.children[0]; bone.userData.axis = c ? c.position.clone().normalize() : Yaxis.clone(); }
  return bone.userData.axis;
}
function pointBone(bone, dir, weight) {
  bone.parent.getWorldQuaternion(_q1).invert();
  _q2.setFromUnitVectors(boneAxis(bone), dir);
  bone.quaternion.slerp(_q1.multiply(_q2), weight);
}
function rotWorld(bone, axis, angle) { // turn a bone about a world axis, on top of whatever pose it is in
  bone.parent.getWorldQuaternion(_q1);
  _q2.setFromAxisAngle(axis, angle);
  bone.quaternion.premultiply(_q3.copy(_q1).invert().multiply(_q2).multiply(_q1));
}
const glintMat = new THREE.SpriteMaterial({ map: flashTex, color: new THREE.Color(0xffffff).multiplyScalar(3), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false });

// ---- getting around: a handful of waypoints in the street, alleys and back lots
const nav = { nodes: [], adj: [], walls: [], covers: [] };
function walkClear(ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, PAD = 0.3;
  for (const c of nav.walls) {
    let t0 = 0, t1 = 1, a, b;
    if (Math.abs(dx) < 1e-9) { if (ax < c.minX - PAD || ax > c.maxX + PAD) continue; }
    else { a = (c.minX - PAD - ax) / dx; b = (c.maxX + PAD - ax) / dx; if (a > b) [a, b] = [b, a]; t0 = Math.max(t0, a); t1 = Math.min(t1, b); if (t0 > t1) continue; }
    if (Math.abs(dz) < 1e-9) { if (az < c.minZ - PAD || az > c.maxZ + PAD) continue; }
    else { a = (c.minZ - PAD - az) / dz; b = (c.maxZ + PAD - az) / dz; if (a > b) [a, b] = [b, a]; t0 = Math.max(t0, a); t1 = Math.min(t1, b); if (t0 > t1) continue; }
    return false;
  }
  return true;
}
function buildNav() {
  nav.walls = colliders.filter((c) => c.h > 1.3 && Math.max(c.maxX - c.minX, c.maxZ - c.minZ) > 0.9);
  for (const c of colliders) c.thin = c.h <= 1.0 && Math.max(c.maxX - c.minX, c.maxZ - c.minZ) <= 0.9; // crates and barrels: a rifle round goes through
  nav.covers = colliders.filter((c) => c.h >= 0.6 && c.h <= 1.2 && Math.min(c.maxX - c.minX, c.maxZ - c.minZ) > 0.6 && Math.max(c.maxX - c.minX, c.maxZ - c.minZ) < 3)
    .map((c) => ({ c, x: (c.minX + c.maxX) / 2, z: (c.minZ + c.maxZ) / 2, hx: (c.maxX - c.minX) / 2, hz: (c.maxZ - c.minZ) / 2, by: null }));
  const zs = [-50, -37.5, -25, -12.5, 0, 12.5, 25, 37.5, 50], pts = [];
  for (const z of zs) { pts.push([0, z], [-27, z], [27, z]); }
  for (const s of [-1, 1]) for (const z of [-12.5, 12.5, -37.5, 37.5, -50, 50]) pts.push([s * 15, z], [s * 21, z]);
  for (const s of [-1, 1]) for (const z of zs) pts.push([s * 7, z]);
  for (const b of buildings) pts.push([b.door.x + b.side * 1.1, b.z], [b.cx, b.z]); // just inside each door, and the middle of the room
  nav.nodes = pts.filter(([x, z]) => !inCollider(x, z, 0.7)).map(([x, z]) => ({ x, z }));
  nav.adj = nav.nodes.map((a) => nav.nodes.map((b) => (a !== b && walkClear(a.x, a.z, b.x, b.z) ? Math.hypot(a.x - b.x, a.z - b.z) : 0)));
}
function navNext(ax, az, bx, bz) { // the next point to walk to on the way from a to b; null means go straight there
  if (walkClear(ax, az, bx, bz)) return null;
  const N = nav.nodes.length, dist = new Float32Array(N).fill(Infinity), from = new Int16Array(N).fill(-1), done = new Uint8Array(N), end = new Float32Array(N);
  for (let i = 0; i < N; i++) { const n = nav.nodes[i]; if (walkClear(ax, az, n.x, n.z)) dist[i] = Math.hypot(n.x - ax, n.z - az); end[i] = walkClear(n.x, n.z, bx, bz) ? Math.hypot(n.x - bx, n.z - bz) : Infinity; }
  let best = -1, bestCost = Infinity;
  for (;;) {
    let u = -1; for (let i = 0; i < N; i++) if (!done[i] && dist[i] < Infinity && (u < 0 || dist[i] < dist[u])) u = i;
    if (u < 0) break; done[u] = 1;
    if (dist[u] + end[u] < bestCost) { bestCost = dist[u] + end[u]; best = u; }
    for (let v = 0; v < N; v++) { const w = nav.adj[u][v]; if (w && dist[u] + w < dist[v]) { dist[v] = dist[u] + w; from[v] = u; } }
  }
  if (best < 0) return null;
  const path = []; for (let u = best; u >= 0; u = from[u]) path.unshift(nav.nodes[u]);
  if (path.length > 1 && Math.hypot(path[0].x - ax, path[0].z - az) < 0.9) return path[1];
  return path.length === 1 && Math.hypot(path[0].x - ax, path[0].z - az) < 0.3 ? null : path[0];
}
// only a few of them shoot at once; the rest keep their heads down and move up
const tokens = new Set();
function takeToken(e) { if (tokens.has(e)) return true; if (tokens.size >= Math.min(2 + Math.floor(wave / 3), 4)) return false; tokens.add(e); return true; }
function coverSpot(cv, P, out) { // the point on the far side of a piece of cover from P
  const dx = cv.x - P.x, dz = cv.z - P.z, d = Math.hypot(dx, dz) || 1, ux = dx / d, uz = dz / d;
  const reach = Math.min(cv.hx / Math.max(Math.abs(ux), 1e-3), cv.hz / Math.max(Math.abs(uz), 1e-3)) + 0.55;
  return out.set(cv.x + ux * reach, 0, cv.z + uz * reach);
}

const _los1 = V(0, 0, 0), _los2 = V(0, 0, 0);
class Enemy {
  constructor(type, x, z) {
    const d = TYPES[type], oi = (rng() * OUTFITS[type].length) | 0, o = OUTFITS[type][oi];
    Object.assign(this, {
      type, def: d, outfit: o, hp: d.hp + (type === 'bruiser' ? Math.floor(wave / 4) * 40 : 0), scale: d.scale * rand(0.97, 1.03), dead: false, t: 0,
      aim: 0, aimW: 0, flinch: 0, flinchSide: 0, stun: 0, crouchW: 0, kick: 0, mode: 'move', cover: null, goalT: 0, hideT: 0, burst: 0, bursts: 0, noLos: 0, los: false, losT: 0,
      navT: 0, way: null, stuck: 0, detour: 0, detourDir: 1, glint: null, lockAt: null, fallDir: -1, dropped: null, stepT: 0, push: 0,
      supp: 0, limp: 0, dip: 0, hurtArm: 0, rounds: d.rounds || 0, reloadT: 0, aimHeld: 0, lastSeen: -99, lead: rand(0.3, 0.9), volley: 0, pool: null, blind: null,
    });
    this.id = ++enemySeq; this.pos = V(x, 0, z); this.goal = V(x, 0, z); this.headPos = V(x, 1.68 * this.scale, z); this.track = aimPoint(V(0, 0, 0)); this.kv = V(0, 0, 0);
    this.root = new THREE.Group(); this.root.rotation.order = 'YXZ';
    this.body = cloneSkinned(rig.scene); this.body.scale.setScalar(this.scale); this.root.add(this.body);
    const geos = outfitGeos(type, oi); let gi = 0;
    this.body.traverse((m) => { if (m.isSkinnedMesh) { m.geometry = geos[gi++]; m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false; } });
    const bone = (n) => this.body.getObjectByName('mixamorig' + n);
    this.b = {
      head: bone('Head'), neck: bone('Neck'), spine0: bone('Spine'), spine: bone('Spine1'), chest: bone('Spine2'), hips: bone('Hips'),
      rArm: bone('RightArm'), rFore: bone('RightForeArm'), rHand: bone('RightHand'), lArm: bone('LeftArm'), lFore: bone('LeftForeArm'),
      lUpLeg: bone('LeftUpLeg'), lLeg: bone('LeftLeg'), lFoot: bone('LeftFoot'), rUpLeg: bone('RightUpLeg'), rLeg: bone('RightLeg'), rFoot: bone('RightFoot'),
    };
    { // hit zones: capsules strung between the joints, so a round has to actually meet a limb, the trunk or the head
      const J = () => V(0, 0, 0), j = this.j = { head: J(), top: J(), neck: J(), hips: J(), chest: J(), lSh: J(), lEl: J(), lHa: J(), rSh: J(), rEl: J(), rHa: J(), lHip: J(), lKn: J(), lFt: J(), rHip: J(), rKn: J(), rFt: J() }, B = this.b;
      this.zones = [{ k: 'head', a: j.head, b: j.top, r: 0.105 }, { k: 'torso', a: j.hips, b: j.neck, r: 0.17 },
        { k: 'arm', a: j.lSh, b: j.lEl, r: 0.055 }, { k: 'arm', a: j.lEl, b: j.lHa, r: 0.048 }, { k: 'arm', a: j.rSh, b: j.rEl, r: 0.055 }, { k: 'arm', a: j.rEl, b: j.rHa, r: 0.048 },
        { k: 'leg', a: j.lHip, b: j.lKn, r: 0.085 }, { k: 'leg', a: j.lKn, b: j.lFt, r: 0.062 }, { k: 'leg', a: j.rHip, b: j.rKn, r: 0.085 }, { k: 'leg', a: j.rKn, b: j.rFt, r: 0.062 }];
      this.jb = [[j.head, B.head], [j.neck, B.neck], [j.hips, B.hips], [j.lSh, B.lArm], [j.lEl, B.lFore], [j.lHa, bone('LeftHand')], [j.rSh, B.rArm], [j.rEl, B.rFore], [j.rHa, B.rHand],
        [j.lHip, B.lUpLeg], [j.lKn, B.lLeg], [j.lFt, B.lFoot], [j.rHip, B.rUpLeg], [j.rKn, B.rLeg], [j.rFt, B.rFoot]];
    }
    const dress = (it) => it.traverse((m) => {
      if (!m.isMesh) return;
      const hex = { skin: o.skin, hair: o.hair, vest: o.vest, coat: o.coat, apron: o.apron, mask: o.mask, felt: o.hat }[m.material.name];
      if (hex !== undefined && hex !== null) m.material = kitMat(m.material, hex);
      m.castShadow = true; m.frustumCulled = false;
    });
    const wear = (name, b, x0, y0, z0, rx = 0, ry = 0, rz = 0) => { // hand-placed, in the bone's own centimetres
      const it = T[name].clone(); it.scale.setScalar(100); it.position.set(x0, y0, z0); it.rotation.set(rx, ry, rz); dress(it); b.add(it); return it;
    };
    const kit = (name, squash = 1) => { // modelled upright around the bone's rest position
      const it = T[name].clone(), bn = KIT_BONE[name];
      _m1.compose(it.position, it.quaternion, _a.set(it.scale.x, it.scale.y * squash, it.scale.z)).premultiply(kitRest[bn]).decompose(it.position, it.quaternion, it.scale);
      dress(it); bone(bn).add(it); return it;
    };
    kit('Face');
    if (!o.bald) kit('Hair', o.hat ? 0.62 : 1);
    this.hat = o.hat ? wear('Hat', this.b.head, 0, 13.5, 1.5, -0.12, 0, rand(-0.07, 0.07)) : null;
    for (const name of o.kit) {
      if (KIT_BONE[name]) kit(name);
      else if (name === 'Poncho') wear('Poncho', this.b.chest, 0, 17, 0.5);
      else if (name === 'Bandana') wear('Bandana', this.b.neck, 0, 3, 1.5);
    }
    wear('Gunbelt', this.b.hips, 0, 2, 0.5, 0.08);
    const hx = boneAxis(this.b.rHand);
    this.weapon = wear(d.weapon, this.b.rHand, hx.x * 8, hx.y * 8, hx.z * 8);
    this.weapon.quaternion.setFromUnitVectors(Yaxis, hx);
    this.pose = ['head', 'spine0', 'spine', 'rArm', 'rFore', 'rHand', 'lArm', 'lFore', 'lUpLeg', 'lLeg', 'lFoot', 'rUpLeg', 'rLeg', 'rFoot'].map((k) => ({ b: this.b[k], base: this.b[k].quaternion.clone(), out: null }));
    this.mixer = new THREE.AnimationMixer(this.body);
    this.act = {};
    for (const n of ['idle', 'walk', 'run']) { const a = this.mixer.clipAction(THREE.AnimationClip.findByName(rig.animations, n)); a.play(); a.setEffectiveWeight(n === 'run' ? 1 : 0); this.act[n] = a; }
    this.mixer.update(rand(0, 1));
    this.w = { idle: 0, walk: 0, run: 1 };
    this.strafe = rng() < 0.5 ? -1 : 1; this.strafeT = rand(1, 3);
    this.bold = rng() < 0.3; // some never bother with cover
    this.kneeL = rand(0.35, 1.0); this.kneeR = rand(0.35, 1.0); this.twist = rand(-0.3, 0.3); this.armL = rand(0, 1); this.armR = rand(0, 1);
    this.root.position.copy(this.pos); this.root.rotation.y = Math.atan2(player.pos.x - x, player.pos.z - z);
    scene.add(this.root); this.root.updateMatrixWorld(true); this.syncJoints();
  }
  syncJoints() {
    const j = this.j;
    for (const [v, bn] of this.jb) v.setFromMatrixPosition(bn.matrixWorld);
    j.top.copy(j.head).sub(j.neck).normalize().multiplyScalar(0.11 * this.scale).add(j.head); j.chest.copy(j.hips).lerp(j.neck, 0.6);
    this.headPos.copy(j.head); this.headPos.y += 0.09 * this.scale;
  }
  suppress(k) { // a round going past: aim goes to pieces, and most of them get their heads down
    this.supp = Math.min(1, this.supp + k);
    if (this.type === 'bruiser') return;
    if (this.mode === 'fire' && this.cover && rng() < 0.6) { tokens.delete(this); if (this.glint) { this.root.remove(this.glint); this.glint = null; } this.mode = 'hide'; this.hideT = rand(0.7, 1.6); }
    else if ((this.mode === 'open' || (this.mode === 'fire' && !this.cover)) && !this.bold && rng() < 0.5) { tokens.delete(this); if (this.glint) { this.root.remove(this.glint); this.glint = null; } this.mode = 'move'; this.goalT = 0; }
  }
  // The mixer writes a bone only when its animated value changes, so the procedural layer has to be
  // lifted off again wherever the mixer left last frame's result in place.
  seat() { for (const p of this.pose) { if (p.out && p.b.quaternion.equals(p.out)) p.b.quaternion.copy(p.base); else p.base.copy(p.b.quaternion); } }
  seal() { for (const p of this.pose) (p.out || (p.out = new THREE.Quaternion())).copy(p.b.quaternion); }
  release() { if (this.cover) { this.cover.by = null; this.cover = null; } tokens.delete(this); if (this.glint) { this.root.remove(this.glint); this.glint = null; } }
  remove() { this.release(); scene.remove(this.root); if (this.dropped) for (const dr of this.dropped) scene.remove(dr.o); if (this.pool) scene.remove(this.pool); }
  // choose somewhere to fight from: the nearest free cover at a sensible range, else open ground
  pickGoal() {
    const d = this.def, P = player.pos, pref = Math.max(d.rMin + 2, d.rPref - this.push * 4);
    if (this.cover) { this.cover.by = null; this.cover = null; }
    if (this.bold) return;
    let best = null, bs = Infinity;
    for (const cv of nav.covers) {
      if (cv.by) continue;
      const s = coverSpot(cv, P, _b), dp = Math.hypot(s.x - P.x, s.z - P.z), de = Math.hypot(s.x - this.pos.x, s.z - this.pos.z);
      if (cv === this.blind || dp < d.rMin || dp > d.rMax || de > 42 || inCollider(s.x, s.z, 0.3) || Math.abs(s.x) > ARENA.x || Math.abs(s.z) > ARENA.z) continue;
      if (!clearLine(_los1.set(s.x, 1.55, s.z), _los2.set(P.x, player.y + player.eye - 0.2, P.z))) continue; // no use hiding where you cannot shoot from
      const score = de + Math.abs(dp - pref) * 0.9 + rand(0, 7);
      if (score < bs) { bs = score; best = cv; }
    }
    if (best) { this.cover = best; best.by = this; coverSpot(best, P, this.goal); }
  }
  steer(tx, tz, dt) {
    this.navT -= dt;
    if (this.navT <= 0 || (this.way && Math.hypot(this.way.x - this.pos.x, this.way.z - this.pos.z) < 0.8)) { this.navT = 0.5; this.way = navNext(this.pos.x, this.pos.z, tx, tz); }
    const gx = (this.way ? this.way.x : tx) - this.pos.x, gz = (this.way ? this.way.z : tz) - this.pos.z, gd = Math.hypot(gx, gz) || 1;
    return [gx / gd, gz / gd];
  }
  damage(dmg, zone, at, dir, wpn) {
    this.hp -= zone === 'head' ? 1e4 : dmg * (zone === 'torso' ? 1 : zone === 'arm' ? 0.55 : 0.6);
    sfx.flesh(at); bloodPuff(at, dir); this.supp = 1;
    if (zone !== 'head') { if (this.hp - dmg * 0.55 > 0) sfx.grunt(this.pos); else sfx.groan(this.pos); }
    const ry = this.root.rotation.y;
    this.flinch = 0.32; this.flinchSide = clamp((dir.x * Math.cos(ry) - dir.z * Math.sin(ry)) * 2 + rand(-0.3, 0.3), -1, 1);
    if (this.hp <= 0) return this.die(zone, dir, wpn);
    this.stun = zone === 'leg' ? 0.8 : 0.45;
    if (zone === 'leg') { this.limp = Math.min(0.6, this.limp + 0.4); this.dip = 1; } // a leg hit staggers them and they limp from then on
    if (zone === 'arm') this.hurtArm = 1;                                              // an arm hit ruins their shooting for a while
    if (this.mode === 'fire') { this.aim = Math.max(this.aim, rand(0.5, 0.9)); this.aimHeld = 0; this.lockAt = null; }
    else if (this.mode === 'open' && !this.bold) { this.mode = 'move'; this.goalT = 0; }
  }
  die(zone, dir, wpn) {
    const head = zone === 'head', ry = this.root.rotation.y, fwd = dir.x * Math.sin(ry) + dir.z * Math.cos(ry), side = dir.x * Math.cos(ry) - dir.z * Math.sin(ry);
    this.dead = true; this.t = 0; this.release(); sfx.bodyfall(this.pos);
    for (const a of Object.values(this.act)) a.paused = true;
    // a round from the front puts them on their back, one from behind on their face; the push depends on what hit them
    this.fallDir = (fwd < 0 ? rng() < 0.85 : rng() < 0.15) ? -1 : 1; if (zone === 'leg' && rng() < 0.5) this.fallDir = 1;
    this.twist = clamp(side * 0.7, -0.5, 0.5) + rand(-0.15, 0.15);
    this.kv.set(dir.x, 0, dir.z).multiplyScalar(wpn ? wpn.knock : 0.8);
    // the weapon leaves the hand
    const w = this.weapon; w.updateWorldMatrix(true, false); scene.attach(w);
    this.dropped = [{ o: w, floor: 0.03, vy: 1.2, v: V(rand(-0.6, 0.6), 0, rand(-0.6, 0.6)), q: new THREE.Quaternion().setFromAxisAngle(Yaxis, rand(0, 6.28)).multiply(new THREE.Quaternion().setFromAxisAngle(_ax.set(1, 0, 0), Math.PI / 2)), rest: false }];
    if (head && this.hat) { // and a head shot takes the hat with it
      const h = this.hat, away = V(this.pos.x - player.pos.x, 0, this.pos.z - player.pos.z).normalize();
      h.updateWorldMatrix(true, false); scene.attach(h);
      this.dropped.push({ o: h, floor: 0.02, vy: 3.4, v: away.multiplyScalar(rand(1.5, 2.6)).add(V(rand(-0.6, 0.6), 0, rand(-0.6, 0.6))), q: new THREE.Quaternion().setFromAxisAngle(Yaxis, rand(0, 6.28)), rest: false, spin: rand(4, 9) });
    }
    const now = time * 1000; // game time, so a run plays the same stepped by an agent as it does live
    combo = now - lastKill < 3500 ? Math.min(combo + 1, 8) : 1; lastKill = now;
    score += (this.def.score + (head ? 50 : 0)) * combo; kills++;
    $('score').textContent = score.toLocaleString();
    feed(`${this.def.label} decommissioned${head ? ' · head' : ''}${combo > 1 ? ` ×${combo}` : ''}`);
    if (rng() < (player.hp < 50 ? 0.32 : 0.15)) spawnTonic(this.pos);
    else if (rng() < (this.def.long ? 0.8 : 0.22)) spawnTonic(this.pos, 'ammo');
  }
  crouchPose(thL, thR, lean) {
    const b = this.b, ax = _ax.set(1, 0, 0).applyQuaternion(this.root.quaternion);
    rotWorld(b.lUpLeg, ax, -thL); rotWorld(b.lLeg, ax, 2 * thL); rotWorld(b.lFoot, ax, -thL);
    rotWorld(b.rUpLeg, ax, -thR); rotWorld(b.rLeg, ax, 2 * thR); rotWorld(b.rFoot, ax, -thR);
    this.body.position.y = -LEG * this.scale * (1 - Math.cos(Math.max(thL, thR)));
    if (lean) rotWorld(b.spine0, ax, lean);
    return ax;
  }
  updateDead(dt) {
    const b = this.b, t = (this.t += dt), back = this.fallDir < 0;
    this.seat(); // back to the frozen stride, then build the collapse on top of it
    const buckle = smooth(0, 0.32, t), fall = Math.pow(clamp((t - 0.1) / 0.62, 0, 1), 2.2), down = smooth(0.55, 0.95, t);
    // knees give way first, each differently; then the body goes over and the limbs come to rest
    const kL = buckle * this.kneeL * (back ? 1 - down * 0.35 : 1 - fall * 0.85), kR = buckle * this.kneeR * (back ? 1 - down * 0.35 : 1 - fall * 0.85);
    const ax = this.crouchPose(kL, kR, (back ? -0.3 : 0.4) * buckle * (1 - down * 0.7));
    rotWorld(b.head, ax, (back ? -0.45 : 0.3) * buckle);
    this.root.rotation.x = this.fallDir * fall * 1.5; this.root.rotation.z = fall * this.twist;
    this.pos.addScaledVector(this.kv, dt); this.kv.multiplyScalar(Math.exp(-dt * 5)); resolveCircle(this.pos, 0.3);
    this.root.position.set(this.pos.x, fall * 0.12 * this.scale - Math.max(0, t - 11) * 0.2, this.pos.z);
    if (t > 1.4 && t < 11) { // and the dust darkens under them
      if (!this.pool) { this.root.updateMatrixWorld(true); _c.setFromMatrixPosition(b.spine.matrixWorld); this.pool = new THREE.Mesh(poolGeo, poolMat); this.pool.position.set(_c.x + rand(-0.12, 0.12), 0.045, _c.z + rand(-0.12, 0.12)); this.pool.rotation.y = rand(0, 6); this.pool.renderOrder = 2; this.pool.layers.set(FX); scene.add(this.pool); }
      this.pool.scale.setScalar(0.15 + 0.5 * (1 - Math.exp(-(t - 1.4) / 3)));
    } else if (this.pool && t >= 11) this.pool.position.y -= dt * 0.02;
    const q = this.root.quaternion, w = Math.min(1, buckle * 1.2);
    this.root.updateMatrixWorld(true);
    for (const [arm, fore, side, sp] of [[b.lArm, b.lFore, 1, this.armL], [b.rArm, b.rFore, -1, this.armR]]) {
      const dir = _a.set(side * (0.25 + sp * 0.9 * fall), -1 + sp * 0.5 * fall, back ? 0.05 : 0.2).normalize().applyQuaternion(q);
      pointBone(arm, dir, w); arm.updateMatrixWorld(true);
      pointBone(fore, _b.set(side * (0.1 + sp * 0.6 * fall), -1 + sp * 1.2 * fall, 0.25).normalize().applyQuaternion(q), w);
    }
    for (const dr of this.dropped) {
      if (!dr.rest) {
        dr.vy -= 12 * dt; dr.o.position.addScaledVector(dr.v, dt); dr.o.position.y += dr.vy * dt;
        if (dr.spin && dr.vy > -2.5) dr.o.rotateOnWorldAxis(_ax.set(1, 0, 0).applyQuaternion(q), -dr.spin * dt); else dr.o.quaternion.slerp(dr.q, Math.min(1, dt * 7));
        if (dr.o.position.y <= dr.floor) { dr.o.position.y = dr.floor; dr.o.quaternion.copy(dr.q); dr.rest = true; }
      }
      if (t > 11) dr.o.position.y -= dt * 0.2;
    }
    this.seal();
    return t < 12.5;
  }
  update(dt) {
    if (this.dead) return this.updateDead(dt);
    const b = this.b, d = this.def, P = player.pos;
    this.t += dt;
    const dx = P.x - this.pos.x, dz = P.z - this.pos.z, dist = Math.hypot(dx, dz) || 1, nx = dx / dist, nz = dz / dist;
    const eye = V(this.pos.x, 1.47 * this.scale, this.pos.z), target = aimPoint(V(0, 0, 0));
    if ((this.losT -= dt) <= 0) { this.los = dist < 95 && clearLine(eye, target); this.losT = rand(0.1, 0.18); }
    if (this.los) { this.track.lerp(target, 1 - Math.exp(-dt / (d.lag || 0.2))); this.lastSeen = time; } // their idea of where you are trails the truth
    this.supp = Math.max(0, this.supp - dt * 0.35); this.hurtArm = Math.max(0, this.hurtArm - dt * 0.12); this.dip = Math.max(0, this.dip - dt * 1.8);
    if (this.reloadT > 0 && this.mode !== 'fire') { // thumbing rounds in, somewhere safe if they can find it
      const r0 = this.reloadT; this.reloadT -= dt;
      if (Math.floor(r0 / 0.55) !== Math.floor(this.reloadT / 0.55) && dist < 28) sfx.loadAt(this.pos);
      if (this.reloadT <= 0) this.rounds = d.rounds;
    }
    let mx = 0, mz = 0, run = false, aiming = false, crouch = 0, faceMove = false;
    const before = this.pos.clone();
    this.stun = Math.max(0, this.stun - dt);

    if (this.type === 'bruiser') {
      if (dist > 1.8) { [mx, mz] = this.steer(P.x, P.z, dt); run = dist > 3.2; faceMove = dist > 5; }
      this.hideT -= dt;
      if (dist < 2.5 && this.hideT <= 0 && this.aim <= 0) { this.aim = 0.5; sfx.swing(); }
      if (this.aim > 0) { this.aim -= dt; aiming = true; mx *= 0.2; mz *= 0.2; if (this.aim <= 0) { this.hideT = 1.0; if (dist < 3.0 && Math.abs(player.y) < 1.4) { hurt(d.dmg, this.pos); sfx.thud(); } } }
    } else if (this.mode === 'move') {
      if ((this.goalT -= dt) <= 0) {
        this.goalT = rand(0.8, 1.6);
        if (this.cover) { coverSpot(this.cover, P, this.goal); const gp = Math.hypot(this.goal.x - P.x, this.goal.z - P.z); if (gp < d.rMin || gp > d.rMax) this.pickGoal(); } // the fight has moved on
        else this.pickGoal();
      }
      if (this.cover) {
        const gd = Math.hypot(this.goal.x - this.pos.x, this.goal.z - this.pos.z);
        if (gd < 0.5) { this.mode = 'hide'; this.hideT = rand(0.25, 0.9); this.bursts = 2 + ((rng() * 3) | 0); }
        else { [mx, mz] = this.steer(this.goal.x, this.goal.z, dt); run = gd > 2.5; faceMove = true; }
      } else if (dist > d.rPref - this.push * 3 || !this.los) { [mx, mz] = this.steer(P.x, P.z, dt); run = dist > d.rPref + 4 || !this.los; faceMove = true; }
      else { this.mode = 'open'; this.hideT = rand(0.15, 0.6); }
      if (this.los && dist < 8 && this.mode === 'move') { this.release(); this.mode = 'open'; this.hideT = 0.05; } // caught in the open up close: shoot now
    } else if (this.mode === 'hide') {
      crouch = 1; this.hideT -= dt;
      const cd = Math.hypot(this.cover.x - P.x, this.cover.z - P.z);
      if (cd < 5.5 || cd > d.rMax + 8) { this.release(); this.mode = dist < 8 ? 'open' : 'move'; this.goalT = 0; this.hideT = 0.1; } // flushed out, or left behind
      else {
        coverSpot(this.cover, P, this.goal); // shuffle round to keep the cover between us
        const gx = this.goal.x - this.pos.x, gz = this.goal.z - this.pos.z, gd = Math.hypot(gx, gz);
        if (gd > 0.25) { mx = (gx / gd) * 0.8; mz = (gz / gd) * 0.8; }
        if (this.hideT <= 0) { if (this.reloadT <= 0 && takeToken(this)) { this.mode = 'fire'; this.startAim(target); } else this.hideT = rand(0.2, 0.5); }
      }
    } else if (this.mode === 'open') {
      this.hideT -= dt;
      if (this.reloadT > 0 && !this.bold && !this.cover && this.goalT <= 0) { this.goalT = 3; this.pickGoal(); if (this.cover) this.mode = 'move'; }
      if ((this.strafeT -= dt) <= 0) { this.strafe *= -1; this.strafeT = rand(1.2, 3.5); }
      mx = -nz * this.strafe * 0.7; mz = nx * this.strafe * 0.7;
      if (dist < d.rMin) { mx -= nx * 0.8; mz -= nz * 0.8; } else if (dist > d.rPref) { mx += nx * 0.7; mz += nz * 0.7; }
      if (!this.los || dist > d.rMax) { this.mode = 'move'; this.goalT = Math.min(this.goalT, 0.4); }
      else if (this.hideT <= 0) { if (this.reloadT <= 0 && takeToken(this)) { this.mode = 'fire'; this.startAim(target); } else this.hideT = rand(0.2, 0.5); }
    } else { // fire: stand, level the gun, let off the volley, get down again
      aiming = true;
      if (!this.cover && !d.long) { mx = -nz * this.strafe * 0.35; mz = nx * this.strafe * 0.35; }
      const ready = this.stun <= 0 && this.crouchW < 0.35;
      if (ready) { this.aim -= dt; this.aimHeld += dt; }
      if (this.type === 'rifleman') {
        if (this.aim <= 0.3 && !this.lockAt) this.lockAt = this.track.clone().addScaledVector(player.vel, (dist / d.speed) * this.lead); // commits to a point a moment before the shot: move and it misses
        if (!this.glint && this.aim < 1.2) { this.glint = new THREE.Sprite(glintMat); this.glint.layers.set(FX); this.glint.position.set(0, 1.5, 0.5); this.root.add(this.glint); }
        if (this.glint) this.glint.scale.setScalar((0.25 + 0.5 * (1 - this.aim / 1.3)) * (0.8 + 0.2 * Math.sin(time * 40)) * clamp(dist / 20, 0.6, 2));
      }
      // out of sight is not out of danger: for a couple of seconds they keep putting rounds where they last saw you
      const lost = ready && this.aimHeld > 0.45 && !this.los && time - this.lastSeen > 2.2;
      let done = lost;
      if (!done && this.aim <= 0 && ready) {
        this.shoot(dist);
        if (--this.burst > 0 && this.rounds > 0) { this.aim = d.cycle || rand(0.36, 0.62); this.lockAt = null; }
        else done = true;
      }
      if (done) {
        tokens.delete(this); if (this.glint) { this.root.remove(this.glint); this.glint = null; }
        const pace = Math.max(0.55, 1 - wave * 0.04);
        if (this.rounds <= 0) this.reloadT = d.reload;
        if (lost) { this.blind = this.cover; this.release(); this.mode = 'move'; this.goalT = 0; this.push++; } // lost you: come round for another angle
        else if (this.cover) { if (--this.bursts <= 0) { this.release(); this.mode = 'move'; this.goalT = 0; this.push++; } else { this.mode = 'hide'; this.hideT = rand(1.4, 3.0) * pace; } }
        else { this.mode = 'open'; this.hideT = rand(1.0, 2.2) * pace; }
      }
    }
    if (this.detour > 0) { this.detour -= dt; const tx = -mz * this.detourDir, tz = mx * this.detourDir; mx = tx * 0.9 + mx * 0.2; mz = tz * 0.9 + mz * 0.2; }
    const sp = (run ? d.run : d.walk) * (this.stun > 0 ? 0.15 : 1) * (1 - this.limp);
    this.pos.x += mx * sp * dt; this.pos.z += mz * sp * dt;
    for (const o of enemies) {
      if (o === this || o.dead) continue;
      const ex = this.pos.x - o.pos.x, ez = this.pos.z - o.pos.z, ed = Math.hypot(ex, ez), min = 0.5 * (this.scale + o.scale);
      if (ed < min && ed > 1e-4) { this.pos.x += (ex / ed) * (min - ed) * 0.5; this.pos.z += (ez / ed) * (min - ed) * 0.5; }
    }
    resolveCircle(this.pos, 0.4 * this.scale);
    const moved = this.pos.distanceTo(before), want = Math.hypot(mx, mz) * sp * dt;
    if (want > 1e-5 && moved < want * 0.35) { this.stuck += dt; if (this.stuck > 0.25 && this.detour <= 0) { this.detour = rand(0.8, 1.6); this.detourDir = rng() < 0.5 ? -1 : 1; this.stuck = 0; this.navT = 0; } }
    else this.stuck = Math.max(0, this.stuck - dt);
    // face where you run, otherwise face the marshal
    let dy = (faceMove && want > 1e-5 ? Math.atan2(mx, mz) : Math.atan2(dx, dz)) - this.root.rotation.y; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.root.rotation.y += dy * Math.min(1, dt * (faceMove ? 9 : 6.5));

    // locomotion blend, driven by ground speed so feet do not slide
    const v = moved / Math.max(dt, 1e-4), tw = { idle: v < 0.25 ? 1 : 0, walk: v >= 0.25 && !run ? 1 : 0, run: run && v >= 0.25 ? 1 : 0 };
    for (const n in tw) { this.w[n] += (tw[n] - this.w[n]) * Math.min(1, dt * 8); this.act[n].setEffectiveWeight(this.w[n]); }
    this.act.walk.timeScale = clamp(v / (1.45 * this.scale), 0.5, 1.6); this.act.run.timeScale = clamp(v / (4.6 * this.scale), 0.7, 1.4);
    this.mixer.update(dt); this.seat();
    if (run && v > 2 && dist < 26 && (this.stepT -= dt) <= 0) { this.stepT = 0.31; sfx.stepAt(this.pos); }
    this.root.position.copy(this.pos);
    // layered on the cycle: crouch, flinch, then the gun arm
    this.crouchW += (crouch - this.crouchW) * Math.min(1, dt * (crouch ? 7 : 9));
    this.flinch = Math.max(0, this.flinch - dt); this.kick = Math.max(0, this.kick - dt * 4);
    const lp = this.limp > 0 && v > 0.3 ? this.limp * 0.5 * Math.max(0, Math.sin(this.t * 8)) : 0, cr = Math.max(this.crouchW, this.dip * 0.4); // a hurt leg gives at every other step
    if (cr > 0.01 || lp > 0.01) this.crouchPose(cr * 1.45 + lp, cr * 1.45, cr * 0.6 + lp * 0.35); else this.body.position.y = 0;
    if (this.flinch > 0) { const f = Math.sin(clamp(this.flinch / 0.32, 0, 1) * Math.PI); rotWorld(b.spine, _ax.set(1, 0, 0).applyQuaternion(this.root.quaternion), -f * 0.4); rotWorld(b.spine, Yaxis, f * this.flinchSide * 0.5); b.head.rotation.x -= f * 0.3; }
    const wantAim = aiming && this.stun <= 0 ? 1 : 0;
    this.aimW += (wantAim - this.aimW) * Math.min(1, dt * (wantAim ? 10 : 6));
    this.root.updateMatrixWorld(true);
    if (this.aimW > 0.01) {
      const sh = _c.setFromMatrixPosition(b.rArm.matrixWorld), dir = _a.copy(this.type === 'bruiser' ? target : this.lockAt || this.track).sub(sh).normalize();
      dir.y += this.kick * 0.35; dir.normalize();
      if (this.type === 'bruiser') { const k = clamp(this.aim / 0.5, 0, 1); dir.set(nx * (1 - k), 0.25 + k * 1.2, nz * (1 - k)).normalize(); pointBone(b.lArm, dir, this.aimW); b.lArm.updateMatrixWorld(true); pointBone(b.lFore, dir, this.aimW); }
      pointBone(b.rArm, dir, this.aimW); b.rArm.updateMatrixWorld(true);
      pointBone(b.rFore, dir, this.aimW); b.rFore.updateMatrixWorld(true);
      pointBone(b.rHand, dir, this.aimW);
      if (d.long) { const side = _b.set(dir.x - nz * 0.35, dir.y - 0.25, dir.z + nx * 0.35).normalize(); pointBone(b.lArm, side, this.aimW); b.lArm.updateMatrixWorld(true); pointBone(b.lFore, dir, this.aimW * 0.8); }
      this.root.updateMatrixWorld(true);
    }
    this.syncJoints();
    this.seal();
    return true;
  }
  startAim() {
    const d = this.def;
    this.aim = d.aimT || rand(0.45, 0.75); this.burst = Math.min(this.rounds, d.volley || 1 + ((rng() * 3) | 0));
    this.lockAt = null; this.volley = 0; this.aimHeld = 0;
    if (Math.hypot(player.pos.x - this.pos.x, player.pos.z - this.pos.z) < 40) sfx.cockAt(this.pos);
  }
  shoot(dist) {
    const d = this.def, mz = this.weapon.localToWorld(V(d.muzzle[0], d.muzzle[1], d.muzzle[2])), tof = dist / d.speed;
    // they shoot at where they believe you will be, hold over for the drop, and their hand is not a vice
    const aim = _a.copy(this.lockAt || this.track); if (!this.lockAt && this.los) aim.addScaledVector(player.vel, tof * this.lead);
    aim.y += 4.9 * tof * tof;
    const base = aim.sub(mz).normalize();
    const sig = d.sigma * (1 + 1.6 * Math.exp(-this.aimHeld / 0.35)) * (1 + this.supp * 1.2 + this.volley * 0.25 + this.hurtArm * 0.7) * Math.max(0.62, 1 - Math.min(wave, 10) * 0.035) * (player.hp < 30 ? 1.35 : 1) * (this.los ? 1 : 1.6);
    for (let i = 0; i < (d.pellets || 1); i++) {
      const s = sig + (d.cone || 0), dir = base.clone(); dir.x += gauss() * s; dir.y += gauss() * s * 0.6; dir.z += gauss() * s; dir.normalize();
      spawnBullet(mz, dir, { speed: d.speed * rand(0.96, 1.04), dmg: d.dmg, owner: this });
    }
    enemyFlash(mz, base, dist); sfx.shotAt(mz, d.snd); this.kick = 1; this.volley++; this.rounds--;
    for (let i = 0; i < 4; i++) puff(mz.clone().addScaledVector(base, 0.2 + i * 0.22), 0xdedad2, 0.16 + i * 0.07, rand(1.4, 2.8), base.clone().multiplyScalar(2.6 - i * 0.5).add(V(0, 0.25, 0)), 5, 0.3);
  }
}

// lamp light and the eye's adjustment indoors; the saloon's doors
const lampLights = [0, 1, 2].map(() => { const l = new THREE.PointLight(0xffb870, 0, 12, 1.5); scene.add(l); return l; });
let indoor = 0;
function updateBuildings(dt) {
  const cp = camera.position, inB = insideOf(cp.x, cp.z, 0.1);
  indoor += ((inB ? 1 : 0) - indoor) * (1 - Math.exp(-dt * 2.5));
  hemi.intensity = 0.85 * (1 - 0.62 * indoor); scene.environmentIntensity = 1.1 * (1 - 0.66 * indoor);
  let near = null, nd = Infinity;
  for (const b of buildings) { const d = Math.hypot(b.cx - cp.x, b.z - cp.z); if (d < nd) { nd = d; near = b; } }
  lampLights.forEach((l, i) => { // three lights serve whichever building is nearest
    const p = near && near.lamps[i];
    if (p) { l.position.set(p.x, p.y - 0.2, p.z); l.intensity = LAMP_POWER * clamp(1.5 - nd / 24, 0, 1) * (0.93 + 0.07 * Math.sin(time * 9 + i * 2.1) * Math.sin(time * 5.3 + i)); } else l.intensity = 0;
  });
  for (const b of buildings) {
    if (!b.leaves) continue;
    let push = 0;
    const feel = (body, x, z) => { // a body in the doorway shoves the leaves the way it is going
      const sd = (x - b.door.x) * b.side;
      if (Math.abs(z - b.z) < 0.85 && Math.abs(sd) < 0.8) {
        const d = sd - (body.doorS ?? sd); if (Math.abs(d) > 1e-4) body.doorDir = Math.sign(d);
        const a = (body.doorDir || 0) * 1.35 * (1 - Math.abs(sd) / 0.8); if (Math.abs(a) > Math.abs(push)) push = a;
      }
      body.doorS = sd;
    };
    if (state === 'play') { feel(player, player.pos.x, player.pos.z); for (const e of enemies) if (!e.dead) feel(e, e.pos.x, e.pos.z); }
    if (Math.abs(push) > Math.abs(b.swing) && push * b.swing >= 0) {
      if (Math.abs(b.swing) < 0.12 && Math.abs(push) > 0.25) sfx.door(b.door);
      b.swing += (push - b.swing) * Math.min(1, dt * 16); b.swingV = 0;
    } else { b.swingV += (-34 * b.swing - 1.6 * b.swingV) * dt; b.swing += b.swingV * dt; }
    b.leaves[0].rotation.y = b.swing; b.leaves[1].rotation.y = -b.swing;
  }
}
const LAMP_POWER = 16;
function restock() { // every loop the town is reset, and so is what lies on its counters
  for (const b of buildings) for (const sp of b.loot) if (!sp.item) spawnTonic(sp.p, sp.kind, sp, b);
}

// repair tonic: a brown glass bottle
const tonics = [];
const poolGeo = new THREE.CircleGeometry(1, 20).rotateX(-Math.PI / 2), poolMat = new THREE.MeshBasicMaterial({ color: 0x340403, transparent: true, opacity: 0.82, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3 });
const ammoGeo = new THREE.BoxGeometry(0.17, 0.09, 0.11).translate(0, 0.045, 0), ammoMat = new THREE.MeshStandardMaterial({ color: 0x8a2f1f, roughness: 0.7 }), ammoLid = new THREE.MeshStandardMaterial({ color: 0xb8914a, roughness: 0.35, metalness: 1 });
const tonicGeo = new THREE.CylinderGeometry(0.05, 0.06, 0.2, 10).translate(0, 0.1, 0);
const tonicNeck = new THREE.CylinderGeometry(0.02, 0.03, 0.09, 8).translate(0, 0.24, 0);
const tonicMat = new THREE.MeshStandardMaterial({ color: 0x3a1c08, roughness: 0.1, metalness: 0.3, emissive: 0x402008, emissiveIntensity: 0.6 });
const cashGeo = new THREE.SphereGeometry(0.13, 10, 8).scale(1, 0.85, 1).translate(0, 0.11, 0), cashNeck = new THREE.CylinderGeometry(0.05, 0.035, 0.08, 8).translate(0, 0.24, 0), cashMat = new THREE.MeshStandardMaterial({ color: 0xb9a57c, roughness: 1 });
function spawnTonic(p, kind = 'tonic', spot = null, building = null) {
  const g = new THREE.Group();
  if (kind === 'cash') g.add(new THREE.Mesh(cashGeo, cashMat), new THREE.Mesh(cashNeck, cashMat)); else
  if (kind === 'ammo') { const lid = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.012, 0.09), ammoLid); lid.position.y = 0.095; g.add(new THREE.Mesh(ammoGeo, ammoMat), lid); g.rotation.y = rand(0, 6); } // a box of cartridges
  else g.add(new THREE.Mesh(tonicGeo, tonicMat), new THREE.Mesh(tonicNeck, tonicMat));
  const h = new THREE.Sprite(new THREE.SpriteMaterial({ map: softTex, color: kind === 'ammo' ? 0xfff0c8 : kind === 'cash' ? 0xd8ffb0 : 0xffd9a0, transparent: true, opacity: 0.5, depthWrite: false, blending: THREE.AdditiveBlending }));
  h.scale.setScalar(0.9); h.position.y = 0.15; h.layers.set(FX); g.add(h);
  g.children[0].castShadow = true; scene.add(g);
  if (spot) { g.position.copy(p); spot.item = g; } else g.position.set(p.x + rand(-0.5, 0.5), 0, p.z + rand(-0.5, 0.5));
  tonics.push({ m: g, h, life: spot ? Infinity : 30, kind, spot, building });
}
function addAmmo(rifle, shells) {
  const r = Math.min(rifle, WEAPONS[1].max - inv[1].reserve), sh = Math.min(shells, WEAPONS[2].max - inv[2].reserve);
  if (r <= 0 && sh <= 0) return false;
  inv[1].reserve += Math.max(0, r); inv[2].reserve += Math.max(0, sh); drawAmmo();
  feed([r > 0 ? `Cartridges +${r}` : '', sh > 0 ? `Shells +${sh}` : ''].filter(Boolean).join(' · '));
  return true;
}
function updateTonics(dt) {
  for (let i = tonics.length - 1; i >= 0; i--) {
    const t = tonics[i]; t.life -= dt; t.h.material.opacity = 0.35 + 0.2 * Math.sin(time * 4);
    t.m.visible = t.life > 4 || Math.sin(time * 14) > 0;
    const near = Math.hypot(t.m.position.x - player.pos.x, t.m.position.z - player.pos.z) < 1.3 && (!t.building || player.inside === t.building); // not through a wall
    if (near && state === 'play') {
      if (t.kind === 'ammo') { if (addAmmo(5, 3)) { sfx.ammo(); t.life = 0; } }
      else if (t.kind === 'cash') { const v = 250 + 50 * wave; score += v; $('score').textContent = score.toLocaleString(); sfx.coins(); feed(`Bank roll +${v}`); t.life = 0; }
      else if (player.hp < 100) { player.hp = Math.min(100, player.hp + 30); drawHealth(); sfx.pickup(); feed('Tonic +30'); t.life = 0; }
    }
    if (t.life <= 0) { scene.remove(t.m); if (t.spot) t.spot.item = null; tonics.splice(i, 1); }
  }
}

// ================================================================ waves
let state = 'menu', wave = 0, score = 0, combo = 1, lastKill = 0, kills = 0, shots = 0, hits = 0, time = 0;
let queue = [], spawnT = 0, restT = 0;
function spawnPoint() { // out of sight in the back lots or up the street, close enough that the fight starts soon
  let best = null, bs = -Infinity;
  const eye = aimPoint(V(0, 0, 0));
  for (let tries = 0; tries < 28; tries++) {
    const r = rng(); let x, z;
    if (r < 0.6) { x = (rng() < 0.5 ? -1 : 1) * rand(22, 32); z = rand(-ARENA.z + 3, ARENA.z - 3); }
    else if (r < 0.85) { x = rand(-7, 7); z = rand(-ARENA.z + 2, ARENA.z - 2); }
    else { x = (rng() < 0.5 ? -1 : 1) * rand(13, 20); z = pick([-12.5, 12.5, -40, 40]) + rand(-1.5, 1.5); }
    const d = Math.hypot(x - player.pos.x, z - player.pos.z);
    if (d < 30 || inCollider(x, z, 0.7)) continue;
    const seen = clearLine(eye, V(x, 1.5, z)), sc = (seen ? (d > 55 ? -20 : -60) : 0) - Math.abs(d - 46) + rand(0, 8);
    if (sc > bs) { bs = sc; best = [x, z]; }
  }
  return best || [0, player.pos.z > 0 ? -ARENA.z + 2 : ARENA.z - 2];
}
function startWave() {
  wave++; queue = []; if (!agent.on) waveStarted(wave, score, kills);
  for (let i = 0; i < 2 + wave * 2; i++) queue.push('gunhand');
  for (let i = 0; i < Math.floor(wave / 2); i++) queue.push('bruiser');
  for (let i = 0; i < Math.floor((wave - 1) / 2); i++) queue.push('rifleman');
  for (let i = 0; i < Math.floor(wave / 3); i++) queue.push('scatter');
  queue.sort(() => rng() - 0.5);
  spawnT = 1.5; restock();
  $('wave').textContent = String(wave).padStart(2, '0');
  banner(`Loop ${wave}`, wave === 1 ? 'They are off script. Use the cover; they will' : wave === 2 ? 'Bruisers close the distance. Keep moving' : wave === 3 ? 'A glint means a rifle is on you. Break the line' : wave === 4 ? 'Scatterguns. Do not let them get close' : 'Hold the street');
  sfx.wave(); sting('wave');
}
function updateWaves(dt) {
  const alive = enemies.reduce((n, e) => n + (e.dead ? 0 : 1), 0);
  if (queue.length) {
    spawnT -= dt;
    if (spawnT <= 0 && alive < 5 + Math.min(wave, 5)) { const [x, z] = spawnPoint(); enemies.push(new Enemy(queue.pop(), x, z)); spawnT = Math.max(0.6, 1.5 - wave * 0.08); }
  } else if (alive === 0) {
    if (restT <= 0) { restT = 5; if (wave > 0) { banner('Street quiet', 'For now'); sting('clear'); player.hp = Math.min(100, player.hp + 20); drawHealth(); addAmmo(6, 3); } }
    restT -= dt; if (restT <= 0) startWave();
  }
  $('left').textContent = alive + queue.length;
}

// ================================================================ HUD
function drawHealth() { const h = Math.max(0, Math.round(player.hp)); $('hpfill').style.width = h + '%'; $('hpnum').textContent = h; $('hp').classList.toggle('low', h <= 30); }
function drawAmmo(rebuild) {
  const el = $('ammo'), st = inv[cur];
  if (rebuild || el.children.length !== W.mag) { el.innerHTML = ''; for (let i = 0; i < W.mag; i++) el.appendChild(document.createElement('i')); el.dataset.gun = W.id; $('gunname').textContent = W.name; [...$('slots').children].forEach((c, i) => c.classList.toggle('on', i === cur)); }
  [...el.children].forEach((c, i) => c.classList.toggle('spent', i >= st.ammo));
  $('reserve').textContent = st.reserve === Infinity ? '' : st.reserve;
  [...$('slots').children].forEach((c, i) => c.classList.toggle('dry', inv[i].ammo + inv[i].reserve <= 0));
}
let bannerTimer = 0, hmTimer = 0;
function banner(title, sub) { $('banner-title').textContent = title; $('banner-sub').textContent = sub || ''; $('banner').classList.add('show'); clearTimeout(bannerTimer); bannerTimer = setTimeout(() => $('banner').classList.remove('show'), 3000); }
function flashHitmarker(head) { const h = $('hitmarker'); h.classList.toggle('head', head); h.classList.add('show'); clearTimeout(hmTimer); hmTimer = setTimeout(() => h.classList.remove('show'), 120); }
function feed(text) { const d = document.createElement('div'); d.textContent = text; $('feed').prepend(d); setTimeout(() => d.remove(), 2800); while ($('feed').children.length > 4) $('feed').lastChild.remove(); }

// ================================================================ flow and input
let dragLook = false, dragging = false, lockFails = 0, lockTry = 0, mouseX = -1;
let wantFull = (() => { try { return localStorage.getItem('dustfall.full') !== 'off'; } catch (e) { return true; } })();
const isFull = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
const locked = () => document.pointerLockElement === canvas;
function best() { try { return +localStorage.getItem('dustfall.best') || 0; } catch (e) { return 0; } }
function saveBest(v) { try { localStorage.setItem('dustfall.best', String(v)); } catch (e) { /* storage unavailable */ } }
function resetGame() {
  for (const e of enemies) e.remove(); enemies.length = 0; tokens.clear(); for (const c of nav.covers) c.by = null;
  for (const t of tonics) { scene.remove(t.m); if (t.spot) t.spot.item = null; } tonics.length = 0;
  Object.assign(player, { hp: 100, cycle: 0, open: 0, swap: null, swapK: 0, reload: 0, cool: 0, kick: 0, yaw: 0, pitch: 0, ads: 0, aiming: false, y: 0, vy: 0, air: false, jumpBuf: 0, land: 0, crouching: false, crouch: 0, recoil: 0, recoilTo: 0, bloom: 0, hammer: 1, hammerTo: 1, cockT: 0, lastHit: -99, supp: 0, bob: 0, spin: 0, spinTo: 0, swayX: 0, swayY: 0, aimX: 0, aimY: 0, spread: 0.03, inside: null });
  shake = 0; hurtFx = 0;
  player.pos.set(0, 0, 44); player.vel.set(0, 0, 0);
  wave = 0; score = 0; combo = 1; lastKill = -1e9; kills = 0; shots = 0; hits = 0; queue = []; restT = 2.5;
  WEAPONS.forEach((w, i) => { inv[i].ammo = w.mag; inv[i].reserve = w.reserve; }); clearBullets(); equip(0);
  $('score').textContent = '0'; $('wave').textContent = '01'; $('feed').innerHTML = '';
  drawHealth(); drawAmmo();
}
// Full screen and mouse capture. Both may only be asked for from a click or a key press, and either can be refused.
// While the mouse is captured the cursor cannot leave the game; a refusal is never taken as final, the next click asks again.
function goFull() {
  if (!wantFull || isFull()) return Promise.resolve();
  const el = document.documentElement, f = el.requestFullscreen || el.webkitRequestFullscreen;
  if (!f) return Promise.resolve();
  try { return Promise.resolve(f.call(el, { navigationUI: 'hide' })).catch(() => {}); } catch (e) { return Promise.resolve(); }
}
function lockFailed(n) {
  if (n !== lockTry || locked()) return; lockTry++; // one failure per attempt, however the browser reports it
  if (state !== 'play' || dragLook) return;
  if (++lockFails >= 2) useDragLook(); else feed('Click once to capture the mouse');
}
function lock() {
  if (locked()) return;
  const n = lockTry;
  try { const p = canvas.requestPointerLock(); if (p && p.catch) p.catch(() => lockFailed(n)); } catch (e) { lockFailed(n); }
}
function useDragLook() {
  if (dragLook) return; dragLook = true; document.body.classList.add('drag');
  feed(isFull() ? 'Mouse capture unavailable: move to look, push against the screen edge to keep turning' : 'Mouse capture unavailable: hold the mouse button and drag to look, F to fire');
}
function capture() { if (agent.on) return; goFull().then(() => { if (state === 'play') lock(); }); }
function drawFull() { for (const id of ['fs-menu', 'fs-pause']) { const b = $(id); if (b) { b.textContent = 'Full screen: ' + (wantFull ? 'on' : 'off'); b.setAttribute('aria-pressed', String(wantFull)); } } }
function toggleFull() {
  wantFull = !wantFull; try { localStorage.setItem('dustfall.full', wantFull ? 'on' : 'off'); } catch (e) { /* storage unavailable */ }
  drawFull();
  if (wantFull) goFull(); else if (isFull()) { try { const p = (document.exitFullscreen || document.webkitExitFullscreen).call(document); if (p && p.catch) p.catch(() => {}); } catch (e) { /* already out */ } }
}
function begin() { initAudio(); resetGame(); if (!agent.on) runStarted(); state = 'play'; document.body.dataset.state = 'play'; gun.visible = true; lockFails = 0; capture(); feed('1 revolver · 2 rifle · 3 shotgun'); }
function resume() { initAudio(); state = 'play'; document.body.dataset.state = 'play'; capture(); }
function pause() {
  if (state !== 'play') return; state = 'pause'; document.body.dataset.state = 'pause'; player.aiming = false; if (actx && actx.suspend) actx.suspend();
  if (locked()) { try { document.exitPointerLock(); } catch (e) { /* already free */ } } // hand the cursor back so the card can be clicked
}
function gameOver() {
  state = 'over'; document.body.dataset.state = 'over'; sting('over');
  if (document.pointerLockElement) document.exitPointerLock();
  const b = best(), isBest = score > b; if (isBest) saveBest(score);
  $('final-score').textContent = score.toLocaleString(); $('final-wave').textContent = wave; $('final-kills').textContent = kills;
  $('final-acc').textContent = shots ? Math.round((hits / shots) * 100) + '%' : '0%';
  $('final-best').textContent = isBest ? 'New best' : 'Best ' + b.toLocaleString();
  if (!agent.on) submitRun({ score, wave, kills, shots, hits, acc: shots ? Math.round((hits / shots) * 100) : 0 }); // an agent's runs stay off the ledger
}
initBoard();
$('start').addEventListener('click', begin);
$('again').addEventListener('click', begin);
$('resume').addEventListener('click', resume);
for (const id of ['fs-menu', 'fs-pause']) if ($(id)) $(id).addEventListener('click', toggleFull);
drawFull();
let lockAt = 0;
document.addEventListener('pointerlockchange', () => {
  lockAt = performance.now();
  if (locked()) { lockFails = 0; lockTry++; if (dragLook) { dragLook = false; document.body.classList.remove('drag'); } }
  else if (state === 'play' && !dragLook && !agent.on) pause();
});
document.addEventListener('pointerlockerror', () => lockFailed(lockTry));
document.addEventListener('mousemove', (e) => {
  mouseX = e.clientX;
  if (state !== 'play') return;
  if (!(locked() || (dragLook && (dragging || isFull())))) return;
  if (performance.now() - lockAt < 160 || Math.abs(e.movementX) > 350 || Math.abs(e.movementY) > 350) return; // browsers report one wild jump as the pointer is captured
  const s = 0.0021 * Math.tan((camera.fov * Math.PI) / 360) / Math.tan((70 * Math.PI) / 360); // the same hand movement covers the same distance on screen at any zoom
  player.yaw -= e.movementX * s; player.pitch = clamp(player.pitch - e.movementY * s, -1.45, 1.45);
  player.swayX = clamp(player.swayX + e.movementX * 0.00016, -0.03, 0.03); player.swayY = clamp(player.swayY + e.movementY * 0.00016, -0.03, 0.03); // the gun trails the eye
});
let rmb = false;
canvas.addEventListener('mousedown', (e) => {
  if (state !== 'play') return;
  if (agent.on) { if (!agent.api) agentClick(e); return; }
  if (!locked()) { // not captured: this click asks for it again rather than firing a round
    if (performance.now() - lockAt > 1300) lock();
    if (!dragLook) return;
  }
  if (e.button === 0) { dragging = true; if (!dragLook || isFull()) fire(); } else if (e.button === 2) { rmb = true; player.aiming = true; }
});
canvas.addEventListener('pointerdown', (e) => { if (dragLook && state === 'play') { try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* not capturable */ } } });
// without capture the cursor stops at the edge of the screen: leaning on that edge keeps the view turning
function edgeLook(dt) {
  if (state !== 'play' || !dragLook || !isFull() || mouseX < 0) return;
  player.yaw += (mouseX <= 2 ? 1 : mouseX >= window.innerWidth - 3 ? -1 : 0) * 2.4 * dt;
}
window.addEventListener('mouseup', (e) => { if (e.button === 0) dragging = false; else if (e.button === 2) { rmb = false; player.aiming = false; } });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('wheel', (e) => { e.preventDefault(); if (state === 'play' && !player.swap) switchTo((cur + (e.deltaY > 0 ? 1 : WEAPONS.length - 1)) % WEAPONS.length); }, { passive: false });
window.addEventListener('keydown', (e) => {
  keys[e.code] = true;
  if (agent.on && !agent.api && state === 'play') { agent.budget = agent.tick; if (e.code === 'KeyQ' && !e.repeat) agent.aim = !agent.aim; }
  if (state === 'play') {
    if (e.code === 'KeyR') startReload();
    if (e.code === 'KeyM' && !e.repeat) toggleMusic();
    if (e.code === 'KeyF' && !e.repeat) fire();
    if (/^Digit[123]$/.test(e.code)) switchTo(+e.code[5] - 1);
    if (e.code === 'Space' && !e.repeat) player.jumpBuf = 0.14;
    if (e.code === 'KeyC' && !e.repeat) player.crouching = !player.crouching;
    if (e.code === 'KeyQ') player.aiming = true;
    if (e.code === 'KeyP' || (e.code === 'Escape' && dragLook)) pause();
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
  } else if (state === 'pause' && e.code === 'KeyP') resume();
});
window.addEventListener('keyup', (e) => { if (agent.on && !agent.api && state === 'play') return; keys[e.code] = false; if (e.code === 'KeyQ') player.aiming = false; }); // an agent's key lasts its whole tick
window.addEventListener('blur', () => { if (agent.on) return; for (const k in keys) keys[k] = false; if (state === 'play') pause(); });

// ================================================================ agents
// Two ways for a program to play.
//  1. Turn-based play through the ordinary page, for an agent that sees screenshots and presses keys. Open the page
//     with #agent (or ?agent): the world only moves when the agent acts, each key press or click running it for one
//     tick, and a click on the picture turns to that spot and fires. No mouse capture, no full screen, no ledger.
//  2. window.dustfall, a reset / step / observe interface for code driving the page (agent/README.md).
const agentCfg = window.DUSTFALL_CONFIG || {}, query = new URLSearchParams(location.search);
const agent = {
  on: !!agentCfg.agent || query.has('agent') || /^#agent\b/.test(location.hash),
  api: false, render: true, aim: false, budget: 0, fire: false,
  tick: clamp(+query.get('tick') || +agentCfg.agentTick || 0.4, 0.05, 2),
  last: null,
};
if (agent.on) document.body.classList.add('agent');
function agentClick(e) { // turn to the point clicked; the left button also fires once the view has come round
  const r = canvas.getBoundingClientRect();
  const v = _ag.set(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2, 0.5).unproject(camera).sub(camera.position).normalize();
  player.yaw = Math.atan2(-v.x, -v.z); player.pitch = clamp(Math.asin(clamp(v.y, -1, 1)) - player.recoil, -1.45, 1.45);
  agent.fire = e.button === 0; agent.budget = agent.tick;
}
const _ag = new THREE.Vector3();
function agentFrame() { // spend the time the last action bought in one go, so the very next picture shows where things came to rest
  player.aiming = agent.aim;
  while (agent.budget > 1e-6 && state === 'play') {
    const d = Math.min(1 / 60, agent.budget); sim(d); agent.budget -= d;
    if (agent.fire) { agent.fire = false; fire(); }
  }
  if (agent.budget <= 1e-6) { agent.budget = 0; for (const k in keys) keys[k] = false; }
}
function mulberry(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a)), r3 = (v) => Math.round(v * 1000) / 1000;
function observe() {
  const eye = camera.position, alive = enemies.filter((e) => !e.dead);
  const rel = (p, y) => { const dx = p.x - eye.x, dz = p.z - eye.z, d = Math.hypot(dx, dz); return { dist: r3(d), bearing: r3(wrap(player.yaw - Math.atan2(-dx, -dz))), elevation: r3(Math.atan2(y - eye.y, d) - player.pitch) }; };
  return {
    time: r3(time), state, wave, score, kills, shots, hits, enemies_left: alive.length + queue.length,
    player: {
      pos: [r3(player.pos.x), r3(player.y), r3(player.pos.z)], eye: [r3(eye.x), r3(eye.y), r3(eye.z)], vel: [r3(player.vel.x), r3(player.vy), r3(player.vel.z)],
      yaw: r3(player.yaw), pitch: r3(player.pitch), hp: Math.max(0, Math.round(player.hp)), crouching: player.crouching, aiming: player.aiming, in_air: player.air,
      inside: player.inside ? player.inside.name : null, weapon: cur, reloading: player.reload > 0, ready: player.cool <= 0 && !player.swap && !(player.reload > 0),
      weapons: WEAPONS.map((w, i) => ({ id: w.id, ammo: inv[i].ammo, mag: w.mag, reserve: Number.isFinite(inv[i].reserve) ? inv[i].reserve : -1 })),
    },
    enemies: alive.map((e) => ({ id: e.id, type: e.type, hp: Math.round(e.hp), pos: [r3(e.pos.x), r3(e.pos.y), r3(e.pos.z)], head: [r3(e.headPos.x), r3(e.headPos.y), r3(e.headPos.z)],
      ...rel(e.headPos, e.headPos.y), visible: clearLine(eye, e.headPos), mode: e.mode })).sort((a, b) => a.dist - b.dist),
    pickups: tonics.map((t) => ({ kind: t.kind, pos: [r3(t.m.position.x), r3(t.m.position.y), r3(t.m.position.z)], ...rel(t.m.position, t.m.position.y) })).sort((a, b) => a.dist - b.dist),
  };
}
function agentTake(stepped) { // any use of the interface makes this an agent's page: nothing from here on reaches the ledger
  if (!agent.on) { agent.on = true; document.body.classList.add('agent'); if (document.pointerLockElement) document.exitPointerLock(); }
  if (stepped) agent.api = true; // and once it is reset or stepped from outside, time is the caller's to advance
}
const loaded = new Promise((res) => { agent.loaded = res; });
window.dustfall = {
  version: 1,
  ready: loaded,
  // Start an episode. seed makes it repeatable; render: false stops drawing between steps (screenshot() still draws).
  reset(o = {}) {
    agentTake(true); agent.ended = false;
    if (o.seed != null) rng = mulberry(Number(o.seed) || 0);
    if (o.render != null) agent.render = !!o.render;
    for (const k in keys) keys[k] = false;
    resetGame(); time = 0; enemySeq = 0; state = 'play'; document.body.dataset.state = 'play'; if (gun) gun.visible = true;
    sim(1 / 60); agent.last = { score, hp: player.hp, kills, hits, shots };
    return observe();
  },
  // Advance the game by `ticks` sixtieths of a second with one action held throughout.
  //   move [forward, right] each -1..1 · look [right, up] in radians, spread over the step · fire aim sprint jump crouch reload: booleans · weapon 0..2
  step(a = {}, ticks = 6) {
    agentTake(true);
    const n = clamp(Math.round(ticks) || 1, 1, 600), mv = a.move || [0, 0], lk = a.look || [0, 0], cap = 12 * n / 60;
    keys.KeyW = mv[0] > 0.3; keys.KeyS = mv[0] < -0.3; keys.KeyD = mv[1] > 0.3; keys.KeyA = mv[1] < -0.3; keys.ShiftLeft = !!a.sprint;
    const dy = clamp(+lk[0] || 0, -cap, cap) / n, dp = clamp(+lk[1] || 0, -cap, cap) / n;
    if (state === 'play') {
      player.aiming = !!a.aim; if (a.crouch != null) player.crouching = !!a.crouch;
      if (a.jump) player.jumpBuf = 0.14; if (a.reload) startReload();
      if (Number.isInteger(a.weapon) && a.weapon >= 0 && a.weapon < WEAPONS.length && a.weapon !== cur && !player.swap) switchTo(a.weapon);
    }
    for (let i = 0; i < n && state === 'play'; i++) { player.yaw -= dy; player.pitch = clamp(player.pitch + dp, -1.45, 1.45); if (a.fire) fire(); sim(1 / 60); }
    const b = agent.last || { score: 0, hp: 100, kills: 0, hits: 0, shots: 0 }, done = state !== 'play';
    const info = { score_delta: score - b.score, damage_taken: Math.max(0, Math.round((b.hp - player.hp) * 10) / 10), kills_delta: kills - b.kills, hits_delta: hits - b.hits, shots_delta: shots - b.shots };
    agent.last = { score, hp: player.hp, kills, hits, shots };
    const died = done && !agent.ended; agent.ended = done;
    return { observation: observe(), reward: info.score_delta / 100 - info.damage_taken / 10 - (died ? 10 : 0), done, info };
  },
  observe() { agentTake(); return observe(); },
  // What never changes: solid boxes as [minX, maxX, minZ, maxZ, height], the rooms you can walk into, where you start.
  map() {
    agentTake();
    return { start: [0, 0, 44], colliders: colliders.map((c) => [r3(c.minX), r3(c.maxX), r3(c.minZ), r3(c.maxZ), r3(c.h)]),
      buildings: buildings.map((b) => ({ name: b.name, door: [r3(b.door.x), r3(b.door.z)], room: [r3(b.minX), r3(b.maxX), r3(b.minZ), r3(b.maxZ)] })) };
  },
  // The picture a player would see, as a data: URL.
  screenshot(type = 'image/jpeg', quality = 0.8) { agentTake(); composer.render(); return canvas.toDataURL(type, quality); },
};

// ================================================================ main loop
let lastTs = 0, slow = 0, quality = 3;
function lowerQuality() {
  quality--;
  if (quality === 2) { pixelRatio = Math.min(pixelRatio, 1); resize(); }
  else if (quality === 1) { gtao.enabled = false; }
  else if (quality === 0) { sun.shadow.mapSize.set(2048, 2048); if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; } pixelRatio = 0.75; resize(); }
}
function frame(ts) {
  requestAnimationFrame(frame);
  const raw = Math.min((ts - (lastTs || ts)) / 1000, 0.5), dt = Math.min(raw, 0.05); lastTs = ts;
  if (!window.__noscale && quality > 0 && document.hasFocus()) { slow = raw > 0.03 ? slow + raw : Math.max(0, slow - raw * 2); if (slow > 2.5) { slow = 0; lowerQuality(); } }
  if (agent.api) { if (agent.render) composer.render(); return; } // stepped from outside: nothing moves on its own
  if (agent.on && state === 'play') agentFrame(); else if (!hold) sim(dt);
  edgeLook(dt); tickMusic(dt); updateAmbience(dt);
  composer.render();
}
let hold = false;
function sim(dt) {
  if (state !== 'pause') time += dt;
  if (state === 'play') { updatePlayer(dt); updateWaves(dt); }
  else if (state === 'menu' || state === 'over') {
    const a = time * 0.05 + 1.25;
    if (!window.__cam) { camera.position.set(Math.sin(a) * 6, 1.9 + Math.sin(time * 0.2) * 0.2, 47 + Math.cos(a) * 5); camera.lookAt(0, 3.4, 0); }
    if (camera.fov !== 55) { camera.fov = 55; camera.updateProjectionMatrix(); }
    if (gun) gun.visible = false;
  }
  if (state !== 'pause') {
    for (let i = enemies.length - 1; i >= 0; i--) if (state === 'play' || enemies[i].dead) { if (!enemies[i].update(dt)) { enemies[i].remove(); enemies.splice(i, 1); } }
    updateBullets(dt); updateBuildings(dt); updateTonics(dt); sparks.update(dt); updatePuffs(dt); updateFlashes(dt);
    for (let i = streaks.length - 1; i >= 0; i--) { const s = streaks[i]; s.life -= dt; if (s.life <= 0) { scene.remove(s.m); s.m.material.dispose(); streaks.splice(i, 1); } }
    if (rotor) rotor.rotation.z -= dt * 2.2;
    const dp = dust.geometry.attributes.position;
    for (let i = 0; i < dp.count; i++) {
      let x = dp.getX(i) + dt * 2.2, z = dp.getZ(i) + dt * 0.5;
      if (x > camera.position.x + 40) x -= 80; if (x < camera.position.x - 40) x += 80;
      if (z > camera.position.z + 40) z -= 80; if (z < camera.position.z - 40) z += 80;
      dp.setXYZ(i, x, dp.getY(i) + Math.sin(time + i) * dt * 0.2, z);
    }
    dp.needsUpdate = true;
    sky.position.copy(camera.position);
    if (sky.material.uniforms.time) sky.material.uniforms.time.value = time;
    aimSun(state === 'play' ? player.pos : camera.position);
    grade.uniforms.time.value = time % 10; grade.uniforms.hurt.value = Math.max(hurtFx, state === 'play' && player.hp < 30 ? 0.35 : 0); grade.uniforms.supp.value = state === 'play' ? player.supp : 0;
  }
}

const loader = new GLTFLoader();
const parse = (bin) => new Promise((res, rej) => loader.parse(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength), '', res, rej));
Promise.all([parse(GLB), parse(RIG)]).then(([town, xbot]) => {
  const seen = new Set();
  for (const o of [...town.scene.children]) {
    T[o.name] = o;
    o.traverse((m) => {
      if (!m.isMesh) return;
      m.castShadow = true; m.receiveShadow = true;
      const mt = m.material; if (seen.has(mt)) return; seen.add(mt);
      const tint = META.tint[mt.name], gain = /^(clap_|board_|trim_light)/.test(mt.name) ? 2.3 : 1.5; // the plank map is mid-grey, so paint needs gain to read as paint
      if (tint) mt.color.setRGB(tint[0] * gain, tint[1] * gain, tint[2] * gain);
      for (const t of [mt.map, mt.normalMap]) if (t) t.anisotropy = 8;
      if (mt.normalMap) mt.normalScale.set(0.7, 0.7);
      if (mt.name === 'glass') mt.envMapIntensity = 2.2;
    });
  }
  T.SandSwatch = T.SandSwatch.isMesh ? T.SandSwatch : T.SandSwatch.getObjectByProperty('isMesh', true);
  prepareRig(xbot);
  buildTown(); buildNav(); setupGun(); resize(); drawHealth(); drawAmmo(); aimSun(player.pos);
  $('best').textContent = best() ? 'Best ' + best().toLocaleString() : '';
  $('start').disabled = false; $('start').textContent = 'Pin on the badge';
  window.__ready = true; agent.loaded(true);
  requestAnimationFrame(frame);
}).catch((err) => { $('start').textContent = 'Could not load the town'; console.error(err); });
