// Modular kit viewer / composer in three.js (same loader set-up as browser-check.mjs).
//   node tools/kit-demo.mjs sheet <out.png> <asset-id ...>          one row per kit, pieces labelled
//   node tools/kit-demo.mjs compose <layout.json> <out-prefix>        place kit pieces, render views
// layout.json: { "views":[{"name","pos":[x,y,z],"target":[x,y,z],"fov"}], "sun":[x,y,z],
//                "place":[{"kit":"<asset-id>","piece":0,"pos":[x,y,z],"rotY":deg,"scale":[sx,sy,sz]}],
//                "ground":"#8c877f" }
// A kit GLB holds one node per piece (<stem>_LOD0_pNN); node translation is preview layout only,
// so composing uses each piece's mesh at the identity transform (the kit's snapping origin).
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { chromium } = createRequire(import.meta.url)('playwright');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.glb': 'model/gltf-binary', '.png': 'image/png' };
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#000}</style>
<script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js","three/addons/":"/node_modules/three/examples/jsm/"}}</script></head>
<body><script type="module">
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
const W = innerWidth, H = innerHeight;
const TIER = new URLSearchParams(location.search).get('tier') || 'high';   // low | medium | high
const TIERS = { low: { scale: 0.75, msaa: false, shadowPx: 1024, shadowCover: 26 }, medium: { scale: 1, msaa: true, shadowPx: 2048, shadowCover: 60 }, high: { scale: 1, msaa: true, shadowPx: 4096, shadowCover: 0 } };
const Q = TIERS[TIER] || TIERS.high;
const renderer = new THREE.WebGLRenderer({ antialias: Q.msaa, preserveDrawingBuffer: true });
renderer.setSize(W, H); renderer.setPixelRatio(Q.scale);
renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 0.9;
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);
const ktx2 = new KTX2Loader().setTranscoderPath('/node_modules/three/examples/jsm/libs/basis/').detectSupport(renderer);
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).setKTX2Loader(ktx2);
const cache = {};
async function kit(id, lod = 0) {
  const ck = id + '@' + lod;
  if (!cache[ck]) cache[ck] = Promise.all([loader.loadAsync('/glb/' + id + '/' + lod), fetch('/build/' + id).then((r) => r.json())]).then(([g, b]) => {
    const ps = []; g.scene.updateMatrixWorld(true); g.scene.traverse((o) => { if (o.isMesh) ps.push(o); }); ps.sort((a, b) => a.name.localeCompare(b.name));
    const info = (b.info['lod' + lod + '_info'] || b.info.lod0_info).pieces; let x = 0;
    ps.forEach((p, i) => {   // preview offset (layout_offset_x_m, or recomputed from sizes for older builds)
      const pi = info[i]; const off = pi.layout_offset_x_m ?? (x - pi.min_m[0]); x += pi.size_m[0] + 0.5;
      p.userData.base = p.matrixWorld.clone().premultiply(new THREE.Matrix4().makeTranslation(-off, 0, 0));
    });
    return { scene: g.scene, pieces: ps };
  });
  return cache[ck];
}
function stage(sunDir, ground, extent) {
  const scene = new THREE.Scene();
  const sky = new Sky(); sky.scale.setScalar(4000);
  const u = sky.material.uniforms; u.turbidity.value = 3; u.rayleigh.value = 1.4; u.mieCoefficient.value = 0.004; u.mieDirectionalG.value = 0.8;
  const sun = new THREE.Vector3(...sunDir).normalize(); u.sunPosition.value.copy(sun); scene.add(sky);
  const pm = new THREE.PMREMGenerator(renderer); const env = new THREE.Scene(); env.add(sky.clone());
  scene.environment = pm.fromScene(env, 0.02).texture; scene.environmentIntensity = 0.3;
  scene.add(new THREE.HemisphereLight(0xdfe9ff, 0x8a7a66, 0.2));
  const key = new THREE.DirectionalLight(0xfff1dc, 1.5); key.position.copy(sun).multiplyScalar(120); key.castShadow = true;
  key.shadow.mapSize.setScalar(Q.shadowPx); window.__key = key; key.shadow.bias = -0.0004; key.shadow.normalBias = 0.05;
  const s = key.shadow.camera; s.left = s.bottom = -extent; s.right = s.top = extent; s.far = 400; s.updateProjectionMatrix();
  scene.add(key, key.target);
  if (ground) { const g = new THREE.Mesh(new THREE.PlaneGeometry(600, 600), new THREE.MeshStandardMaterial({ color: ground, roughness: 0.95 })); g.rotation.x = -Math.PI / 2; g.position.y = -0.002; g.receiveShadow = true; scene.add(g); }
  return scene;
}
window.sheet = async (ids) => {
  const scene = stage([0.4, 0.8, 1.0], '#6f6a62', 120);
  let z = 0; const labels = []; let maxX = 0;
  for (const id of ids) {
    const k = await kit(id); const g = k.scene.clone(true);
    g.traverse((o) => { if (o.isMesh) { o.castShadow = o.receiveShadow = true; } });
    const box = new THREE.Box3().setFromObject(g); const sz = box.getSize(new THREE.Vector3());
    g.position.set(-box.min.x, 0, z - box.max.z); scene.add(g);
    maxX = Math.max(maxX, sz.x);
    k.pieces.forEach((p, i) => { const b = new THREE.Box3().setFromObject(p); labels.push({ id, i, x: (b.min.x + b.max.x) / 2 - box.min.x, y: b.max.y + 0.3, z: z - box.max.z + (b.min.z + b.max.z) / 2 }); });
    z -= sz.z + 2.5;
  }
  const cam = new THREE.PerspectiveCamera(30, W / H, 0.1, 2000);
  const cx = maxX / 2, d = Math.max(maxX * 1.1, -z * 2.2);
  cam.position.set(cx, d * 0.35, d * 0.85 + 3); cam.lookAt(cx, 1.2, z / 2 - 1);
  renderer.render(scene, cam);
  return labels.map((l) => { const v = new THREE.Vector3(l.x, l.y, l.z).project(cam); return { ...l, sx: (v.x + 1) / 2 * W, sy: (1 - v.y) / 2 * H }; });
};
window.compose = async (L0) => { let L = { ...L0, tier: TIER };
  if (TIER === 'medium' && L.lod_dist) L.lod_dist = L.lod_dist.map((d) => d * 0.4);   // medium: LOD0 only up close
  const scene = stage(L.sun || [0.5, 0.7, 0.6], L.ground ?? '#8c877f', L.extent || 60);
  // optimize: merge each building's pieces per material (few draw calls), instance repeated props/curbs
  const opt = !!L.optimize, LOW = L.tier === 'low', merged = new Map(), inst = new Map();
  const LOFF = LOW ? 1 : 0;   // low tier (integrated GPU): start one LOD further
  const LODS = L.lod_dist ? L.lod_dist.map((_, i) => i) : [0];   // lod_dist e.g. [0, 35, 110]
  const toFloat = (geo, mat4) => {
    const g = new THREE.BufferGeometry();
    for (const n of ['position', 'normal', 'uv']) { const a = geo.getAttribute(n); if (!a) continue; const f = new Float32Array(a.count * a.itemSize); for (let i = 0; i < a.count; i++) for (let c = 0; c < a.itemSize; c++) f[i * a.itemSize + c] = a.getComponent(i, c); g.setAttribute(n, new THREE.BufferAttribute(f, a.itemSize)); }
    if (geo.index) g.setIndex(Array.from(geo.index.array)); else g.setIndex([...Array(g.getAttribute('position').count).keys()]);
    if (!g.getAttribute('uv')) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.getAttribute('position').count * 2), 2));
    g.applyMatrix4(mat4); return g;
  };
  for (const p of L.place) {
    const k = await kit(p.kit); const src = k.pieces[p.piece ?? 0];
    if (opt) {
      if (!src) throw new Error('no piece ' + p.piece + ' in ' + p.kit);
      const gm = new THREE.Matrix4().compose(new THREE.Vector3(...p.pos), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, THREE.MathUtils.degToRad(p.rotY || 0), 0)), new THREE.Vector3(...(p.scale || [1, 1, 1])));
      const world = gm.multiply(src.userData.base);
      if (p.g && p.g !== 'props' && p.g !== 'curb') {
        for (const lod of LODS) {
          const kl = await kit(p.kit, Math.min(lod + LOFF, 2)).catch(() => null); const sl = kl && kl.pieces[p.piece ?? 0]; if (!sl) continue;
          const wl = new THREE.Matrix4().compose(new THREE.Vector3(...p.pos), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, THREE.MathUtils.degToRad(p.rotY || 0), 0)), new THREE.Vector3(...(p.scale || [1, 1, 1]))).multiply(sl.userData.base);
          const key = p.g + '|' + lod + '|' + sl.material.uuid; if (!merged.has(key)) merged.set(key, { g: p.g, lod, mat: sl.material, geos: [] }); merged.get(key).geos.push(toFloat(sl.geometry, wl));
        }
      }
      else { const ch = Math.floor(p.pos[0] / (L.chunk_m || 32)) + ',' + Math.floor(p.pos[2] / (L.chunk_m || 32)); const key = ch + '|' + p.kit + '#' + (p.piece ?? 0); if (!inst.has(key)) inst.set(key, { ch, kit: p.kit, piece: p.piece ?? 0, ms: [], g: p.g }); inst.get(key).ms.push({ pos: p.pos, rotY: p.rotY || 0, scale: p.scale }); }
      continue;
    }
    if (!src) throw new Error('no piece ' + p.piece + ' in ' + p.kit);
    const m = new THREE.Mesh(src.geometry, src.material); m.castShadow = m.receiveShadow = true;
    m.matrixAutoUpdate = false; m.matrix.copy(src.userData.base);
    const g = new THREE.Group(); g.add(m);
    g.position.set(...p.pos); g.rotation.y = THREE.MathUtils.degToRad(p.rotY || 0); if (p.scale) g.scale.set(...p.scale);
    scene.add(g);
  }
  const tl = new THREE.TextureLoader();
  const surf = (b) => {
    // Megascans surface (B/N/ORM PNGs) tiled by world size on the box top face
    const code = b.surf.split('_').pop(), rep = [b.size[0] / (b.tile || 2), b.size[2] / (b.tile || 2)];
    const t = (n, srgb) => { const x = tl.load('/surf/' + b.surf + '/T_' + code + '_2K_' + n + '.png'); x.wrapS = x.wrapT = THREE.RepeatWrapping; x.repeat.set(...rep); x.anisotropy = 8; if (srgb) x.colorSpace = THREE.SRGBColorSpace; return x; };
    const orm = t('ORM');
    return new THREE.MeshStandardMaterial({ map: t('B', true), normalMap: t('N'), roughnessMap: orm, aoMap: orm, metalness: 0, color: b.tint || '#ffffff' });
  };
  const lodObj = new Map();
  for (const { g, lod, mat, geos } of merged.values()) {
    const m = new THREE.Mesh(mergeGeometries(geos), mat); m.castShadow = m.receiveShadow = true;
    if (!L.lod_dist) { scene.add(m); continue; }
    if (!lodObj.has(g)) lodObj.set(g, L.lod_dist.map(() => new THREE.Group()));
    lodObj.get(g)[lod].add(m);
  }
  for (const levels of lodObj.values()) {
    const o = new THREE.LOD(); const c = new THREE.Box3(); levels.forEach((gr) => c.expandByObject(gr)); const ctr = c.getCenter(new THREE.Vector3());
    levels.forEach((gr, i) => { gr.position.sub(ctr); o.addLevel(gr, L.lod_dist[i]); }); o.position.copy(ctr); scene.add(o);
  }
  // props/curbs: instanced per street chunk; chunk LOD = [kit LOD0 | LOD1 | hidden] (low tier: LOD1 | hidden)
  const chunks = new Map(), PD = L.prop_lod_dist || [0, 25, 90];
  for (const it of inst.values()) {
    if (!chunks.has(it.ch)) chunks.set(it.ch, { levels: [new THREE.Group(), new THREE.Group()], box: new THREE.Box3() });
    const c = chunks.get(it.ch);
    for (const lv of [0, 1]) {
      const kl = await kit(it.kit, Math.min(lv + LOFF, 1)).catch(() => null) || await kit(it.kit, 0); const sl = kl.pieces[it.piece];
      const m = new THREE.InstancedMesh(sl.geometry, sl.material, it.ms.length);
      it.ms.forEach((q, i) => { const w = new THREE.Matrix4().compose(new THREE.Vector3(...q.pos), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, THREE.MathUtils.degToRad(q.rotY), 0)), new THREE.Vector3(...(q.scale || [1, 1, 1]))).multiply(sl.userData.base); m.setMatrixAt(i, w); c.box.expandByPoint(new THREE.Vector3(...q.pos)); });
      m.castShadow = !LOW; m.receiveShadow = true; m.computeBoundingSphere(); c.levels[lv].add(m);
    }
  }
  for (const c of chunks.values()) {
    const o = new THREE.LOD(); const ctr = c.box.getCenter(new THREE.Vector3()); o.position.copy(ctr);
    c.levels.forEach((gr, i) => { gr.position.sub(ctr); o.addLevel(gr, PD[i]); }); o.addLevel(new THREE.Object3D(), PD[2]); scene.add(o);
  }
  if (opt) {   // plain-colour boxes merged per colour
    const byCol = new Map(), rest = [];
    for (const b of L.boxes || []) { if (b.surf) { rest.push(b); continue; } const g = new THREE.BoxGeometry(...b.size); g.translate(...b.pos); const key = b.color + '|' + (b.rough ?? 0.9); if (!byCol.has(key)) byCol.set(key, []); byCol.get(key).push(g); }
    for (const [key, gs] of byCol) { const [color, rough] = key.split('|'); const m = new THREE.Mesh(mergeGeometries(gs), new THREE.MeshStandardMaterial({ color, roughness: +rough })); m.castShadow = m.receiveShadow = true; scene.add(m); }
    L = { ...L, boxes: rest };
  }
  for (const b of L.boxes || []) { const m = new THREE.Mesh(new THREE.BoxGeometry(...b.size), b.surf ? surf(b) : new THREE.MeshStandardMaterial({ color: b.color, roughness: b.rough ?? 0.9 })); m.position.set(...b.pos); m.receiveShadow = m.castShadow = true; scene.add(m); }
  // purchasable slots (storefront sign/display/awning, ads): one mesh per slot, own material,
  // UV 0..1 over the whole face, named 'slot:<id>' so the engine can swap content at runtime
  const card = (s) => {
    const c = s.content || {}, ar = s.size[0] / s.size[1], long = LOW ? 512 : 1024;
    const cw = ar >= 1 ? long : long * ar, ch = ar >= 1 ? long / ar : long;
    const cv = document.createElement('canvas'); cv.width = Math.round(cw); cv.height = Math.round(ch);
    const g = cv.getContext('2d'); g.fillStyle = c.bg || '#1d3557'; g.fillRect(0, 0, cv.width, cv.height);
    if (s.type === 'awning') { g.fillStyle = c.fg || '#f1faee'; const n = Math.max(6, Math.round(s.size[0] / 0.35)); for (let i = 0; i < n; i += 2) g.fillRect(i * cv.width / n, 0, cv.width / n, cv.height); }
    else {
      const m = Math.min(cv.width, cv.height) * 0.06; g.strokeStyle = c.fg || '#f1faee'; g.lineWidth = m * 0.4; g.strokeRect(m, m, cv.width - 2 * m, cv.height - 2 * m);
      g.fillStyle = c.fg || '#f1faee'; g.textAlign = 'center'; g.textBaseline = 'middle';
      const lines = [c.title || s.type.toUpperCase(), c.sub || '', c.foot || ''].filter(Boolean);
      const fs = Math.min(cv.height / (lines.length + 1.2), cv.width / (Math.max(...lines.map((l) => l.length)) * 0.62));
      lines.forEach((l, i) => { g.font = (i === 0 ? 'bold ' : '') + Math.round(fs * (i === 0 ? 1 : 0.62)) + 'px sans-serif'; g.fillText(l, cv.width / 2, cv.height / 2 + (i - (lines.length - 1) / 2) * fs * 1.05); });
    }
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
  };
  const slotMeshes = [], frames = [];
  for (const s of L.slots || []) {
    const grp = new THREE.Group(); grp.position.set(...s.pos); grp.rotation.y = THREE.MathUtils.degToRad(s.rotY || 0);
    const tex = card(s), glow = ['display', 'screen', 'bus_panel'].includes(s.type);
    const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55, side: s.type === 'awning' ? THREE.DoubleSide : THREE.FrontSide, emissive: glow ? 0xffffff : 0x000000, emissiveMap: glow ? tex : null, emissiveIntensity: glow ? (s.type === 'screen' ? 1.0 : 0.55) : 0 });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(s.size[0], s.size[1]), mat);
    m.name = 'slot:' + s.id; m.userData.slot = { id: s.id, type: s.type, size_m: s.size, aspect: +(s.size[0] / s.size[1]).toFixed(3) };
    m.castShadow = s.type === 'awning' || s.type === 'sign'; m.receiveShadow = true;
    if (s.type === 'awning') { const dp = s.depth || 1, dr = s.drop || 0.4; m.geometry = new THREE.PlaneGeometry(s.size[0], Math.hypot(dp, dr)); m.rotation.x = -Math.atan2(dp, dr); m.position.set(0, -dr / 2, dp / 2); }
    grp.add(m);
    if (s.type === 'screen' || s.type === 'billboard' && s.double) { const back = m.clone(); back.rotation.y = Math.PI; back.position.z = -0.08; back.name = m.name + ':back'; grp.add(back); }
    grp.updateMatrixWorld(true);
    const frame = (w, h, d, x, y, z) => { const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); g.applyMatrix4(grp.matrixWorld); frames.push(g); };
    if (s.type === 'sign' || s.type === 'poster') frame(s.size[0] + 0.08, s.size[1] + 0.08, 0.06, 0, 0, -0.035);
    if (s.type === 'billboard') { frame(s.size[0] + 0.3, s.size[1] + 0.3, 0.25, 0, 0, -0.14); for (const x of [-s.size[0] / 3, s.size[0] / 3]) frame(0.25, s.post || 3, 0.25, x, -s.size[1] / 2 - (s.post || 3) / 2, -0.3, '#3a3c40'); }
    if (s.type === 'screen') frame(s.size[0] + 0.12, s.size[1] + 0.12, 0.05, 0, 0, -0.04);
    if (s.type === 'bus_panel') { frame(s.size[0] + 0.16, s.size[1] + 0.5, 0.12, 0, 0.1, -0.07, '#2b2e33'); }
    if (L.slot_cull_m) { const o = new THREE.LOD(); o.position.copy(grp.position); grp.position.set(0, 0, 0); const wrap = new THREE.Group(); wrap.add(grp); o.addLevel(wrap, 0); o.addLevel(new THREE.Object3D(), L.slot_cull_m); scene.add(o); } else scene.add(grp);
    slotMeshes.push(m.userData.slot);
  }
  if (frames.length) { const fm = new THREE.Mesh(mergeGeometries(frames), new THREE.MeshStandardMaterial({ color: '#26282c', roughness: 0.6, metalness: 0.3 })); fm.castShadow = fm.receiveShadow = true; scene.add(fm); }
  window.__slots = slotMeshes;
  await new Promise((r) => { THREE.DefaultLoadingManager.onLoad = r; setTimeout(r, 15000); });
  window.__scene = scene;
};
window.view = (v) => { const cam = new THREE.PerspectiveCamera(v.fov || 45, W / H, 0.1, 3000); cam.position.set(...v.pos); cam.lookAt(...v.target);
  const key = window.__key; if (key && Q.shadowCover) { const fwd = new THREE.Vector3(...v.target).sub(cam.position).setY(0).normalize(); const c = cam.position.clone().addScaledVector(fwd, Q.shadowCover / 2).setY(0); const d = key.position.clone().sub(key.target.position); key.target.position.copy(c); key.position.copy(c).add(d); key.target.updateMatrixWorld(); const sc = key.shadow.camera; sc.left = sc.bottom = -Q.shadowCover / 2; sc.right = sc.top = Q.shadowCover / 2; sc.updateProjectionMatrix(); } renderer.info.autoReset = false; renderer.info.reset(); renderer.render(window.__scene, cam);
  const r = renderer.info.render; return { calls: r.calls, triangles: r.triangles }; };
window.stats = () => {
  const tex = new Set(), mats = new Set(); let meshes = 0, tris = 0;
  window.__scene.traverse((o) => { if (!o.isMesh) return; meshes++; const n = o.geometry.index ? o.geometry.index.count / 3 : o.geometry.getAttribute('position').count / 3; tris += n * (o.isInstancedMesh ? o.count : 1); for (const m of [].concat(o.material)) { mats.add(m); for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap']) if (m[k]) tex.add(m[k]); } });
  let bytes = 0;
  for (const t of tex) { if (t.isCompressedTexture) { for (const mm of t.mipmaps || []) bytes += mm.data.byteLength; } else { const im = t.image || {}; bytes += (im.width || 0) * (im.height || 0) * 4 * 1.33; } }
  const fmts = {}; for (const t of tex) fmts[t.format] = (fmts[t.format] || 0) + 1;
  const byKind = {}; window.__scene.traverse((o) => { if (!o.isMesh) return; const k = o.isInstancedMesh ? 'instanced' : (o.name.startsWith('slot:') ? 'slots' : (o.parent && o.parent.parent && o.parent.parent.isLOD ? 'buildings' : 'other')); const n = (o.geometry.index ? o.geometry.index.count / 3 : o.geometry.getAttribute('position').count / 3) * (o.isInstancedMesh ? o.count : 1); byKind[k] = (byKind[k] || 0) + Math.round(n); });
  return { formats: fmts, tris_by_kind: byKind, meshes, materials: mats.size, textures: tex.size, texture_mb: +(bytes / 1048576).toFixed(1), scene_triangles: Math.round(tris) };
};
window.ready = true;
</script></body></html>`;
const server = createServer(async (req, res) => {
  try {
    const url = decodeURIComponent(req.url.split('?')[0]);
    if (url === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(PAGE); }
    let file;
    if (url.startsWith('/glb/')) { const [id, lod = '0'] = url.slice(5).split('/'); if (!/^[\w.\-]+$/.test(id) || !/^\d$/.test(lod)) throw new Error('bad id'); file = join(ROOT, 'work', id, 'opt', `${id.replace(/\./g, '_')}_LOD${lod}.glb`); }
    else if (url.startsWith('/surf/')) { const [, , name, f] = url.split('/'); if (!/^[\w\-]+$/.test(name) || !/^[\w\-.]+\.png$/.test(f)) throw new Error('bad surf'); file = join(process.env.KIT_DEMO_SURFACES || join(ROOT, 'third_party', 'fab_surfaces'), name, f); }
    else if (url.startsWith('/build/')) { const id = url.slice(7); if (!/^[\w.\-]+$/.test(id)) throw new Error('bad id'); file = join(ROOT, 'work', id, 'build.json'); }
    else { file = normalize(join(ROOT, url)); if (!file.startsWith(join(ROOT, 'node_modules'))) throw new Error('forbidden'); }
    const data = await readFile(file); res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }); res.end(data);
  } catch (e) { res.writeHead(404); res.end(String(e)); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const [mode, a, ...rest] = process.argv.slice(2);
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
page.on('console', (m) => { if (m.type() === 'error') console.error('page:', m.text()); });
await page.goto(`http://127.0.0.1:${port}/`); await page.waitForFunction(() => window.ready);
if (mode === 'sheet') {
  const labels = await page.evaluate((ids) => window.sheet(ids), rest);
  await page.evaluate((ls) => { for (const l of ls) { const d = document.createElement('div'); d.textContent = l.i === 0 ? `${l.id.replace(/^kit\.\w+\.\w+\.ms_/, '')} #0` : '#' + l.i; Object.assign(d.style, { position: 'fixed', left: l.sx + 'px', top: l.sy + 'px', color: '#fff', font: '13px sans-serif', background: 'rgba(0,0,0,.55)', padding: '1px 4px', transform: 'translate(-50%,-100%)' }); document.body.appendChild(d); } }, labels);
  await mkdir(dirname(a), { recursive: true }); await page.screenshot({ path: a });
  console.log('wrote', a);
} else if (mode === 'compose') {
  const L = JSON.parse(await readFile(a, 'utf8'));
  await page.setViewportSize({ width: L.width || 1600, height: L.height || 900 });
  await page.goto(`http://127.0.0.1:${port}/?tier=${L.tier || 'high'}`); await page.waitForFunction(() => window.ready);
  await page.evaluate((L) => window.compose(L), L);
  console.log('scene', JSON.stringify(await page.evaluate(() => window.stats())));
  for (const v of L.views) { const st = await page.evaluate((v) => window.view(v), v); console.log('view', v.name, JSON.stringify(st)); const out = `${rest[0]}_${v.name}.png`; await mkdir(dirname(out), { recursive: true }); await page.screenshot({ path: out }); console.log('wrote', out); }
}
await browser.close(); server.close();
