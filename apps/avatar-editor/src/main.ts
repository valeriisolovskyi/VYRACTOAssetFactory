// Avatar editor prototype: click a part of the avatar (hair, top, bottom, shoes) and the organizer
// opens for that slot. Raycast pick -> slot -> panel (AVATAR_STUDIO_ARCHITECTURE.md M4 flow),
// separate from the showroom's asset-inspection mode.
import {
  ACESFilmicToneMapping,
  CircleGeometry,
  Clock,
  Color,
  DirectionalLight,
  HemisphereLight,
  Mesh,
  MeshStandardMaterial,
  PCFShadowMap,
  PerspectiveCamera,
  PMREMGenerator,
  Raycaster,
  Scene,
  SkinnedMesh,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  OPTIONAL_SLOTS,
  SLOT_LABELS,
  PANEL_LABELS,
  type Panel,
  type Slot,
  changeBody,
  figureBody,
  clampHeight,
  clampBuild,
  defaultConfig,
  optionsFor,
  parseConfig,
  parseIndex,
  slotsFor,
  PALETTES,
  SIZES,
  type AvatarConfig,
  type WardrobeIndex,
} from './core/wardrobe';
import { Avatar } from './runtime/Avatar';
import { Organizer } from './ui/Organizer';
import { Library } from './ui/Library';
import './styles.css';

const STORAGE_KEY = 'vyracto.avatar-editor.config.v1';
const DATA_BASE = 'wardrobe/';

const app = document.getElementById('app')!;
const viewport = document.createElement('div');
viewport.className = 'viewport';
app.append(viewport);

const renderer = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = SRGBColorSpace;
renderer.toneMapping = ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = PCFShadowMap;
viewport.append(renderer.domElement);

const scene = new Scene();
scene.background = new Color(0x1b1c1e);
const pmrem = new PMREMGenerator(renderer);
const room = new RoomEnvironment();
scene.environment = pmrem.fromScene(room, 0.04).texture;
scene.environmentIntensity = 0.55;
room.dispose();
pmrem.dispose();
const key = new DirectionalLight(0xfff3e6, 2.4);
key.position.set(2.2, 4, 3);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
key.shadow.bias = -0.0004;
key.shadow.normalBias = 0.02;
key.shadow.camera.left = key.shadow.camera.bottom = -1.5;
key.shadow.camera.right = key.shadow.camera.top = 1.5;
const fill = new DirectionalLight(0xdfe6ee, 0.55);
fill.position.set(-3, 2, 1.5);
const rim = new DirectionalLight(0xffffff, 0.9);
rim.position.set(-1, 3, -3);
scene.add(key, fill, rim, new HemisphereLight(0xffffff, 0x222222, 0.25));
const floor = new Mesh(new CircleGeometry(1.4, 96), new MeshStandardMaterial({ color: 0x26272a, roughness: 0.92 }));
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);

const camera = new PerspectiveCamera(30, 1, 0.05, 100);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.maxPolarAngle = Math.PI * 0.55;
controls.minDistance = 0.5;
controls.maxDistance = 7;
controls.screenSpacePanning = true;
const HOME = { target: new Vector3(0, 0.95, 0), pos: new Vector3(0.6, 1.25, 4.1) };
camera.position.copy(HOME.pos);
controls.target.copy(HOME.target);

let panelShift = 0; // px the view centre moves left while the organizer is open
function applyViewOffset() {
  const w = Math.max(viewport.clientWidth, 1);
  const h = Math.max(viewport.clientHeight, 1);
  if (panelShift) camera.setViewOffset(w, h, panelShift, 0, w, h);
  else camera.clearViewOffset();
  camera.updateProjectionMatrix();
}
function resize() {
  const w = Math.max(viewport.clientWidth, 1);
  const h = Math.max(viewport.clientHeight, 1);
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  applyViewOffset();
}
new ResizeObserver(resize).observe(viewport);
resize();

// --- top bar ---------------------------------------------------------------------------------
const bar = document.createElement('header');
bar.className = 'topbar';
bar.innerHTML = `<strong>VYRACTO · Редактор аватара</strong><label>Тело <select id="body"></select></label>
<label>Рост <input id="height" type="range" min="0.88" max="1.12" step="0.005" value="1"> <output id="heightOut"></output></label>
<label>Фигура <input id="build" type="range" min="-1" max="1" step="0.05" value="0"> <output id="buildOut"></output></label>
<button id="library">Сохранённое</button>
<button id="random" title="Случайный образ">Случайно</button><button id="reset">Сброс</button>
<button id="export">Экспорт JSON</button><button id="import">Импорт</button><span id="status" class="status"></span>`;
app.append(bar);
const hint = document.createElement('div');
hint.className = 'hint';
hint.textContent = 'Кликни на волосы, одежду или обувь, чтобы открыть органайзер';
app.append(hint);
const status = bar.querySelector<HTMLSpanElement>('#status')!;
const bodySel = bar.querySelector<HTMLSelectElement>('#body')!;
const heightIn = bar.querySelector<HTMLInputElement>('#height')!;
const heightOut = bar.querySelector<HTMLOutputElement>('#heightOut')!;
function syncAll() {
  syncHeight();
  syncBuild();
  avatar.setSkin(config.skin ?? null);
  avatar.setBrows(config.outfit.hair?.color ?? config.hairColor ?? null);
}
function syncHeight() {
  const h = clampHeight(config.height ?? 1);
  avatar.setHeight(h);
  heightIn.value = String(h);
  heightOut.textContent = `${Math.round(avatar.baseHeight * h * 100)} см`;
}
const buildIn = bar.querySelector<HTMLInputElement>('#build')!;
const buildOut = bar.querySelector<HTMLOutputElement>('#buildOut')!;
const BUILD_WORDS: Array<[number, string]> = [[-0.6, 'худая'], [-0.2, 'стройная'], [0.2, 'обычная'], [0.6, 'плотная'], [1.01, 'полная']];
const baseOf = (id: string) => index.bodies.find((b) => b.id === id)?.base ?? id;
/** Slider position -> figure body (slim/heavy factory bodies when they exist) + residual shader offset. */
function figureFor(build: number): { body: string; residual: number } {
  const base = baseOf(config.body);
  const fig = build < -0.5 ? 'slim' : build > 0.5 ? 'heavy' : 'base';
  const body = figureBody(index, base, fig);
  const residual = body === base ? build : fig === 'slim' ? build + 0.75 : build - 0.75;
  return { body, residual };
}
function syncBuild() {
  const b = clampBuild(config.build ?? 0);
  avatar.setBuild(figureFor(b).residual);
  buildIn.value = String(b);
  buildOut.textContent = BUILD_WORDS.find(([max]) => b < max)?.[1] ?? '';
}
buildIn.addEventListener('input', () => {
  config.build = clampBuild(Number(buildIn.value));
  const { body } = figureFor(config.build);
  if (body !== config.body)
    void mutate(async () => {
      config = changeBody(index, config, body).config;
      await avatar.apply(config);
      syncAll();
      renderAnimBar();
    });
  syncBuild();
  save();
});
heightIn.addEventListener('input', () => {
  config.height = clampHeight(Number(heightIn.value));
  syncHeight();
  save();
});

// --- state -----------------------------------------------------------------------------------
let index: WardrobeIndex;
let avatar: Avatar;
let config: AvatarConfig;
let openSlot: Panel | null = null;
let busy = Promise.resolve();

const organizer = new Organizer({
  onTab: (s) => open(s),
  onSkin: (hex) =>
    mutate(async () => {
      config.skin = hex;
      avatar.setSkin(hex);
    }),
  onClose: () => open(null),
  onItem: (slot, logical) =>
    mutate(async () => {
      if (logical === null) delete config.outfit[slot];
      else config.outfit[slot] = { item: logical, color: config.outfit[slot]?.color ?? null, size: config.outfit[slot]?.size ?? 'M' };
      await avatar.setItem(slot, logical);
      if (logical) {
        avatar.setColor(slot, config.outfit[slot]!.color);
        avatar.setSize(slot, config.outfit[slot]!.size);
      }
    }),
  onColor: (slot, hex) =>
    mutate(async () => {
      const c = config.outfit[slot];
      if (c) {
        c.color = hex;
        avatar.setColor(slot, hex);
        if (slot === 'hair') avatar.setBrows(hex);
      } else if (slot === 'hair' && avatar.bodyHasHair) {
        config.hairColor = hex;
        avatar.setBodyHairColor(hex);
      }
    }),
  onSize: (slot, size) =>
    mutate(async () => {
      const c = config.outfit[slot];
      if (!c) return;
      c.size = size;
      avatar.setSize(slot, size);
    }),
});
app.append(organizer.root);

function hairBuiltIn() {
  return avatar.bodyHasHair && !optionsFor(index, config.body, 'hair').length;
}
function visibleSlots(): Panel[] {
  const s: Panel[] = slotsFor(index, config.body);
  if (hairBuiltIn() && !s.includes('hair')) s.unshift('hair');
  s.splice(s.includes('hair') ? 1 : 0, 0, 'skin');
  return s;
}
function renderPanel() {
  organizer.render(index, config, visibleSlots(), openSlot, hairBuiltIn());
}

function open(slot: Panel | null) {
  openSlot = slot;
  avatar.highlight(slot, true);
  const wide = viewport.clientWidth > 800;
  panelShift = slot && wide ? Math.round((organizer.root.getBoundingClientRect().width + 24) / 2) : 0;
  applyViewOffset();
  renderPanel();
  focusSlot(slot);
  hint.hidden = !!slot;
}

// A change either completes or leaves both the avatar (Avatar.apply/setItem are transactional)
// and the config as they were, so the UI never shows a look the avatar does not wear.
function mutate(fn: () => Promise<void>) {
  busy = busy.then(async () => {
    const before = structuredClone(config);
    status.textContent = 'загрузка…';
    try {
      await fn();
      save();
      status.textContent = '';
    } catch (e) {
      console.error(e);
      config = before;
      bodySel.value = baseOf(config.body);
      syncAll();
      status.textContent = `Ошибка: ${(e as Error).message}`;
    }
    renderPanel();
  });
  return busy;
}

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    /* private mode */
  }
}

// --- camera focus ----------------------------------------------------------------------------
let focusAnim: { from: [Vector3, Vector3]; to: [Vector3, Vector3]; t: number } | null = null;
function focusSlot(slot: Panel | null) {
  let target = HOME.target.clone();
  let pos = HOME.pos.clone();
  const box = slot ? avatar.slotBox(slot) : null;
  if (box && !box.isEmpty()) {
    const c = box.getCenter(new Vector3());
    const size = box.getSize(new Vector3());
    const r = Math.max(size.y, size.x, 0.25);
    const dist = Math.min(Math.max(r * 3.4, 1.4), 4.1);
    const dir = camera.position.clone().sub(controls.target).setY(0).normalize();
    if (dir.lengthSq() < 0.1) dir.set(0.15, 0, 1).normalize();
    target = c.clone();
    pos = target.clone().add(dir.multiplyScalar(dist)).setY(c.y + r * 0.25);
  }
  focusAnim = { from: [camera.position.clone(), controls.target.clone()], to: [pos, target], t: 0 };
}

// --- picking ---------------------------------------------------------------------------------
const ray = new Raycaster();
const ndc = new Vector2();
function pick(clientX: number, clientY: number): Panel | null {
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const meshes = avatar.pickables();
  for (const m of meshes) if ((m as SkinnedMesh).isSkinnedMesh) (m as SkinnedMesh).computeBoundingSphere();
  const hit = ray.intersectObjects(meshes, false)[0];
  if (!hit || !hit.face) return null;
  return avatar.slotForHit(hit.object as Mesh, hit.face.a);
}

let down: { x: number; y: number } | null = null;
let lastHover = 0;
renderer.domElement.addEventListener('pointerdown', (e) => (down = { x: e.clientX, y: e.clientY }));
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
  down = null;
  const slot = pick(e.clientX, e.clientY);
  open(slot && visibleSlots().includes(slot) ? slot : null);
});
renderer.domElement.addEventListener('pointermove', (e) => {
  if (e.buttons || !avatar) return;
  const now = performance.now();
  if (now - lastHover < 60) return;
  lastHover = now;
  const slot = pick(e.clientX, e.clientY);
  const ok = slot && visibleSlots().includes(slot) ? slot : null;
  avatar.highlight(ok);
  renderer.domElement.style.cursor = ok ? 'pointer' : '';
  hint.textContent = ok ? `${PANEL_LABELS[ok]}: кликни, чтобы настроить` : 'Кликни на волосы, одежду или обувь, чтобы открыть органайзер';
});
renderer.domElement.addEventListener('pointerleave', () => avatar?.highlight(null));
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') open(null);
});

// --- top bar actions -------------------------------------------------------------------------
bodySel.addEventListener('change', () =>
  mutate(async () => {
    const fig = index.bodies.find((b) => b.id === config.body)?.figure ?? 'base';
    const { config: next, dropped } = changeBody(index, config, figureBody(index, bodySel.value, fig));
    config = next;
    await avatar.apply(config);
    syncAll();
    renderAnimBar();
    if (config.hairColor) avatar.setBodyHairColor(config.hairColor);
    if (dropped.length) status.textContent = `Сброшено: ${dropped.map((s) => SLOT_LABELS[s]).join(', ')}`;
    focusSlot(openSlot);
  }),
);
bar.querySelector('#reset')!.addEventListener('click', () =>
  mutate(async () => {
    config = defaultConfig(index, config.body);
    await avatar.apply(config);
    syncAll();
    renderAnimBar();
    avatar.setBodyHairColor(null);
  }),
);
bar.querySelector('#random')!.addEventListener('click', () =>
  mutate(async () => {
    const pickOne = <T,>(a: readonly T[]) => a[Math.floor(Math.random() * a.length)]!;
    const next = defaultConfig(index, config.body);
    for (const slot of slotsFor(index, next.body)) {
      const opts = optionsFor(index, next.body, slot);
      if (OPTIONAL_SLOTS.has(slot) && slot !== 'hair' && Math.random() < 0.5) {
        delete next.outfit[slot];
        continue;
      }
      next.outfit[slot] = {
        item: pickOne(opts).logical,
        color: Math.random() < 0.25 ? null : pickOne(PALETTES[slot === 'hair' ? 'hair' : 'cloth']),
        size: pickOne(SIZES),
      };
    }
    next.hairColor = pickOne(PALETTES.hair);
    next.build = Math.round((Math.random() * 1.6 - 0.8) * 20) / 20;
    next.height = Math.round((0.92 + Math.random() * 0.16) * 200) / 200;
    config = next;
    await avatar.apply(config);
    syncAll();
    renderAnimBar();
    avatar.setBodyHairColor(config.hairColor ?? null);
  }),
);
bar.querySelector('#export')!.addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'avatar-config.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
bar.querySelector('#import')!.addEventListener('click', () => {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = 'application/json,.json';
  inp.addEventListener('change', async () => {
    const f = inp.files?.[0];
    if (!f || f.size > 64 * 1024) return;
    const text = await f.text();
    mutate(async () => {
      config = parseConfig(index, JSON.parse(text));
      bodySel.value = baseOf(config.body);
      await avatar.apply(config);
    syncAll();
    renderAnimBar();
      avatar.setBodyHairColor(config.hairColor ?? null);
    });
  });
  inp.click();
});

// --- animation preview -------------------------------------------------------------------------
const ANIMS: Array<[string, string]> = [
  ['idle', 'Стоит'], ['walk', 'Ходьба'], ['walk_casual', 'Прогулка'], ['run', 'Бег'], ['dance', 'Танец'],
  ['fold_arms', 'Поза: руки скрещены'], ['phone', 'Телефон'], ['talk', 'Разговор'], ['sit', 'Сидит'],
];
const animBar = document.createElement('div');
animBar.className = 'animbar';
app.append(animBar);
function renderAnimBar() {
  const have = new Set(avatar.clips.map((c) => c.name));
  animBar.replaceChildren(
    ...ANIMS.filter(([n]) => have.has(n)).map(([n, label]) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.dataset.anim = n;
      b.setAttribute('aria-pressed', String(avatar.currentClip === n));
      b.addEventListener('click', () => {
        avatar.play(n);
        renderAnimBar();
      });
      return b;
    }),
  );
}

// --- saved avatars + wardrobe -----------------------------------------------------------------
const library = new Library({
  current: () => structuredClone(config),
  thumbnail: () => {
    const src = renderer.domElement;
    const c = document.createElement('canvas');
    c.width = 160;
    c.height = 200;
    const g = c.getContext('2d')!;
    // centre crop around the avatar (left of the organizer when it is open)
    const cx = src.width / 2 - (panelShift * src.width) / Math.max(viewport.clientWidth, 1);
    const h = src.height * 0.9;
    const w = h * 0.8;
    g.fillStyle = '#1b1c1e';
    g.fillRect(0, 0, 160, 200);
    g.drawImage(src, cx - w / 2, src.height * 0.05, w, h, 0, 0, 160, 200);
    return c.toDataURL('image/jpeg', 0.72);
  },
  loadAvatar: (raw) =>
    mutate(async () => {
      config = parseConfig(index, raw);
      bodySel.value = baseOf(config.body);
      await avatar.apply(config);
      avatar.setBodyHairColor(config.hairColor ?? null);
      syncAll();
    renderAnimBar();
    }),
  wearOutfit: (raw) =>
    mutate(async () => {
      if (!raw || typeof raw !== 'object') return;
      const merged = { ...config, outfit: { ...config.outfit, ...(raw as object), hair: config.outfit.hair ?? null } };
      const next = parseConfig(index, merged);
      next.hairColor = config.hairColor ?? null;
      config = next;
      await avatar.apply(config);
      syncAll();
    renderAnimBar();
    }),
  message: (t) => (status.textContent = t),
});
app.append(library.root);
bar.querySelector('#library')!.addEventListener('click', () => library.toggle());

// --- loop ------------------------------------------------------------------------------------
const clock = new Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.1);
  avatar?.update(dt);
  if (focusAnim) {
    focusAnim.t = Math.min(focusAnim.t + dt / 0.45, 1);
    const k = 1 - Math.pow(1 - focusAnim.t, 3);
    camera.position.lerpVectors(focusAnim.from[0], focusAnim.to[0], k);
    controls.target.lerpVectors(focusAnim.from[1], focusAnim.to[1], k);
    if (focusAnim.t >= 1) focusAnim = null;
  }
  controls.update();
  renderer.render(scene, camera);
});

// --- boot ------------------------------------------------------------------------------------
async function boot() {
  status.textContent = 'загрузка…';
  const res = await fetch(DATA_BASE + 'index.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error(`index.json: HTTP ${res.status}`);
  index = parseIndex(await res.json());
  // ?fit=report: misfits are recorded, not refused (fit matrix tool, wardrobe calibration).
  const fitMode = new URLSearchParams(location.search).get('fit') === 'report' ? 'report' : 'enforce';
  avatar = new Avatar(renderer, index, DATA_BASE, { fit: fitMode });
  scene.add(avatar.root);
  bodySel.replaceChildren(
    ...index.bodies.filter((b) => b.figure === 'base').map((b) => {
      const o = document.createElement('option');
      o.value = b.id;
      o.textContent = b.label;
      return o;
    }),
  );
  config = defaultConfig(index);
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) config = parseConfig(index, JSON.parse(saved));
  } catch {
    config = defaultConfig(index);
  }
  bodySel.value = baseOf(config.body);
  await avatar.apply(config);
    syncAll();
    renderAnimBar();
  if (config.hairColor) avatar.setBodyHairColor(config.hairColor);
  renderPanel();
  status.textContent = '';
  // test hook (smoke script)
  (window as unknown as { __editor: unknown }).__editor = {
    ready: true,
    config: () => structuredClone(config),
    pick: (x: number, y: number) => pick(x, y),
    open,
    stats: () => avatar.stats(),
    feetPose: (p: { angle_deg: number; lift: number } | null) => avatar.debugFeetPose(p),
    idle: () => busy,
    fit: (slot: Slot) => avatar.fitReport(slot),
    memory: () => ({ ...renderer.info.memory, programs: renderer.info.programs?.length ?? 0 }),
    setItem: (slot: Slot, logical: string | null) => avatar.setItem(slot, logical),
    apply: (c: AvatarConfig) => avatar.apply(c),
    /** One exact item file on one body, bypassing variant selection (to test the checks). */
    checkExact: (body: string, itemId: string) => {
      const e = index.items.find((i) => i.id === itemId);
      return e ? avatar.checkItem(body, e.slot, e.logical, itemId) : Promise.reject(new Error(`unknown ${itemId}`));
    },
    /** Every logical item on every body (incl. figure variants): rig + fit check, no scene change. */
    fitMatrix: async (bodies?: string[]) => {
      const rows: Array<{ body: string; logical: string; item: string | null; ok: boolean; fit: unknown; error?: string }> = [];
      const logicals = new Map(index.items.map((i) => [i.logical, i.slot] as const));
      for (const b of bodies ?? index.bodies.map((x) => x.id))
        for (const [logical, slot] of logicals) {
          try {
            const r = await avatar.checkItem(b, slot, logical);
            rows.push({ body: b, logical, item: r.item, ok: !r.fit?.problems.length, fit: r.fit });
          } catch (e) {
            rows.push({ body: b, logical, item: null, ok: false, fit: null, error: (e as Error).message });
          }
        }
      return rows;
    },
    project: (slot: Panel) => {
      const b = avatar.slotBox(slot);
      if (!b) return null;
      const p = b.getCenter(new Vector3()).project(camera);
      const r = renderer.domElement.getBoundingClientRect();
      return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height };
    },
  };
}
boot().catch((e: unknown) => {
  console.error(e);
  status.textContent = `Ошибка загрузки: ${(e as Error).message}`;
  (window as unknown as { __editor: unknown }).__editor = { ready: false, error: String(e) };
});
