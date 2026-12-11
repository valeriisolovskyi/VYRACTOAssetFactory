// Vegetation performance bench: a representative D02 street planting rendered the way the City
// Engine draws props (three.js 0.187, GLTFLoader + Meshopt + KTX2, one InstancedMesh per
// sub-mesh, ACES exposure 1.3, PCF soft shadows), measured at fixed camera stations.
//
//   node tools/veg-bench.mjs            assemble dist/bench/ and run it in headless Chromium
//   node tools/veg-bench.mjs --assemble only assemble dist/bench/ (open dist/bench/index.html via
//                                        any static server on real hardware for GPU numbers)
//
// Modes per station: lod0 = every instance at LOD0 (the engine today: no LOD switching);
// lod = per-instance LOD by distance using each species' switch_m (proposed engine integration).
// Densities 1x / 2x / 4x multiply shrubs and ground planting (trees stay fixed).
// Headless Chromium here renders with SwiftShader (CPU): its milliseconds are NOT device numbers;
// draw calls, triangles and texture memory are exact.
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, cp, rm } from 'node:fs/promises';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'dist', 'bench');
const require = createRequire(import.meta.url);

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>VYRACTO vegetation bench</title>
<style>html,body{margin:0;background:#000;color:#eee;font:13px monospace}#log{position:fixed;left:8px;top:8px;white-space:pre;background:#0008;padding:6px;max-height:95vh;overflow:auto}</style>
<script type="importmap">{"imports":{"three":"./three/build/three.module.js","three/addons/":"./three/examples/jsm/"}}</script></head>
<body><div id="log">loading…</div><script type="module">
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { Sky } from 'three/addons/objects/Sky.js';
const logEl = document.getElementById('log'); const log = (s) => { logEl.textContent += '\\n' + s; };
const params = new URLSearchParams(location.search);
const W = +(params.get('w') ?? 1600), H = +(params.get('h') ?? 900);
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setSize(W, H); renderer.setPixelRatio(1);
renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.3;
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);
const gl = renderer.getContext();
const dbg = gl.getExtension('WEBGL_debug_renderer_info');
const gpu = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
logEl.textContent = 'GPU: ' + gpu;
const ktx2 = new KTX2Loader().setTranscoderPath('./three/examples/jsm/libs/basis/').detectSupport(renderer);
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).setKTX2Loader(ktx2);
const plan = await (await fetch('./scene.json')).json();

const scene = new THREE.Scene();
const sky = new Sky(); sky.scale.setScalar(4000); const su = sky.material.uniforms;
su.turbidity.value = 3; su.rayleigh.value = 1.4; su.mieCoefficient.value = 0.004; su.mieDirectionalG.value = 0.8;
const sunDir = new THREE.Vector3(-0.55, 0.6, 0.45).normalize(); su.sunPosition.value.copy(sunDir); scene.add(sky);
const pm = new THREE.PMREMGenerator(renderer); const es = new THREE.Scene(); es.add(sky.clone());
scene.environment = pm.fromScene(es, 0.02).texture; scene.environmentIntensity = 0.4;
scene.add(new THREE.HemisphereLight(0xdfe9ff, 0x8a7a66, 0.2));
const key = new THREE.DirectionalLight(0xfff1dc, 2.2); key.position.copy(sunDir).multiplyScalar(80); key.castShadow = true;
key.shadow.mapSize.set(2048, 2048); key.shadow.bias = -0.0004; key.shadow.normalBias = 0.03;
Object.assign(key.shadow.camera, { left: -60, right: 60, top: 60, bottom: -60, far: 300 }); scene.add(key, key.target);
const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshStandardMaterial({ color: 0x8c877f, roughness: 0.95 }));
ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
const road = new THREE.Mesh(new THREE.PlaneGeometry(plan.length, 7), new THREE.MeshStandardMaterial({ color: 0x3a3a3c, roughness: 0.9 }));
road.rotation.x = -Math.PI / 2; road.position.y = 0.01; road.receiveShadow = true; scene.add(road);

// load every LOD of every species once
const src = {}; let texBytes = 0;
for (const [id, a] of Object.entries(plan.assets)) {
  src[id] = [];
  for (const url of a.lods) {
    const g = await loader.loadAsync(url); const parts = [];
    g.scene.updateMatrixWorld(true);
    g.scene.traverse((o) => { if (o.isMesh) parts.push({ geometry: o.geometry, material: o.material, matrix: o.matrixWorld.clone() }); });
    src[id].push(parts);
  }
  log('loaded ' + id + ' (' + a.lods.length + ' LODs)');
}
renderer.compile(scene, new THREE.PerspectiveCamera());
let groups = [];
function build(density, mode, cam) {
  for (const g of groups) { scene.remove(g); g.dispose?.(); }
  groups = [];
  const buckets = new Map();
  for (const p of plan.instances) {
    if (p.layer !== 'tree' && (p.k % 4) >= density) continue;   // density 1..4 of 4 copies
    const a = plan.assets[p.asset];
    let lod = 0;
    if (mode === 'lod') { const d = Math.hypot(p.at[0] - cam.pos[0], p.at[2] - cam.pos[2]); lod = a.switch_m.filter((s) => d >= s).length - 1; lod = Math.min(lod, a.lods.length - 1); }
    const key = p.asset + '|' + lod; if (!buckets.has(key)) buckets.set(key, []); buckets.get(key).push(p);
  }
  let instances = 0;
  for (const [key, list] of buckets) {
    const [id, lod] = key.split('|');
    for (const part of src[id][+lod]) {
      const im = new THREE.InstancedMesh(part.geometry, part.material, list.length);
      const m = new THREE.Matrix4(), q = new THREE.Quaternion();
      list.forEach((p, i) => { q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.rotY); m.compose(new THREE.Vector3(...p.at), q, new THREE.Vector3(1, 1, 1)).multiply(part.matrix); im.setMatrixAt(i, m); });
      im.castShadow = true; im.receiveShadow = true; im.frustumCulled = false; scene.add(im); groups.push(im);
    }
    instances += list.length;
  }
  return instances;
}
function measure(cam, frames) {
  const camera = new THREE.PerspectiveCamera(55, W / H, 0.1, 2000); camera.position.set(...cam.pos); camera.lookAt(...cam.target);
  renderer.render(scene, camera); gl.finish();
  renderer.info.reset(); renderer.info.autoReset = false;
  const t0 = performance.now();
  for (let i = 0; i < frames; i++) { key.shadow.needsUpdate = true; renderer.render(scene, camera); }
  const px = new Uint8Array(4); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const ms = (performance.now() - t0) / frames;
  const calls = renderer.info.render.calls / frames, tris = renderer.info.render.triangles / frames;
  renderer.info.autoReset = true;
  return { ms: +ms.toFixed(2), drawCalls: Math.round(calls), triangles: Math.round(tris), camera };
}
const frames = +(params.get('frames') ?? 20);
const results = { gpu, userAgent: navigator.userAgent, resolution: [W, H], three: THREE.REVISION, frames, stations: [] };
for (const cam of plan.cameras) for (const density of [1, 2, 4]) for (const mode of ['lod0', 'lod']) {
  const n = build(density, mode, cam);
  const r = measure(cam, frames);
  results.stations.push({ camera: cam.name, density, mode, instances: n, ms: r.ms, drawCalls: r.drawCalls, triangles: r.triangles });
  log(cam.name.padEnd(10) + ' density ' + density + 'x ' + mode.padEnd(5) + ' inst ' + String(n).padStart(5) + '  ' + String(r.ms).padStart(7) + ' ms  ' + String(r.drawCalls).padStart(4) + ' calls  ' + (r.triangles / 1e6).toFixed(2) + ' M tris');
  if (density === 2 && mode === 'lod') { renderer.render(scene, r.camera); results['shot_' + cam.name] = renderer.domElement.toDataURL('image/jpeg', 0.85); }
}
results.textureMemoryNote = 'see scene.json texture_bytes (KTX2 payload, GPU-compressed formats)';
window.results = results; log('done');
</script></body></html>`;

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

async function assemble() {
  const man = JSON.parse(await readFile(join(ROOT, 'dist', 'runtime', 'manifest.json'), 'utf8'));
  const cat = JSON.parse(await readFile(join(ROOT, 'dist', 'runtime', 'catalog.json'), 'utf8'));
  const veg = cat.assets.filter((a) => a.vegetation);
  if (!veg.length) throw new Error('no packaged vegetation: run factory/veg.py run --batch demo first');
  await rm(OUT, { recursive: true, force: true });
  await mkdir(join(OUT, 'three', 'build'), { recursive: true });
  await cp(join(ROOT, 'node_modules/three/build/three.module.js'), join(OUT, 'three/build/three.module.js'));
  await cp(join(ROOT, 'node_modules/three/build/three.core.js'), join(OUT, 'three/build/three.core.js')).catch(() => {});
  // only the modules the engine's loader set-up needs (keeps the bench portable: ~40 files)
  for (const f of ['loaders/GLTFLoader.js', 'loaders/KTX2Loader.js', 'utils/BufferGeometryUtils.js', 'utils/WorkerPool.js', 'utils/SkeletonUtils.js',
    'math/ColorSpaces.js', 'libs/ktx-parse.module.js', 'libs/zstddec.module.js', 'libs/meshopt_decoder.module.js', 'libs/basis/basis_transcoder.js',
    'libs/basis/basis_transcoder.wasm', 'objects/Sky.js']) await cp(join(ROOT, 'node_modules/three/examples/jsm', f), join(OUT, 'three/examples/jsm', f));
  const assets = {};
  for (const a of veg) {
    const lods = a.lods.sort((x, y) => x.lod - y.lod);
    for (const l of lods) await cp(join(ROOT, 'dist', 'runtime', l.url), join(OUT, l.url));
    assets[a.id] = { lods: lods.map((l) => './' + l.url), switch_m: a.vegetation.lod_switch_m, category: a.vegetation.category, bytes: lods.map((l) => l.bytes) };
  }
  // street: 120 m, 7 m road, 4.5 m sidewalks with tree pits every 8 m and planting strips
  const by = (cat) => Object.keys(assets).filter((id) => assets[id].category === cat || (cat === 'tree' && /tree/.test(assets[id].category)));
  const trees = [...by('tree'), ...by('palm')], shrubs = by('shrub'), low = [...by('flower'), ...by('ornamental_grass')];
  const R = rng(7), inst = [];
  for (let x = -56; x <= 56; x += 8) for (const side of [-1, 1]) {
    const id = trees[Math.abs(Math.round(x / 8) + (side > 0 ? 1 : 0)) % trees.length];
    inst.push({ asset: id, at: [x + (R() - 0.5), 0, side * 6.2], rotY: R() * 6.28, layer: 'tree', k: 0 });
  }
  for (let k = 0; k < 4; k++) for (let x = -58; x <= 58; x += 2.2) for (const side of [-1, 1]) {
    if (R() < 0.35) inst.push({ asset: shrubs[Math.floor(R() * shrubs.length)], at: [x + R() * 1.5, 0, side * (8.6 + R() * 1.2)], rotY: R() * 6.28, layer: 'shrub', k });
    for (let j = 0; j < 3; j++) inst.push({ asset: low[Math.floor(R() * low.length)], at: [x + R() * 2.2, 0, side * (7.4 + R() * 3.0)], rotY: R() * 6.28, layer: 'low', k });
  }
  const cameras = [
    { name: 'sidewalk', pos: [-50, 1.7, 4.2], target: [0, 2.5, 6] },
    { name: 'street', pos: [-58, 4, 0], target: [0, 3, 0] },
    { name: 'aerial', pos: [-45, 35, -45], target: [0, 0, 0] },
  ];
  const plan = { generatedAt: new Date().toISOString(), length: 120, assets, instances: inst, cameras,
    texture_bytes: Object.fromEntries(veg.map((a) => [a.id, a.lods.map((l) => (l.textures ?? []).reduce((s, t) => s + (t.bytes ?? 0), 0))])) };
  await writeFile(join(OUT, 'scene.json'), JSON.stringify(plan, null, 1));
  await writeFile(join(OUT, 'index.html'), PAGE);
  console.log(`assembled ${OUT}: ${Object.keys(assets).length} assets, ${inst.length} instance slots (trees ${inst.filter((i) => i.layer === 'tree').length})`);
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.glb': 'model/gltf-binary' };
async function run() {
  const { chromium } = require('playwright');
  const server = createServer(async (req, res) => {
    const p = normalize(join(OUT, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
    if (!p.startsWith(OUT)) { res.writeHead(403); return res.end(); }
    try { const b = await readFile(p.endsWith('/') ? join(p, 'index.html') : p); res.writeHead(200, { 'content-type': TYPES[extname(p)] ?? 'application/octet-stream' }); res.end(b); }
    catch { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('pageerror', (e) => console.error(String(e)));
  await page.goto(`http://127.0.0.1:${server.address().port}/index.html?w=1280&h=720&frames=3`);
  await page.waitForFunction(() => window.results, null, { timeout: 1800000 });
  const r = await page.evaluate(() => window.results);
  for (const k of Object.keys(r).filter((k) => k.startsWith('shot_'))) { await writeFile(join(OUT, `${k}.jpg`), Buffer.from(r[k].split(',')[1], 'base64')); delete r[k]; }
  r.note = 'SwiftShader (CPU) timings: not representative of GPUs. Draw calls and triangles are exact.';
  await writeFile(join(OUT, 'results-swiftshader.json'), JSON.stringify(r, null, 2));
  for (const s of r.stations) console.log(`${s.camera.padEnd(9)} ${s.density}x ${s.mode.padEnd(4)} inst ${String(s.instances).padStart(5)} ${String(s.drawCalls).padStart(4)} calls ${(s.triangles / 1e6).toFixed(2)} M tris ${s.ms} ms`);
  await browser.close(); server.close();
}

await assemble();
if (!process.argv.includes('--assemble')) await run();
