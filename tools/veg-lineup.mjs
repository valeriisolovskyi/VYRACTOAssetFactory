// Standard three.js lineup preview for packaged vegetation: the same lighting as the bench
// (sky + PMREM environment, ACES 1.3, sun with PCF shadows), assets side by side left to right,
// seen from the sunny side (sun behind the camera, slightly to the left).
// It shows how the assets look in the engine, which is what an art review needs (Cycles previews
// are offline renders).
//
//   node tools/veg-lineup.mjs [--lods] [--out file.jpg] [--w 2400 --h 1000] <asset id>...
//   --lods   show LOD0 / LOD1 / LOD2 of each id side by side (LOD consistency review)
//   --eye x,y,z --look x,y,z [--fov deg]   custom camera in metres, x relative to the first item
//            (close-ups, e.g. pedestrian eye height 1.7 m)
//
// Reads dist/runtime/catalog.json (run factory/veg.py run first). Headless Chromium (SwiftShader).
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); if (i < 0) return d; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const out = opt('--out', join(ROOT, 'dist', 'lineup.jpg'));
const W = +opt('--w', 2400), H = +opt('--h', 1000);
const eye = opt('--eye', null), look = opt('--look', null), fovArg = +opt('--fov', 30);
const lods = argv.includes('--lods'); const ids = argv.filter((a) => !a.startsWith('--'));
if (!ids.length) { console.error('usage: node tools/veg-lineup.mjs [--lods] [--out f.jpg] <asset id>...'); process.exit(2); }

const cat = JSON.parse(await readFile(join(ROOT, 'dist', 'runtime', 'catalog.json'), 'utf8'));
const items = [];
for (const id of ids) {
  const a = cat.assets.find((x) => x.id === id);
  if (!a) { console.error(`not packaged: ${id}`); process.exit(1); }
  const ls = a.lods.sort((x, y) => x.lod - y.lod);
  for (const l of (lods ? ls : ls.slice(0, 1))) items.push({ label: lods ? `${id} LOD${l.lod}` : id, url: '/dist/runtime/' + l.url, width: a.dimensions_m.width_x });
}

const PAGE = `<!doctype html><html><head><meta charset="utf-8">
<script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js","three/addons/":"/node_modules/three/examples/jsm/"}}</script></head>
<body style="margin:0"><script type="module">
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { Sky } from 'three/addons/objects/Sky.js';
const items = ${JSON.stringify(items)}; const W = ${W}, H = ${H}; const EYE = ${JSON.stringify(eye)}, LOOK = ${JSON.stringify(look)};
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setSize(W, H); renderer.setPixelRatio(1);
renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.3;
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap; document.body.appendChild(renderer.domElement);
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
  .setKTX2Loader(new KTX2Loader().setTranscoderPath('/node_modules/three/examples/jsm/libs/basis/').detectSupport(renderer));
const scene = new THREE.Scene();
const sky = new Sky(); sky.scale.setScalar(4000); const su = sky.material.uniforms;
su.turbidity.value = 3; su.rayleigh.value = 1.4; su.mieCoefficient.value = 0.004; su.mieDirectionalG.value = 0.8;
const sunDir = new THREE.Vector3(-0.55, 0.6, 0.45).normalize(); su.sunPosition.value.copy(sunDir); scene.add(sky);
const pm = new THREE.PMREMGenerator(renderer); const es = new THREE.Scene(); es.add(sky.clone());
scene.environment = pm.fromScene(es, 0.02).texture; scene.environmentIntensity = 0.4;
scene.add(new THREE.HemisphereLight(0xdfe9ff, 0x8a7a66, 0.2));
const key = new THREE.DirectionalLight(0xfff1dc, 2.2); key.castShadow = true;
key.shadow.mapSize.set(4096, 4096); key.shadow.bias = -0.0004; key.shadow.normalBias = 0.03; scene.add(key, key.target);
const ground = new THREE.Mesh(new THREE.PlaneGeometry(600, 600), new THREE.MeshStandardMaterial({ color: 0x8c877f, roughness: 0.95 }));
ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
let x = 0; const gap = 1.5; let maxH = 0; let x0 = null;
for (const it of items) {
  const g = await loader.loadAsync(it.url);
  g.scene.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  const box = new THREE.Box3().setFromObject(g.scene); const s = box.getSize(new THREE.Vector3());
  x += Math.max(s.x, s.z) / 2; g.scene.position.x = x; if (x0 === null) x0 = x; x += Math.max(s.x, s.z) / 2 + gap; maxH = Math.max(maxH, s.y);
  scene.add(g.scene);
}
const span = x - gap, cx = span / 2;
Object.assign(key.shadow.camera, { left: -span, right: span, top: span, bottom: -span, near: 1, far: span * 4 + 200 });
key.position.set(cx, 0, 0).addScaledVector(sunDir, span * 1.5 + 60); key.target.position.set(cx, 0, 0); key.shadow.camera.updateProjectionMatrix();
const fov = ${fovArg}, cam = new THREE.PerspectiveCamera(fov, W / H, 0.1, 5000);
const fit = Math.max(span / (W / H), maxH * 1.15) / 2 / Math.tan(THREE.MathUtils.degToRad(fov / 2));
cam.position.set(cx, maxH * 0.42, fit * 1.05); cam.lookAt(cx, maxH * 0.45, 0);
if (EYE) { const e = EYE.split(',').map(Number), l = LOOK.split(',').map(Number); cam.position.set(x0 + e[0], e[1], e[2]); cam.lookAt(x0 + l[0], l[1], l[2]); }
renderer.render(scene, cam); renderer.render(scene, cam);
window.shot = renderer.domElement.toDataURL('image/jpeg', 0.9);
</script></body></html>`;

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.glb': 'model/gltf-binary' };
const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (path === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(PAGE); }
  const p = normalize(join(ROOT, path));
  if (!p.startsWith(join(ROOT, 'dist')) && !p.startsWith(join(ROOT, 'node_modules', 'three'))) { res.writeHead(403); return res.end(); }
  try { const b = await readFile(p); res.writeHead(200, { 'content-type': TYPES[extname(p)] ?? 'application/octet-stream' }); res.end(b); } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const { chromium } = require('playwright');
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: Math.min(W, 1600), height: Math.min(H, 900) } });
page.on('pageerror', (e) => console.error(String(e)));
await page.goto(`http://127.0.0.1:${server.address().port}/`);
await page.waitForFunction(() => window.shot, null, { timeout: 600000 });
await writeFile(out, Buffer.from((await page.evaluate(() => window.shot)).split(',')[1], 'base64'));
await browser.close(); server.close();
console.log(`wrote ${out} (${items.length} items)`);
