// VYRACTO wardrobe editor prototype (no build step). Reads ./wardrobe.json (tools/wardrobe/build-editor.mjs).
// Runtime contract: docs/WARDROBE.md. One body GLB + one GLB per slot; items are rebound to the body
// skeleton by bone name; body zones covered by items (and zones of lower item layers) are discarded
// in the fragment shader through a per-mesh uniform mask, so equipping never touches geometry.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const SLOTS = [['hair', 'Причёска'], ['top', 'Верх'], ['bottom', 'Низ'], ['feet', 'Обувь'], ['eyes', 'Очки'], ['head', 'Головной убор'],
  ['neck', 'Шея'], ['ears', 'Уши'], ['wrist', 'Запястье'], ['bag', 'Сумка'], ['beard', 'Борода'], ['brows', 'Брови']];
const view = document.getElementById('view');
const statusEl = document.getElementById('status');
const say = (t) => { statusEl.textContent = t; };

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
view.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x2a2e35);
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.6;
scene.add(new THREE.HemisphereLight(0xdfefff, 0x6a5a46, 0.45));
const sun = new THREE.DirectionalLight(0xfff1dc, 2.4);
sun.position.set(2.5, 5, 3.5); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0003; sun.shadow.normalBias = 0.01;
Object.assign(sun.shadow.camera, { left: -1.5, right: 1.5, top: 2.2, bottom: -0.3 });
scene.add(sun);
const floor = new THREE.Mesh(new THREE.CircleGeometry(1.6, 64), new THREE.MeshStandardMaterial({ color: 0x3a3f48, roughness: 0.9 }));
floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
const camera = new THREE.PerspectiveCamera(30, 1, 0.05, 50);
camera.position.set(1.1, 1.25, 4.3);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 0.95, 0); controls.minDistance = 0.6; controls.maxDistance = 6; controls.enableDamping = true;
controls.update();

const ktx2 = new KTX2Loader().setTranscoderPath('./vendor/basis/').detectSupport(renderer);
const loader = new GLTFLoader().setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder);
const cache = new Map();
const loadGlb = (url) => { if (!cache.has(url)) cache.set(url, loader.loadAsync(url)); return cache.get(url); };

function resize() {
  const w = view.clientWidth, h = view.clientHeight;
  renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
}
addEventListener('resize', resize);

// ---- zone mask -----------------------------------------------------------------------------
function zoneTable(o) { let z = null; o.traverse((n) => { if (!z && n.userData?.vyr_zones) z = n.userData.vyr_zones; }); return z && JSON.parse(z.table_json); }
const SIZES = [['S', -0.003], ['M', 0], ['L', 0.006], ['XL', 0.012]];
function installMask(mesh, table, fit) {
  if (!mesh.geometry.getAttribute('_zone') || !table) return null;
  const mask = new Float32Array(512);
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  mesh.material = mats.map((m0) => {
    const m = m0.clone();
    m.onBeforeCompile = (sh) => {
      sh.uniforms.uHide = { value: mask };
      if (fit) {   // garments only: size = offset along the normal in metres, before skinning
        sh.uniforms.uInflate = fit;
        sh.vertexShader = 'uniform float uInflate;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed += normalize(objectNormal) * uInflate;');
      }
      // flat: zone ids must not interpolate across a triangle (would light up unrelated zones)
      sh.vertexShader = 'attribute float _zone;\nflat varying float vZone;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvZone = _zone;');
      sh.fragmentShader = 'uniform float uHide[512];\nflat varying float vZone;\n' + sh.fragmentShader.replace('void main() {', 'void main() {\nif (uHide[int(vZone + 0.5)] > 0.5) discard;');
    };
    m.customProgramCacheKey = () => (fit ? 'vyr-zone-hide-fit' : 'vyr-zone-hide');
    return m;
  });
  if (mesh.material.length === 1) mesh.material = mesh.material[0];
  return { mask, table };
}
function applyMask(mk, hide) {
  if (!mk) return;
  mk.mask.fill(0);
  mk.table.forEach(([bone, band], i) => { if (hide[bone]?.includes(band)) mk.mask[i] = 1; });
}
function unionHide(items, useItems = false) {
  const h = {};
  for (const it of items) for (const [b, bands] of Object.entries((useItems && it.meta.hide_items) || it.meta.hide || {})) h[b] = [...new Set([...(h[b] || []), ...bands])];
  return h;
}

// ---- avatar --------------------------------------------------------------------------------
const state = { body: null, items: {}, colors: {}, sizes: {}, anim: 'idle' };
let catalog, avatar = null, mixer = null, gen = 0;

async function buildBody(bodyId) {
  const b = catalog.bodies.find((x) => x.id === bodyId);
  const gltf = await loadGlb(b.url);
  const { clone } = await import('three/addons/utils/SkeletonUtils.js');
  const body = clone(gltf.scene);
  const bones = {}; body.traverse((o) => { if (o.isBone) bones[o.name] = o; });
  const masks = [];
  const table = zoneTable(gltf.scene);
  body.traverse((o) => { if (o.isSkinnedMesh) { const mk = installMask(o, table); if (mk) masks.push(mk); } });
  const av = { body, bones, masks, clips: gltf.animations, items: {} };
  av.footRig = footRig(av);
  return av;
}

async function equip(av, slot, itemUrl) {
  const old = av.items[slot];
  if (old) { for (const m of old.meshes) m.removeFromParent(); delete av.items[slot]; }
  if (!itemUrl) return;
  const gltf = await loadGlb(itemUrl);
  const { clone } = await import('three/addons/utils/SkeletonUtils.js');
  const src = clone(gltf.scene);
  let meta = null; src.traverse((o) => { if (!meta && o.userData?.vyr_item) meta = o.userData.vyr_item; });
  const table = zoneTable(src);
  const meshes = [];
  src.traverse((o) => { if (o.isSkinnedMesh) meshes.push(o); });
  const fit = { value: 0 };
  const entry = { meta: meta || { slot, hide: {} }, meshes, masks: [], mats: [], fit };
  for (const m of meshes) {
    const sk = m.skeleton;
    const nb = sk.bones.map((b) => av.bones[b.name]);
    const missing = sk.bones.filter((b) => !av.bones[b.name]).map((b) => b.name);
    if (missing.length) throw new Error('item bones missing on body: ' + missing.join(', '));
    m.removeFromParent();
    av.body.add(m);
    m.bind(new THREE.Skeleton(nb, sk.boneInverses), m.bindMatrix);
    m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false;
    const mk = installMask(m, table, ['top', 'bottom', 'feet'].includes(slot) ? fit : null);
    if (mk) entry.masks.push(mk);
    else m.material = Array.isArray(m.material) ? m.material.map((x) => x.clone()) : m.material.clone();
    for (const mm of [].concat(m.material)) { mm.userData.base = mm.color.clone(); entry.mats.push(mm); if (mm.alphaTest > 0) { mm.alphaToCoverage = true; mm.side = THREE.DoubleSide; } }
  }
  av.items[slot] = entry;
}

function refreshMasks(av) {
  const all = Object.values(av.items);
  const bodyHide = unionHide(all);
  for (const mk of av.masks) applyMask(mk, bodyHide);
  for (const it of all) {
    const outer = all.filter((o) => (o.meta.layer || 0) > (it.meta.layer || 0));
    const h = unionHide(outer, true);   // hide_items: zones the outer item covers completely
    for (const mk of it.masks) applyMask(mk, h);
  }
}

// ---- heels pose (vyr_item.pose = {angle_deg, lift}) ------------------------------------------
// Feet rotate toes-down about their lateral axis, ball bones counter-rotate (toes flat), the body
// lifts by `lift`. Axes are taken from the rest pose once per body, in each bone's local frame.
function footRig(av) {
  av.body.updateMatrixWorld(true);
  const up = new THREE.Vector3(0, 1, 0), rig = [];
  for (const s of ['l', 'r']) {
    const foot = av.bones['foot_' + s], ball = av.bones['ball_' + s];
    if (!foot || !ball) continue;
    const pf = foot.getWorldPosition(new THREE.Vector3()), pb = ball.getWorldPosition(new THREE.Vector3());
    const fwd = pb.clone().sub(pf); fwd.y = 0; fwd.normalize();
    const lat = new THREE.Vector3().crossVectors(fwd, up).normalize();
    const sign = fwd.clone().applyAxisAngle(lat, 0.3).y < 0 ? 1 : -1;   // + rotation must lower the toes
    const local = (bone) => lat.clone().applyQuaternion(bone.getWorldQuaternion(new THREE.Quaternion()).invert()).normalize();
    rig.push({ foot, ball, af: local(foot), ab: local(ball), sign });
  }
  return rig;
}
function applyPose(av) {
  const pose = Object.values(av.items).map((it) => it.meta.pose).find(Boolean);
  av.body.position.y = pose ? pose.lift : 0;
  if (!pose) return;
  const a = THREE.MathUtils.degToRad(pose.angle_deg), q = new THREE.Quaternion();
  for (const f of av.footRig) {
    f.foot.quaternion.multiply(q.setFromAxisAngle(f.af, f.sign * a));
    f.ball.quaternion.multiply(q.setFromAxisAngle(f.ab, -f.sign * a));
  }
}

function applyTint(av, slot) {
  const it = av.items[slot]; if (!it) return;
  it.fit.value = SIZES.find(([k]) => k === (state.sizes[slot] || 'M'))[1];
  const k = state.colors[slot] || [1, 1, 1];
  for (const m of it.mats) m.color.copy(m.userData.base).multiply(new THREE.Color(k[0], k[1], k[2]));
}

function variantUrl(slot, logical, bodyId) {
  if (!logical) return null;
  const it = catalog.items.find((x) => x.slot === slot && x.logical === logical);
  return it?.variants[bodyId] || null;
}

async function rebuild(changedSlot) {
  const my = ++gen;
  say('загрузка…');
  try {
    if (!avatar || avatar.bodyId !== state.body || !changedSlot) {
      const av = await buildBody(state.body);
      av.bodyId = state.body;
      for (const [slot] of SLOTS) await equip(av, slot, variantUrl(slot, state.items[slot], state.body));
      if (my !== gen) return;
      if (avatar) scene.remove(avatar.body);
      avatar = av;
      avatar.body.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false; } });
      scene.add(avatar.body);
      mixer = new THREE.AnimationMixer(avatar.body);
      playAnim();
    } else {
      await equip(avatar, changedSlot, variantUrl(changedSlot, state.items[changedSlot], state.body));
      if (my !== gen) return;
    }
    refreshMasks(avatar);
    for (const [slot] of SLOTS) applyTint(avatar, slot);
    const tris = countTris(avatar.body);
    say(`${catalog.bodies.find((b) => b.id === state.body).name} · ${tris.toLocaleString('ru')} треугольников`);
  } catch (e) { console.error(e); say('ошибка: ' + e.message); }
}

function countTris(root) { let n = 0; root.traverse((o) => { if (o.isMesh && o.visible) n += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; }); return Math.round(n); }

function playAnim() {
  if (!mixer || !avatar) return;
  mixer.stopAllAction();
  const clip = avatar.clips.find((c) => c.name === state.anim) || avatar.clips[0];
  if (clip) mixer.clipAction(clip).play();
}

// ---- UI ------------------------------------------------------------------------------------
const rgb = (c) => `rgb(${c.map((v) => Math.round(Math.min(1, v) * 255)).join(',')})`;
function group(title, options, current, onPick, swatches) {
  const s = document.createElement('section');
  s.innerHTML = `<h2>${title}</h2><div class="opts"></div>`;
  const box = s.querySelector('.opts');
  for (const [val, label] of options) {
    const b = document.createElement('button');
    b.className = 'opt' + (val === current ? ' on' : ''); b.textContent = label;
    b.onclick = () => { box.querySelectorAll('.opt').forEach((x) => x.classList.remove('on')); b.classList.add('on'); onPick(val); };
    box.appendChild(b);
  }
  if (swatches) s.appendChild(swatches);
  return s;
}
function swatchRow(slot) {
  const row = document.createElement('div'); row.className = 'sw';
  const draw = () => {
    row.innerHTML = '';
    const it = catalog.items.find((x) => x.slot === slot && x.logical === state.items[slot]);
    if (!it || !it.tint?.palette) return;
    it.tint.palette.forEach((k, i) => {
      const b = document.createElement('button');
      const base = it.tint.default || [1, 1, 1];
      b.style.background = rgb(base.map((v, j) => v * k[j]));
      if (JSON.stringify(state.colors[slot] || [1, 1, 1]) === JSON.stringify(k)) b.className = 'on';
      b.title = 'цвет ' + (i + 1);
      b.onclick = () => { state.colors[slot] = k; applyTint(avatar, slot); draw(); };
      row.appendChild(b);
    });
  };
  row.redraw = draw;
  return row;
}

function ui() {
  const c = document.getElementById('controls'); c.innerHTML = '';
  c.appendChild(group('Тело', catalog.bodies.map((b) => [b.id, b.name]), state.body, (v) => { state.body = v; rebuild(); }));
  for (const [slot, title] of SLOTS) {
    const opts = catalog.items.filter((x) => x.slot === slot).map((x) => [x.logical, x.name]);
    const sw = swatchRow(slot);
    c.appendChild(group(title, [[null, 'нет'], ...opts], state.items[slot], (v) => { state.items[slot] = v; state.colors[slot] = null; sw.redraw(); rebuild(slot); }, sw));
    sw.redraw();
    if (['top', 'bottom', 'feet'].includes(slot)) {
      const sz = group('', SIZES.map(([k]) => [k, k]), state.sizes[slot] || 'M', (v) => { state.sizes[slot] = v; applyTint(avatar, slot); });
      sz.className = 'size'; sz.querySelector('h2').remove(); sz.title = 'размер (посадка)';
      c.lastChild.appendChild(sz);
    }
  }
  const a = document.getElementById('anim');
  for (const [v, label] of [['idle', 'стоит'], ['walk', 'идёт']]) {
    const b = document.createElement('button'); b.className = 'opt' + (state.anim === v ? ' on' : ''); b.textContent = label;
    b.onclick = () => { a.querySelectorAll('.opt').forEach((x) => x.classList.remove('on')); b.classList.add('on'); state.anim = v; playAnim(); };
    a.appendChild(b);
  }
}

// ---- start ---------------------------------------------------------------------------------
catalog = await (await fetch('./wardrobe.json')).json();
state.body = catalog.bodies[0].id;
Object.assign(state.items, catalog.defaults || {});
ui();
resize();
await rebuild();
const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = clock.getDelta();
  mixer?.update(dt);
  if (avatar) applyPose(avatar);   // after the mixer: clips rewrite every bone each frame
  controls.update(); renderer.render(scene, camera);
});
window.__wardrobe = { state, rebuild, ready: true, scene, camera, controls, renderer, select: async (patch) => { Object.assign(state, patch); await rebuild(); } };
