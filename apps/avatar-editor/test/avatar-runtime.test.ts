// Regression tests for the avatar runtime (PR #13 review): rigid meshes next to skinned meshes,
// transactional apply(), skeleton compatibility + garment fit, deterministic disposal.
// Synthetic rigs and meshes are built in code (no GLB, no renderer): a capsule-like body skinned to
// Root > pelvis > spine > head and pelvis > thigh_l, items skinned to their own copy of the rig.
import { describe, expect, it, vi } from 'vitest';
import {
  AnimationClip,
  Bone,
  CylinderGeometry,
  Float32BufferAttribute,
  Group,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  QuaternionKeyframeTrack,
  Skeleton,
  SkinnedMesh,
  Texture,
  Uint16BufferAttribute,
  Vector3,
  type BufferGeometry,
  type Material,
  type Object3D,
} from 'three';
import { Avatar, type Template } from '../src/runtime/Avatar';
import { BodySurface, FIT_LIMITS, captureRig, checkSkeleton, collectResources, disposeOwned, measureFit } from '../src/runtime/rig';
import { parseIndex, type AvatarConfig } from '../src/core/wardrobe';

// ---- fixtures -------------------------------------------------------------------------------

interface RigOpts {
  /** Uniform scale of the skeleton (a taller/shorter body). */
  scale?: number;
  /** Bone lengths of the spine segment only (proportion change). */
  spine?: number;
  /** Parent the head to pelvis instead of spine (hierarchy change). */
  headOnPelvis?: boolean;
  /** Leave a bone out. */
  without?: string;
}
function makeRig(o: RigOpts = {}): { root: Bone; bones: Bone[] } {
  const s = o.scale ?? 1;
  const mk = (name: string, y: number, parent: Bone | null, x = 0) => {
    const b = new Bone();
    b.name = name;
    b.position.set(x * s, y * s, 0);
    parent?.add(b);
    return b;
  };
  const root = mk('Root', 0, null);
  const pelvis = mk('pelvis', 0.9, root);
  const spine = mk('spine', (o.spine ?? 0.4), pelvis);
  const head = o.headOnPelvis ? mk('head', 0.75, pelvis) : mk('head', 0.35, spine);
  const thigh = mk('thigh_l', -0.1, pelvis, 0.1);
  const bones = [root, pelvis, spine, head, thigh].filter((b) => b.name !== o.without);
  if (o.without) bones.forEach((b) => b.children.filter((c) => c.name === o.without).forEach((c) => c.removeFromParent()));
  root.updateMatrixWorld(true);
  return { root, bones };
}

/** Cylinder from y0 to y1, radius r, every vertex weighted to the bone nearest below it. */
function skinnedCylinder(rig: { root: Bone; bones: Bone[] }, r: number, y0: number, y1: number, mat: Material, scale = 1): SkinnedMesh {
  const h = (y1 - y0) * scale;
  const geo: BufferGeometry = new CylinderGeometry(r * scale, r * scale, h, 48, Math.ceil(h / 0.02), true).translate(0, y0 * scale + h / 2, 0);
  const n = geo.getAttribute('position').count;
  const idx = new Uint16Array(n * 4);
  const w = new Float32Array(n * 4);
  const ys = rig.bones.map((b) => b.getWorldPosition(new Vector3()).y);
  for (let i = 0; i < n; i++) {
    const y = geo.getAttribute('position').getY(i);
    let best = 0;
    ys.forEach((by, k) => {
      if (by <= y + 1e-6 && by >= ys[best]! && rig.bones[k]!.name !== 'thigh_l') best = k;
    });
    idx[i * 4] = best;
    w[i * 4] = 1;
  }
  geo.setAttribute('skinIndex', new Uint16BufferAttribute(idx, 4));
  geo.setAttribute('skinWeight', new Float32BufferAttribute(w, 4));
  const sm = new SkinnedMesh(geo, mat);
  sm.name = 'skin';
  const holder = new Group();
  holder.add(rig.root, sm);
  holder.updateMatrixWorld(true);
  sm.bind(new Skeleton(rig.bones, rig.bones.map((b) => b.matrixWorld.clone().invert())), sm.matrixWorld.clone());
  return sm;
}

const idleClip = () =>
  new AnimationClip('idle', 1, [
    new QuaternionKeyframeTrack('head.quaternion', [0, 1], [0, 0, 0, 1, ...new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 1).toArray()]),
  ]);

function bodyTemplate(o: RigOpts = {}): Template {
  const rig = makeRig(o);
  const sm = skinnedCylinder(rig, 0.15, 0, 1.75, new MeshStandardMaterial({ name: 'skin' }), o.scale ?? 1);
  return { scene: sm.parent as Group, animations: [idleClip()] };
}

interface ItemOpts extends RigOpts {
  r?: number;
  y0?: number;
  y1?: number;
  /** Add a rigid mesh hanging from the head bone (glasses) and one at the item root (tag). */
  rigid?: boolean;
  /** Only rigid meshes, no skin at all. */
  rigidOnly?: boolean;
  meshScale?: number;
  layer?: number;
}
function itemTemplate(o: ItemOpts = {}): Template {
  const map = new Texture();
  const mat = new MeshStandardMaterial({ name: 'cloth', map });
  const rig = makeRig(o);
  let scene: Group;
  if (o.rigidOnly) {
    scene = new Group();
    scene.add(rig.root);
  } else scene = skinnedCylinder(rig, o.r ?? 0.165, o.y0 ?? 0.9, o.y1 ?? 1.4, mat, o.meshScale ?? o.scale ?? 1).parent as Group;
  if (o.rigid || o.rigidOnly) {
    const head = rig.bones.find((b) => b.name === 'head')!;
    const glasses = new Mesh(new CylinderGeometry(0.15, 0.15, 0.04, 48, 2, true), new MeshStandardMaterial({ name: 'glass', map }));
    glasses.name = 'glasses';
    glasses.position.set(0, 0.1, 0); // 10 cm above the head bone
    head.add(glasses);
  }
  if (o.rigid) {
    const tag = new Mesh(new CylinderGeometry(0.16, 0.16, 0.04, 48, 2, true), new MeshStandardMaterial({ name: 'tag' }));
    tag.name = 'tag';
    tag.position.set(0, 1.0, 0);
    scene.add(tag);
  }
  scene.userData.vyr_item = { layer: o.layer ?? 3, hide: {} };
  scene.updateMatrixWorld(true);
  return { scene, animations: [] };
}

const INDEX = parseIndex({
  bodies: [
    { id: 'body.man.a', url: 'glb/body_a.glb' },
    { id: 'body.man.a.heavy', url: 'glb/body_a_heavy.glb', figure: 'heavy', base_body: 'body.man.a' },
    { id: 'body.man.tall', url: 'glb/body_tall.glb' },
    { id: 'body.man.short_spine', url: 'glb/body_short.glb' },
  ],
  items: [
    { id: 'item.top.tee.man_a', logical: 'item.top.tee', slot: 'top', body: 'body.man.a', url: 'glb/tee.glb' },
    { id: 'item.top.tee2.man_a', logical: 'item.top.tee2', slot: 'top', body: 'body.man.a', url: 'glb/tee2.glb' },
    { id: 'item.bottom.jeans.man_a', logical: 'item.bottom.jeans', slot: 'bottom', body: 'body.man.a', url: 'glb/jeans.glb' },
    { id: 'item.eyes.glasses.man_a', logical: 'item.eyes.glasses', slot: 'eyes', body: 'body.man.a', url: 'glb/glasses.glb' },
    { id: 'item.top.tee_tagged.man_a', logical: 'item.top.tee_tagged', slot: 'top', body: 'body.man.a', url: 'glb/tagged.glb' },
    { id: 'item.top.broken.man_a', logical: 'item.top.broken', slot: 'top', body: 'body.man.a', url: 'glb/missing.glb' },
    { id: 'item.top.huge.man_a', logical: 'item.top.huge', slot: 'top', body: 'body.man.a', url: 'glb/huge.glb' },
    { id: 'item.top.tiny.man_a', logical: 'item.top.tiny', slot: 'top', body: 'body.man.a', url: 'glb/tiny.glb' },
    { id: 'item.top.alien.man_a', logical: 'item.top.alien', slot: 'top', body: 'body.man.a', url: 'glb/alien.glb' },
    { id: 'hair.crop.man_a', logical: 'hair.crop', slot: 'hair', body: 'body.man.a', url: 'glb/hair.glb' },
    { id: 'item.head.cap.man_a', logical: 'item.head.cap', slot: 'head', body: 'body.man.a', url: 'glb/cap.glb' },
    { id: 'item.top.stretched.man_a', logical: 'item.top.stretched', slot: 'top', body: 'body.man.a', url: 'glb/stretched.glb' },
  ],
});

function templates(): Record<string, () => Template> {
  return {
    'glb/body_a.glb': () => bodyTemplate(),
    'glb/body_a_heavy.glb': () => bodyTemplate(), // same rig, the figure differs in the mesh only
    'glb/body_tall.glb': () => bodyTemplate({ scale: 1.1 }),
    'glb/body_short.glb': () => bodyTemplate({ spine: 0.2 }),
    'glb/tee.glb': () => itemTemplate(),
    'glb/tee2.glb': () => itemTemplate({ r: 0.17 }),
    'glb/jeans.glb': () => itemTemplate({ y0: 0.3, y1: 0.95, layer: 2 }),
    'glb/glasses.glb': () => itemTemplate({ rigidOnly: true, layer: 6 }),
    'glb/tagged.glb': () => itemTemplate({ rigid: true }),
    'glb/huge.glb': () => itemTemplate({ meshScale: 3 }),
    'glb/tiny.glb': () => itemTemplate({ r: 0.09 }),
    'glb/alien.glb': () => itemTemplate({ headOnPelvis: true }),
    'glb/stretched.glb': () => itemTemplate({ spine: 0.8 }),
    'glb/hair.glb': () => {
      const t = itemTemplate({ r: 0.16, y0: 1.62, y1: 1.75, layer: 0 });
      t.scene.traverse((o) => {
        const m = o as Mesh;
        if (m.isMesh) ((m.material as MeshStandardMaterial).alphaTest = 0.5), (m.name = 'hair_cards');
      });
      return t;
    },
    'glb/cap.glb': () => {
      const t = itemTemplate({ r: 0.17, y0: 1.66, y1: 1.76, layer: 5 });
      t.scene.userData.vyr_item = { layer: 5, hide: {}, hide_hair: true };
      t.scene.traverse((o) => ((o as Mesh).isMesh ? (o.name = 'cap') : null));
      return t;
    },
  };
}

function makeAvatar(opts: { fail?: Set<string>; delay?: number } = {}) {
  const loads: string[] = [];
  const tpl = templates();
  const made = new Map<string, Template>();
  const avatar = new Avatar(null, INDEX, '', {
    load: async (url) => {
      loads.push(url);
      if (opts.delay) await new Promise((r) => setTimeout(r, opts.delay));
      if (opts.fail?.has(url) || !tpl[url]) throw new Error(`404 ${url}`);
      const t = tpl[url]!();
      made.set(url, t);
      return t;
    },
  });
  return { avatar, loads, made };
}

const cfg = (body: string, outfit: Record<string, string>): AvatarConfig => ({
  schema: 'vyracto.avatar-config',
  schemaVersion: 1,
  body,
  outfit: Object.fromEntries(Object.entries(outfit).map(([s, item]) => [s, { item, color: null, size: 'M' as const }])),
});

const meshNames = (root: Object3D) => {
  const out: string[] = [];
  root.traverse((o) => (o as Mesh).isMesh && out.push(o.name));
  return out.sort();
};

/** Records every dispose() call on materials, geometries, textures and skeletons. */
function spyDispose() {
  const disposed = new Set<unknown>();
  const restore: Array<() => void> = [];
  for (const proto of [MeshStandardMaterial.prototype, CylinderGeometry.prototype, Texture.prototype, Skeleton.prototype] as Array<{ dispose(): void }>) {
    const spy = vi.spyOn(proto, 'dispose').mockImplementation(function (this: unknown) {
      disposed.add(this);
    });
    restore.push(() => spy.mockRestore());
  }
  return { disposed, restore: () => restore.forEach((f) => f()) };
}

// ---- 1. rigid meshes next to skinned meshes ------------------------------------------------

describe('rigid meshes are kept', () => {
  it('keeps a rigid mesh on a bone and one at the root of an item that also has a skin', async () => {
    const { avatar } = makeAvatar();
    await avatar.apply(cfg('body.man.a', { top: 'item.top.tee_tagged' }));
    // before the fix only the skinned mesh survived ("if (!skinned.length) holder.add(inst)")
    expect(meshNames(avatar.root)).toEqual(['glasses', 'skin', 'skin', 'tag']);
    expect(avatar.stats().meshes).toBe(4);
  });

  it('a mesh hanging from a bone follows the BODY bone of that name when it animates', async () => {
    const { avatar } = makeAvatar();
    await avatar.apply(cfg('body.man.a', { top: 'item.top.tee_tagged' }));
    let glasses: Object3D | undefined;
    let head: Object3D | undefined;
    avatar.root.traverse((o) => {
      if (o.name === 'glasses') glasses = o;
      if ((o as Bone).isBone && o.name === 'head' && !head) head = o;
    });
    expect(glasses!.parent!.parent).toBe(head); // group under the body's head bone
    avatar.root.updateMatrixWorld(true);
    const p0 = glasses!.getWorldPosition(new Vector3());
    expect(p0.y).toBeCloseTo(0.9 + 0.4 + 0.35 + 0.1, 5); // head bone + 10 cm offset kept
    head!.position.x += 0.2;
    avatar.root.updateMatrixWorld(true);
    expect(glasses!.getWorldPosition(new Vector3()).x).toBeCloseTo(p0.x + 0.2, 5);
  });

  it('removing the item removes its bone-attached meshes too and they are pickable while worn', async () => {
    const { avatar } = makeAvatar();
    await avatar.apply(cfg('body.man.a', { top: 'item.top.tee_tagged' }));
    const glasses = avatar.pickables().find((m) => m.name === 'glasses')!;
    expect(avatar.slotForHit(glasses, 0)).toBe('top');
    await avatar.setItem('top', null);
    expect(meshNames(avatar.root)).toEqual(['skin']);
  });

  it('a purely rigid item (no skin) is attached to the body bone as well', async () => {
    const { avatar } = makeAvatar();
    await avatar.apply(cfg('body.man.a', { eyes: 'item.eyes.glasses' }));
    expect(meshNames(avatar.root)).toEqual(['glasses', 'skin']);
  });
});

// ---- 2. transactional apply ----------------------------------------------------------------

describe('apply() is transactional', () => {
  it('a failing item leaves body, items and objects exactly as before, and frees the staged ones', async () => {
    const { avatar } = makeAvatar();
    await avatar.apply(cfg('body.man.a', { top: 'item.top.tee', bottom: 'item.bottom.jeans' }));
    const before = { stats: avatar.stats(), children: [...avatar.root.children], meshes: avatar.pickables() };
    const spy = spyDispose();
    try {
      await expect(avatar.apply(cfg('body.man.a', { top: 'item.top.tee2', bottom: 'item.bottom.jeans', head: 'item.top.broken' as string }))).rejects.toThrow(
        /avatar not changed/,
      );
      expect(avatar.stats()).toEqual(before.stats);
      expect(avatar.root.children).toEqual(before.children);
      expect(avatar.pickables()).toEqual(before.meshes);
      // the worn avatar's own materials were not touched; the staged tee2 clone was freed
      for (const m of before.meshes) for (const mat of [m.material].flat()) expect(spy.disposed.has(mat)).toBe(false);
      expect([...spy.disposed].some((x) => (x as Material).isMaterial)).toBe(true);
    } finally {
      spy.restore();
    }
  });

  it('a failing item during a body change keeps the old body', async () => {
    const { avatar } = makeAvatar({ fail: new Set(['glb/jeans.glb']) });
    await avatar.apply(cfg('body.man.a', { top: 'item.top.tee' }));
    const body0 = avatar.root.children[0];
    await expect(avatar.apply(cfg('body.man.tall', { top: 'item.top.tee', bottom: 'item.bottom.jeans' }))).rejects.toThrow(/404 glb\/jeans.glb/);
    expect(avatar.root.children).toEqual([body0]);
    expect(avatar.stats().items).toEqual(['item.top.tee.man_a']);
  });

  it('an incompatible skeleton is refused through the same rollback', async () => {
    const { avatar } = makeAvatar();
    await avatar.apply(cfg('body.man.a', { top: 'item.top.tee' }));
    await expect(avatar.apply(cfg('body.man.a', { top: 'item.top.alien' }))).rejects.toThrow(/skeleton incompatible/);
    expect(avatar.stats().items).toEqual(['item.top.tee.man_a']);
  });

  it('reports every failure in one error', async () => {
    const { avatar } = makeAvatar();
    await avatar.apply(cfg('body.man.a', {}));
    const e = await avatar.apply(cfg('body.man.a', { top: 'item.top.huge', bottom: 'nope.x' })).catch((x: Error) => x);
    expect(String(e)).toMatch(/unknown item nope.x/);
    expect(String(e)).toMatch(/item.top.huge.man_a on body.man.a: does not fit/);
  });

  it('serialises overlapping changes (the last call wins, no interleaving)', async () => {
    const { avatar } = makeAvatar({ delay: 5 });
    await avatar.apply(cfg('body.man.a', {}));
    await Promise.all([avatar.setItem('top', 'item.top.tee'), avatar.setItem('top', 'item.top.tee2'), avatar.setItem('bottom', 'item.bottom.jeans')]);
    expect(avatar.stats().items.sort()).toEqual(['item.bottom.jeans.man_a', 'item.top.tee2.man_a']);
    expect(meshNames(avatar.root)).toEqual(['skin', 'skin', 'skin']);
  });

  it('setItem failure keeps the old item', async () => {
    const { avatar } = makeAvatar();
    await avatar.apply(cfg('body.man.a', { top: 'item.top.tee' }));
    await expect(avatar.setItem('top', 'item.top.broken')).rejects.toThrow(/404/);
    expect(avatar.stats().items).toEqual(['item.top.tee.man_a']);
  });
});

// ---- 3. skeleton compatibility and fit -----------------------------------------------------

describe('skeleton compatibility (beyond bone names)', () => {
  const body = () => {
    const t = bodyTemplate();
    return captureRig(t.scene);
  };
  const skinOf = (t: Template) => {
    let sm: SkinnedMesh | undefined;
    t.scene.traverse((o) => ((o as SkinnedMesh).isSkinnedMesh ? (sm = o as SkinnedMesh) : null));
    t.scene.updateMatrixWorld(true);
    return sm!;
  };
  it('accepts the same rig', () => expect(checkSkeleton(skinOf(itemTemplate()), body())).toEqual([]));
  it('accepts a uniformly scaled rig within tolerance (body variants)', () => expect(checkSkeleton(skinOf(itemTemplate({ scale: 1.1 })), body())).toEqual([]));
  it('rejects a missing bone', () => {
    const b = captureRig(bodyTemplate({ without: 'thigh_l' }).scene);
    expect(checkSkeleton(skinOf(itemTemplate()), b).map((p) => p.code)).toEqual(['missing_bone']);
  });
  it('rejects a different parent bone with the same names', () => {
    const p = checkSkeleton(skinOf(itemTemplate({ headOnPelvis: true })), body());
    expect(p.some((x) => x.code === 'hierarchy' && x.bone === 'head')).toBe(true);
  });
  it('rejects different proportions with the same names and hierarchy', () => {
    const p = checkSkeleton(skinOf(itemTemplate({ spine: 0.8 })), body());
    expect(p.map((x) => `${x.code}:${x.bone}`)).toContain('bind_length:spine');
  });
  it('rejects skin influences past the skeleton and weights that do not sum to 1', () => {
    const sm = skinOf(itemTemplate());
    const si = sm.geometry.getAttribute('skinIndex');
    si.setX(0, 9);
    sm.geometry.getAttribute('skinWeight').setX(1, 0.5);
    const codes = checkSkeleton(sm, body()).map((p) => p.code);
    expect(codes).toContain('skin_index');
    expect(codes).toContain('skin_weight');
  });
});

describe('garment fit against the body rest surface', () => {
  const fitOf = (item: Template, bodyT: Template = bodyTemplate()) => {
    const rig = captureRig(bodyT.scene);
    const meshes: Mesh[] = [];
    bodyT.scene.traverse((o) => ((o as Mesh).isMesh ? meshes.push(o as Mesh) : null));
    const surface = new BodySurface(meshes, rig.rest);
    let sm: SkinnedMesh | undefined;
    item.scene.traverse((o) => ((o as SkinnedMesh).isSkinnedMesh ? (sm = o as SkinnedMesh) : null));
    sm!.bind(new Skeleton(sm!.skeleton.bones.map((b) => rig.bones.get(b.name)!), sm!.skeleton.boneInverses), sm!.bindMatrix.clone());
    return measureFit([{ mesh: sm! }], rig.rest, surface, FIT_LIMITS.top);
  };
  it('a garment made for the body fits', () => {
    const f = fitOf(itemTemplate());
    expect(f.problems).toEqual([]);
    expect(f.penetration).toBe(0);
    expect(f.floating).toBe(0);
  });
  it('a garment scaled 3x floats off the body and is refused', () => {
    const f = fitOf(itemTemplate({ meshScale: 3 }));
    expect(f.floating).toBeGreaterThan(0.9);
    expect(f.problems.join()).toMatch(/float/);
  });
  it('a garment smaller than the body sinks into it and is refused', () => {
    const f = fitOf(itemTemplate({ r: 0.09 }));
    expect(f.penetration).toBeGreaterThan(0.9);
    expect(f.problems.join()).toMatch(/sink/);
  });
  it('the same item checked on every supported body variant', async () => {
    const { avatar } = makeAvatar();
    const rows: Record<string, string> = {};
    for (const b of ['body.man.a', 'body.man.a.heavy', 'body.man.tall', 'body.man.short_spine'])
      rows[b] = await avatar.checkItem(b, 'top', 'item.top.tee').then(
        (r) => (r.fit?.problems.length ? 'misfit' : 'ok'),
        (e: Error) => (/skeleton incompatible/.test(e.message) ? 'rig' : e.message),
      );
    // tall = same proportions x1.1 (within tolerance, re-fit by the skeleton); short_spine = spine
    // half as long: refused although every bone name matches.
    expect(rows).toEqual({ 'body.man.a': 'ok', 'body.man.a.heavy': 'ok', 'body.man.tall': 'ok', 'body.man.short_spine': 'rig' });
    expect(avatar.stats().items).toEqual([]); // checks never change the avatar
  });
});

// ---- 4. deterministic disposal -------------------------------------------------------------

describe('disposal', () => {
  it('swapping an item disposes its cloned materials and skeleton, never the cached template', async () => {
    const { avatar, made } = makeAvatar();
    await avatar.apply(cfg('body.man.a', { top: 'item.top.tee_tagged' }));
    const worn = avatar.pickables().filter((m) => m.name !== 'skin' || (m.material as Material).name === 'cloth');
    const wornMats = worn.flatMap((m) => [m.material].flat());
    const wornSkels = worn.filter((m) => (m as SkinnedMesh).isSkinnedMesh).map((m) => (m as SkinnedMesh).skeleton);
    const tpl = collectResources(made.get('glb/tagged.glb')!.scene);
    const spy = spyDispose();
    try {
      await avatar.setItem('top', 'item.top.tee');
      for (const m of wornMats) expect(spy.disposed.has(m)).toBe(true);
      for (const s of wornSkels) expect(spy.disposed.has(s)).toBe(true);
      for (const g of tpl.geometries) expect(spy.disposed.has(g)).toBe(false);
      for (const t of tpl.textures) expect(spy.disposed.has(t)).toBe(false);
      for (const m of tpl.materials) expect(spy.disposed.has(m)).toBe(false);
      // the template can be instantiated again (cache hit, resources intact)
      await avatar.setItem('top', 'item.top.tee_tagged');
      expect(meshNames(avatar.root)).toEqual(['glasses', 'skin', 'skin', 'tag']);
    } finally {
      spy.restore();
    }
  });

  it('a body change disposes the old body clone and its items; dispose() releases the templates', async () => {
    const { avatar, made } = makeAvatar();
    await avatar.apply(cfg('body.man.a', { top: 'item.top.tee' }));
    const oldMats = avatar.pickables().flatMap((m) => [m.material].flat());
    const spy = spyDispose();
    try {
      await avatar.apply(cfg('body.man.tall', { top: 'item.top.tee' }));
      for (const m of oldMats) expect(spy.disposed.has(m)).toBe(true);
      const tpl = collectResources(made.get('glb/tee.glb')!.scene);
      for (const g of tpl.geometries) expect(spy.disposed.has(g)).toBe(false);
      avatar.dispose();
      await new Promise((r) => setTimeout(r, 0));
      for (const g of tpl.geometries) expect(spy.disposed.has(g)).toBe(true);
      for (const t of tpl.textures) expect(spy.disposed.has(t)).toBe(true);
      expect(avatar.root.children).toEqual([]);
    } finally {
      spy.restore();
    }
  });

  it('a shared template cache is reused across avatars and left alone by dispose()', async () => {
    const cache = new Map();
    const tpl = templates();
    let loads = 0;
    const load = async (url: string) => (loads++, tpl[url]!());
    const a = new Avatar(null, INDEX, '', { load, cache });
    const b = new Avatar(null, INDEX, '', { load, cache });
    await a.apply(cfg('body.man.a', { top: 'item.top.tee' }));
    await b.apply(cfg('body.man.a', { top: 'item.top.tee' }));
    expect(loads).toBe(2);
    const spy = spyDispose();
    try {
      a.dispose();
      await new Promise((r) => setTimeout(r, 0));
      expect(cache.size).toBe(2);
      for (const m of b.pickables()) expect(spy.disposed.has(m.geometry)).toBe(false);
    } finally {
      spy.restore();
    }
  });

  it('disposeOwned skips everything in the shared set', () => {
    const t = itemTemplate({ rigid: true });
    const shared = collectResources(t.scene);
    const clone = t.scene.clone(true);
    clone.traverse((o) => {
      const m = o as Mesh;
      if (m.isMesh) m.material = (m.material as Material).clone();
    });
    const spy = spyDispose();
    try {
      const out = disposeOwned([clone], shared);
      expect(out.geometries.size).toBe(0);
      expect(out.textures.size).toBe(0);
      expect(out.materials.size).toBe(3);
    } finally {
      spy.restore();
    }
  });
});

// ---- 5. runtime smoke: body + clothing + hair + animation ----------------------------------

describe('runtime smoke', () => {
  it('assembles body, clothing, hair and a rigid accessory; animation drives them; a cap hides the hair', async () => {
    const { avatar } = makeAvatar();
    await avatar.apply(cfg('body.man.a', { hair: 'hair.crop', top: 'item.top.tee', bottom: 'item.bottom.jeans', eyes: 'item.eyes.glasses' }));
    expect(avatar.stats().items.sort()).toEqual(['hair.crop.man_a', 'item.bottom.jeans.man_a', 'item.eyes.glasses.man_a', 'item.top.tee.man_a']);
    for (const s of ['hair', 'top', 'bottom', 'eyes'] as const) expect(avatar.fitReport(s)?.problems ?? []).toEqual([]);
    expect(meshNames(avatar.root)).toEqual(['glasses', 'hair_cards', 'skin', 'skin', 'skin']);
    // hair cards keep their alpha-test setup on the clone
    const hair = avatar.pickables().find((m) => m.name === 'hair_cards')!;
    expect((hair.material as MeshStandardMaterial).alphaToCoverage).toBe(true);
    expect(avatar.slotForHit(hair, 0)).toBe('hair');
    // animation: the idle clip turns the head bone; hair (skinned) and glasses (attached) follow
    expect(avatar.clips.map((c) => c.name)).toEqual(['idle']);
    let glasses: Object3D | undefined;
    avatar.root.traverse((o) => (o.name === 'glasses' ? (glasses = o) : null));
    const hairSkel = (hair as SkinnedMesh).skeleton;
    const headIdx = hairSkel.bones.findIndex((b) => b.name === 'head');
    avatar.root.updateMatrixWorld(true);
    const q0 = glasses!.getWorldQuaternion(new Quaternion());
    const h0 = hairSkel.bones[headIdx]!.getWorldQuaternion(new Quaternion());
    avatar.update(0.5);
    avatar.root.updateMatrixWorld(true);
    expect(glasses!.getWorldQuaternion(new Quaternion()).angleTo(q0)).toBeGreaterThan(0.3);
    expect(hairSkel.bones[headIdx]!.getWorldQuaternion(new Quaternion()).angleTo(h0)).toBeGreaterThan(0.3);
    expect(new Matrix4().copy(glasses!.matrixWorld).determinant()).not.toBeNaN();
    // a cap that declares hide_hair hides the hair item; taking it off shows it again
    await avatar.setItem('head', 'item.head.cap');
    expect(avatar.pickables().some((m) => m.name === 'hair_cards')).toBe(false);
    await avatar.setItem('head', null);
    expect(avatar.pickables().some((m) => m.name === 'hair_cards')).toBe(true);
  });
});
