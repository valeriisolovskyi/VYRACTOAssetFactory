// Assembles a body + per-body garment GLBs into one animated avatar (WARDROBE.md "Runtime").
// Items are re-bound to the body's bones by name after a skeleton compatibility check (rig.ts);
// rigid (non-skinned) meshes of an item follow the body bone they hang from. Hide masks are
// recomputed on every change. apply()/setItem()/setBody() are transactional: everything new is
// loaded and checked off-scene first, and only a fully successful change is swapped in; on failure
// the staged objects are disposed and the previous avatar stays as it was. Each instance owns its
// cloned materials and skeletons and disposes them when replaced; geometries and textures are
// shared with the cached template and are only released by dispose().
import {
  AnimationMixer,
  Quaternion,
  Vector3,
  DoubleSide,
  Box3,
  Group,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  Skeleton,
  SkinnedMesh,
  type AnimationClip,
  type AnimationAction,
  type Bone,
  type BufferGeometry,
  Color,
  Matrix4,
  SRGBColorSpace,
  type WebGLRenderer,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import {
  BUILD_OFFSET,
  SIZE_OFFSET,
  buildWeights,
  hiddenZoneKeys,
  type Panel,
  variantFor,
  zoneMask,
  type AvatarConfig,
  type ItemEntry,
  type Slot,
  type WardrobeIndex,
} from '../core/wardrobe';
import { baseLuminance, patchMaterial, type AvatarUniforms } from './patch';
import {
  BodySurface,
  FIT_LIMITS,
  captureRig,
  checkSkeleton,
  collectResources,
  disposeOwned,
  measureFit,
  parentBone,
  type FitMesh,
  type FitReport,
  type Resources,
} from './rig';

interface ItemMeta {
  slot: Slot;
  layer: number;
  hide: Record<string, number[]>;
  hideHair?: boolean;
  /** Zones covered >= 97 %: used when this item masks lower-layer items (falls back to hide). */
  hideItems?: Record<string, number[]>;
  /** Heels: foot pitch (toes down) and body lift, applied after the mixer each frame. */
  pose?: { angle_deg: number; lift: number };
}

/** Per side: local rotation axes of foot and ball bones, sign chosen so a positive angle lowers the toe. */
interface FootRig {
  foot: Bone;
  ball: Bone;
  footAxis: Vector3;
  ballAxis: Vector3;
}
type ZoneTable = Array<[string, number]>;

interface PartMesh {
  mesh: Mesh;
  /**
   * Factory 'multiply' tint (WARDROBE.md): final = authored material colour x multiplier, where the
   * multiplier for a chosen colour is chosen / tint.default (default = the item's authored colour).
   */
  multiply: { mats: MeshStandardMaterial[]; base: [number, number, number]; orig: Color[] } | null;
  zones: ZoneTable | null;
  uniforms: AvatarUniforms[];
  /** Slot this mesh answers to when clicked ('body' parts are resolved per hit vertex). */
  slot: Slot | 'body';
  isHair: boolean;
}

interface LoadedItem {
  entry: ItemEntry;
  meta: ItemMeta;
  /** Holder group (skinned meshes and unattached rigid meshes); added under the body scene. */
  root: Object3D;
  /** Rigid meshes that hang from a bone, re-parented to the body bone of the same name. */
  attached: Array<{ bone: Bone; group: Group }>;
  parts: PartMesh[];
  template: CachedTemplate;
  fit: FitReport | null;
}

interface BodyState {
  id: string;
  scene: Object3D;
  bones: Map<string, Bone>;
  rest: Map<string, Matrix4>;
  parts: PartMesh[];
  template: CachedTemplate;
  feet: FootRig[];
  baseHeight: number;
  surface: BodySurface;
}

export interface Template {
  scene: Object3D;
  animations: AnimationClip[];
}
export interface CachedTemplate extends Template {
  /** Resources of the cached template: shared by every instance, never disposed per instance. */
  shared: Resources;
}

export type TemplateLoader = (url: string) => Promise<Template>;
/** Template cache shareable between avatars (e.g. a crowd); its owner releases it. */
export type TemplateCache = Map<string, Promise<CachedTemplate>>;

export interface AvatarOptions {
  /** Replaces the GLTF loader (tests, or one loader shared by many avatars). Gets the index URL as is. */
  load?: TemplateLoader;
  /** Shared template cache. Avatar.dispose() then leaves the templates to the cache's owner. */
  cache?: TemplateCache;
  /** 'enforce' (default): an item that fails the fit limits is refused; 'report': only recorded. */
  fit?: 'enforce' | 'report';
}

const EMPTY: Resources = { geometries: new Set(), materials: new Set(), textures: new Set(), skeletons: new Set() };

const SLOT_LAYER: Record<Slot, number> = { hair: 0, beard: 0, brows: 0, feet: 1, bottom: 2, top: 3, outer: 4, head: 5, eyes: 6, ears: 6, neck: 6, wrist: 6, bag: 7 };

function findUp<T>(o: Object3D | null, key: string): T | undefined {
  for (let p = o; p; p = p.parent) if (p.userData && key in p.userData) return p.userData[key] as T;
  return undefined;
}

function zoneTableOf(o: Object3D): ZoneTable | null {
  const z = findUp<{ table_json?: string; table?: ZoneTable }>(o, 'vyr_zones');
  if (!z) return null;
  try {
    const t = z.table ?? (z.table_json ? (JSON.parse(z.table_json) as ZoneTable) : null);
    return Array.isArray(t) ? t : null;
  } catch {
    return null;
  }
}

const isHairName = (n: string) => /hair|brow|lash|beard|stubble/i.test(n);

export class Avatar {
  readonly root = new Group();
  mixer: AnimationMixer | null = null;
  private loadTemplate: TemplateLoader;
  private cache: TemplateCache;
  private readonly ownsCache: boolean;
  private body: BodyState | null = null;
  private items = new Map<Slot, LoadedItem>();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly fitMode: 'enforce' | 'report';
  private glowSlot: Panel | null = null;
  private pinnedSlot: Panel | null = null;
  clips: AnimationClip[] = [];

  constructor(
    renderer: WebGLRenderer | null,
    private readonly index: WardrobeIndex,
    private readonly baseUrl: string,
    opts: AvatarOptions = {},
  ) {
    this.fitMode = opts.fit ?? 'enforce';
    this.cache = opts.cache ?? new Map();
    this.ownsCache = !opts.cache;
    if (opts.load) this.loadTemplate = opts.load;
    else {
      if (!renderer) throw new Error('Avatar: a renderer is needed for the GLTF loader');
      const ktx2 = new KTX2Loader().setTranscoderPath(new URL('basis/', document.baseURI).href).detectSupport(renderer);
      const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).setKTX2Loader(ktx2);
      this.loadTemplate = (url) => loader.loadAsync(this.baseUrl + url).then((g) => ({ scene: g.scene, animations: g.animations }));
    }
    this.root.name = 'avatar';
  }

  private load(url: string): Promise<CachedTemplate> {
    let p = this.cache.get(url);
    if (!p) {
      p = this.loadTemplate(url).then((t) => ({ ...t, shared: collectResources(t.scene) }));
      p.catch(() => this.cache.delete(url));
      this.cache.set(url, p);
    }
    return p;
  }

  /** Runs state changes one after another (a failed change does not block the next). */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Deep clone with own skeletons and own (patchable) materials. */
  private instantiate(t: Template): Object3D {
    const clone = cloneSkinned(t.scene);
    clone.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      m.material = Array.isArray(m.material) ? m.material.map((x) => x.clone()) : m.material.clone();
      for (const mat of Array.isArray(m.material) ? m.material : [m.material])
        if (mat.alphaTest > 0) {
          mat.alphaToCoverage = true; // hair cards
          mat.side = DoubleSide;
        }
      m.castShadow = true;
      m.receiveShadow = true;
      m.frustumCulled = false;
    });
    return clone;
  }

  private collectParts(
    roots: Object3D[],
    slot: Slot | 'body',
    tint: [number, number, number] | null,
    tintMode: 'multiply' | 'luminance' = 'luminance',
  ): PartMesh[] {
    const parts: PartMesh[] = [];
    for (const root of roots) root.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      const zones = zoneTableOf(m);
      const geo = m.geometry as BufferGeometry;
      const hasZones = !!zones && !!geo.getAttribute('_zone');
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      const uniforms = mats.map((mat) => {
        const u = patchMaterial(mat, hasZones);
        if (hasZones) u.uZoneW.value.set(buildWeights(zones!));
        u.uBuild.value = this.buildOffset;
        if ((mat as MeshStandardMaterial).isMeshStandardMaterial) u.uBaseLum.value = baseLuminance(mat as MeshStandardMaterial, tint);
        return u;
      });
      const name = `${m.name} ${mats.map((x) => x.name).join(' ')}`;
      const std = mats.filter((x): x is MeshStandardMaterial => (x as MeshStandardMaterial).isMeshStandardMaterial);
      const multiply = tintMode === 'multiply' && tint ? { mats: std, base: tint, orig: std.map((x) => x.color.clone()) } : null;
      parts.push({ mesh: m, multiply, zones: hasZones ? zones : null, uniforms, slot, isHair: slot === 'hair' || isHairName(name) });
    });
    return parts;
  }

  /** Loads and builds a body off-scene. Nothing visible changes until commitBody(). */
  private async prepareBody(id: string): Promise<BodyState> {
    const entry = this.index.bodies.find((b) => b.id === id);
    if (!entry) throw new Error(`unknown body ${id}`);
    const template = await this.load(entry.url);
    const scene = this.instantiate(template);
    try {
      const rig = captureRig(scene);
      const parts = this.collectParts([scene], 'body', null);
      return {
        id,
        scene,
        bones: rig.bones,
        rest: rig.rest,
        parts,
        template,
        feet: this.footRigs(scene, rig.bones),
        baseHeight: new Box3().setFromObject(scene, true).max.y,
        // Built now, while the scene is still unattached, so it is in the body scene's frame.
        surface: new BodySurface(
          parts.filter((p) => !p.isHair).map((p) => ({ mesh: p.mesh, zones: p.zones })),
          rig.rest,
        ),
      };
    } catch (e) {
      disposeOwned([scene], template.shared);
      throw e;
    }
  }

  /** Swaps a prepared body in; the old body and every worn item are removed and disposed. */
  private commitBody(next: BodyState) {
    for (const it of this.items.values()) this.disposeItem(it);
    this.items.clear();
    const old = this.body;
    if (old) {
      old.scene.removeFromParent();
      disposeOwned([old.scene], old.template.shared);
    }
    this.body = next;
    this.feet = next.feet;
    this.baseHeight = next.baseHeight;
    this.heelApplied = 0;
    this.root.add(next.scene);
    this.mixer?.stopAllAction();
    this.mixer?.uncacheRoot(old?.scene ?? next.scene);
    this.mixer = new AnimationMixer(next.scene);
    this.clips = next.template.animations;
    this.action = null;
    this.play(this.currentClip);
  }

  setBody(id: string): Promise<void> {
    return this.serial(async () => {
      if (this.body?.id === id) return;
      this.commitBody(await this.prepareBody(id));
      this.refreshMasks();
    });
  }

  private feet: FootRig[] = [];
  currentClip = 'idle';
  private action: AnimationAction | null = null;

  /** Cross-fades to a clip by name (falls back to the first idle clip). */
  play(name: string) {
    if (!this.mixer) return;
    const clip = this.clips.find((c) => c.name === name) ?? this.clips.find((c) => /idle/i.test(c.name)) ?? this.clips[0];
    if (!clip) return;
    this.currentClip = clip.name;
    const next = this.mixer.clipAction(clip);
    if (next === this.action) return;
    next.reset().setEffectiveWeight(1).play();
    if (this.action) this.action.crossFadeTo(next, 0.35, false);
    this.action = next;
  }
  /** Body height as built (metres, rest pose top of head). */
  baseHeight = 1.8;

  private buildOffset = 0;
  /** -1 slim .. +1 heavy: body and every zoned garment move out together. */
  setBuild(build: number) {
    this.buildOffset = build >= 0 ? build * BUILD_OFFSET.heavy : build * BUILD_OFFSET.slim;
    this.root.traverse((o) => {
      const m = (o as Mesh).material;
      if (!m) return;
      for (const mat of Array.isArray(m) ? m : [m]) {
        const u = mat.userData.avatarUniforms as AvatarUniforms | undefined;
        if (u) u.uBuild.value = this.buildOffset;
      }
    });
  }

  setHeight(scale: number) {
    this.root.scale.setScalar(scale);
  }

  /** Rest-pose foot axes (WARDROBE.md heels: lat = fwd x up, in each bone's local frame). */
  private footRigs(scene: Object3D, bones: Map<string, Bone>): FootRig[] {
    scene.updateMatrixWorld(true);
    const out: FootRig[] = [];
    for (const side of ['l', 'r']) {
      const foot = bones.get(`foot_${side}`);
      const ball = bones.get(`ball_${side}`);
      if (!foot || !ball) continue;
      const pf = foot.getWorldPosition(new Vector3());
      const pb = ball.getWorldPosition(new Vector3());
      const fwd = pb.clone().sub(pf).setY(0);
      if (fwd.lengthSq() < 1e-8) continue;
      fwd.normalize();
      const lat = new Vector3().crossVectors(fwd, new Vector3(0, 1, 0)).normalize();
      const toLocal = (b: Bone) => lat.clone().applyQuaternion(b.getWorldQuaternion(new Quaternion()).invert()).normalize();
      const footAxis = toLocal(foot);
      // sign: a small positive rotation must lower the toe (ball moves down)
      const q0 = foot.quaternion.clone();
      foot.quaternion.multiply(new Quaternion().setFromAxisAngle(footAxis, 0.2));
      foot.updateMatrixWorld(true);
      const lowered = ball.getWorldPosition(new Vector3()).y < pb.y;
      foot.quaternion.copy(q0);
      foot.updateMatrixWorld(true);
      if (!lowered) footAxis.negate();
      const ballAxis = toLocal(ball);
      if (!lowered) ballAxis.negate();
      out.push({ foot, ball, footAxis, ballAxis });
    }
    return out;
  }

  /** Mixer step, then heel pose from the worn feet item (if it declares one). */
  private heelApplied = 0;

  /** Test hook: override the worn feet item's heel pose. */
  debugFeetPose(pose: { angle_deg: number; lift: number } | null) {
    const it = this.items.get('feet');
    if (!it) return;
    if (pose) it.meta.pose = pose;
    else delete it.meta.pose;
  }

  update(dt: number) {
    // Undo last frame's heel rotation first, in case a clip leaves the foot bones untouched.
    if (this.heelApplied) {
      const q = new Quaternion();
      for (const f of this.feet) {
        f.foot.quaternion.multiply(q.setFromAxisAngle(f.footAxis, -this.heelApplied));
        f.ball.quaternion.multiply(q.setFromAxisAngle(f.ballAxis, this.heelApplied));
      }
      this.heelApplied = 0;
    }
    this.mixer?.update(dt);
    const body = this.body;
    if (!body) return;
    const pose = this.items.get('feet')?.meta.pose;
    body.scene.position.y = pose ? pose.lift : 0;
    if (!pose || !pose.angle_deg) return;
    const a = (pose.angle_deg * Math.PI) / 180;
    const q = new Quaternion();
    for (const f of this.feet) {
      f.foot.quaternion.multiply(q.setFromAxisAngle(f.footAxis, a));
      f.ball.quaternion.multiply(q.setFromAxisAngle(f.ballAxis, -a));
    }
    this.heelApplied = a;
  }

  /** True when the body itself carries hair (wardrobe v0: no separate hair items). */
  get bodyHasHair(): boolean {
    return !!this.body?.parts.some((p) => p.isHair);
  }

  /**
   * Loads, checks and binds an item for `body` off-scene. Throws (after disposing what it built)
   * when the skeleton is incompatible or, in 'enforce' mode, when the garment does not fit.
   */
  private async prepareItem(body: BodyState, slot: Slot, entry: ItemEntry, fitMode = this.fitMode): Promise<LoadedItem> {
    const template = await this.load(entry.url);
    const inst = this.instantiate(template);
    const holder = new Group();
    holder.name = entry.id;
    const attached: Array<{ bone: Bone; group: Group }> = [];
    const fail = (msg: string): never => {
      disposeOwned([inst, holder, ...attached.map((a) => a.group)], template.shared);
      throw new Error(`${entry.id} on ${body.id}: ${msg}`);
    };
    let meta: ItemMeta = { slot, layer: SLOT_LAYER[slot], hide: {} };
    const skinned: SkinnedMesh[] = [];
    const rigid: Mesh[] = [];
    inst.traverse((o) => {
      if ((o as SkinnedMesh).isSkinnedMesh) skinned.push(o as SkinnedMesh);
      else if ((o as Mesh).isMesh) rigid.push(o as Mesh);
      const v = o.userData?.vyr_item as Partial<ItemMeta> | undefined;
      if (v) {
        const pose =
          v.pose && Number.isFinite(v.pose.angle_deg) && Number.isFinite(v.pose.lift)
            ? { angle_deg: Math.max(-45, Math.min(45, v.pose.angle_deg)), lift: Math.max(0, Math.min(0.2, v.pose.lift)) }
            : undefined;
        meta = {
          slot,
          layer: typeof v.layer === 'number' ? v.layer : meta.layer,
          hide: v.hide ?? meta.hide,
          ...(pose ? { pose } : {}),
          ...((v as { hide_hair?: unknown }).hide_hair === true ? { hideHair: true } : {}),
          ...(v as { hide_items?: unknown }).hide_items && typeof (v as { hide_items?: unknown }).hide_items === 'object'
            ? { hideItems: (v as { hide_items: Record<string, number[]> }).hide_items }
            : {},
        };
      }
    });
    if (!skinned.length && !rigid.length) fail('no meshes');
    inst.updateMatrixWorld(true);
    // 1. Skeleton compatibility: names, parent bones, bind-pose proportions, skin attributes.
    for (const sm of skinned) {
      const problems = checkSkeleton(sm, body);
      if (problems.length)
        fail(`skeleton incompatible (${problems.length}): ${problems.slice(0, 4).map((p) => p.detail).join('; ')}`);
    }
    inst.updateMatrixWorld(true);
    const fitMeshes: FitMesh[] = [];
    // 2. Rigid meshes hanging from a bone follow the body bone of that name (their offset to the
    //    bone is kept); rigid meshes outside any bone stay in the holder with the item's root.
    let keepInst = false;
    for (const m of rigid) {
      const ib = parentBone(m);
      const bb = ib ? body.bones.get(ib.name) : undefined;
      if (!ib || !bb) {
        keepInst = true;
        fitMeshes.push({ mesh: m });
        continue;
      }
      const local = ib.matrixWorld.clone().invert().multiply(m.matrixWorld);
      m.removeFromParent();
      local.decompose(m.position, m.quaternion, m.scale);
      m.updateMatrix();
      const group = new Group();
      group.name = `${entry.id}@${bb.name}`;
      group.add(m);
      attached.push({ bone: bb, group });
      fitMeshes.push({ mesh: m, world: body.rest.get(bb.name)!.clone().multiply(local) });
    }
    // 3. Skinned meshes: re-bind to the body's bones. Same bone names and (checked) proportions on
    //    every body; an item made for another body keeps its own inverse bind matrices, so its rest
    //    pose is mapped onto this body's bones: a skeleton-driven re-fit.
    for (const sm of skinned) {
      const bindMatrix = sm.bindMatrix.clone();
      const skel = new Skeleton(sm.skeleton.bones.map((b) => body.bones.get(b.name)!), sm.skeleton.boneInverses);
      sm.removeFromParent();
      holder.add(sm);
      sm.bind(skel, bindMatrix);
      fitMeshes.push({ mesh: sm });
    }
    if (keepInst) holder.add(inst);
    // 4. Fit against the body's rest surface.
    let fit: FitReport | null = null;
    try {
      fit = measureFit(fitMeshes, body.rest, body.surface, FIT_LIMITS[slot], hiddenZoneKeys([meta.hide]));
    } catch (e) {
      fail(`fit check failed: ${(e as Error).message}`);
    }
    if (fit && fit.problems.length && fitMode === 'enforce') fail(`does not fit: ${fit.problems.join('; ')}`);
    const parts = this.collectParts([holder, ...attached.map((a) => a.group)], slot, entry.tint, entry.tintMode);
    return { entry, meta, root: holder, attached, parts, template, fit };
  }

  private attachItem(slot: Slot, it: LoadedItem) {
    this.body!.scene.add(it.root);
    for (const a of it.attached) a.bone.add(a.group);
    this.items.set(slot, it);
  }

  /** Detaches an item and disposes what it owns (never the cached template's resources). */
  private disposeItem(it: LoadedItem) {
    it.root.removeFromParent();
    for (const a of it.attached) a.group.removeFromParent();
    disposeOwned([it.root, ...it.attached.map((a) => a.group)], it.template.shared);
  }

  private setItemVisible(it: LoadedItem, visible: boolean) {
    it.root.visible = visible;
    for (const a of it.attached) a.group.visible = visible;
  }

  setItem(slot: Slot, logical: string | null): Promise<void> {
    return this.serial(async () => {
      const body = this.body;
      if (!body) throw new Error('no body');
      const old = this.items.get(slot);
      if (logical === null) {
        if (old) this.disposeItem(old);
        this.items.delete(slot);
        this.refreshMasks();
        return;
      }
      const entry = variantFor(this.index, logical, body.id);
      if (!entry) throw new Error(`unknown item ${logical}`);
      if (old && old.entry.id === entry.id) return;
      const next = await this.prepareItem(body, slot, entry);
      if (old) this.disposeItem(old);
      this.attachItem(slot, next);
      this.refreshMasks();
    });
  }

  /** Fit report of the worn item in a slot (null when nothing is worn or no check ran). */
  fitReport(slot: Slot): FitReport | null {
    return this.items.get(slot)?.fit ?? null;
  }

  /**
   * Checks one logical item against one body without changing the avatar (fit matrix tool).
   * Resolves to the report; rejects with the reason when the item would be refused.
   */
  checkItem(bodyId: string, slot: Slot, logical: string, exactItemId?: string): Promise<{ item: string; fit: FitReport | null }> {
    return this.serial(async () => {
      const body = this.body?.id === bodyId ? this.body : await this.prepareBody(bodyId);
      try {
        const entry = exactItemId ? this.index.items.find((i) => i.id === exactItemId) : variantFor(this.index, logical, bodyId);
        if (!entry) throw new Error(`unknown item ${exactItemId ?? logical}`);
        const it = await this.prepareItem(body, slot, entry, 'report');
        disposeOwned([it.root, ...it.attached.map((a) => a.group)], it.template.shared);
        return { item: entry.id, fit: it.fit };
      } finally {
        if (body !== this.body) disposeOwned([body.scene], body.template.shared);
      }
    });
  }

  setColor(slot: Slot, hex: string | null): void {
    for (const p of this.partsOf(slot)) {
      if (p.multiply) {
        const { mats, base, orig } = p.multiply;
        const want = hex ? new Color(hex) : null;
        mats.forEach((m, k) => {
          m.color.copy(orig[k]!);
          if (want)
            m.color.multiply(
              new Color(
                Math.min(want.r / Math.max(base[0], 0.01), 8),
                Math.min(want.g / Math.max(base[1], 0.01), 8),
                Math.min(want.b / Math.max(base[2], 0.01), 8),
              ),
            );
        });
        continue;
      }
      for (const u of p.uniforms) {
        u.uTintOn.value = hex ? 1 : 0;
        if (hex) u.uTint.value.set(hex); // Color.set(hex) converts sRGB -> linear
      }
    }
  }

  setSize(slot: Slot, size: keyof typeof SIZE_OFFSET): void {
    for (const p of this.partsOf(slot)) for (const u of p.uniforms) u.uInflate.value = SIZE_OFFSET[size];
  }

  /**
   * Applies a whole config as one transaction: the body (if it changes) and every changed item are
   * prepared off-scene; if any of them fails, everything staged is disposed, the avatar keeps its
   * previous body, items, colours and sizes, and the error lists every failure.
   */
  apply(cfg: AvatarConfig): Promise<void> {
    return this.serial(async () => {
      const staged = this.body?.id === cfg.body ? null : await this.prepareBody(cfg.body);
      const body = staged ?? this.body!;
      const bodyHasHair = body.parts.some((p) => p.isHair);
      const slots = new Set<Slot>([...this.items.keys(), ...(Object.keys(cfg.outfit) as Slot[])]);
      const plan: Array<{ slot: Slot; entry: ItemEntry | null; keep: boolean }> = [];
      const errors: string[] = [];
      for (const slot of slots) {
        const c = cfg.outfit[slot];
        if (slot === 'hair' && bodyHasHair && !this.index.items.some((i) => i.slot === 'hair')) continue;
        if (!c) {
          plan.push({ slot, entry: null, keep: false });
          continue;
        }
        const entry = variantFor(this.index, c.item, body.id);
        if (!entry) {
          errors.push(`unknown item ${c.item}`);
          continue;
        }
        plan.push({ slot, entry, keep: !staged && this.items.get(slot)?.entry.id === entry.id });
      }
      const made = new Map<Slot, LoadedItem>();
      const results = await Promise.allSettled(
        plan.filter((p) => p.entry && !p.keep).map(async (p) => made.set(p.slot, await this.prepareItem(body, p.slot, p.entry!))),
      );
      for (const r of results) if (r.status === 'rejected') errors.push((r.reason as Error)?.message ?? String(r.reason));
      if (errors.length) {
        for (const it of made.values()) disposeOwned([it.root, ...it.attached.map((a) => a.group)], it.template.shared);
        if (staged) disposeOwned([staged.scene], staged.template.shared);
        throw new Error(`avatar not changed: ${errors.join(' | ')}`);
      }
      // Commit: nothing below can fail on missing data.
      if (staged) this.commitBody(staged);
      for (const p of plan) {
        if (p.keep) continue;
        const old = this.items.get(p.slot);
        if (old) this.disposeItem(old);
        this.items.delete(p.slot);
        const it = made.get(p.slot);
        if (it) this.attachItem(p.slot, it);
      }
      this.refreshMasks();
      for (const slot of [...Object.keys(cfg.outfit), 'hair'] as Slot[]) {
        const c = cfg.outfit[slot];
        if (slot === 'hair' && !c) continue;
        this.setColor(slot, c?.color ?? null);
        this.setSize(slot, c?.size ?? 'M');
      }
    });
  }

  /** Removes the avatar and releases everything, including the cached templates (unless shared). */
  dispose() {
    for (const it of this.items.values()) this.disposeItem(it);
    this.items.clear();
    if (this.body) {
      this.body.scene.removeFromParent();
      disposeOwned([this.body.scene], this.body.template.shared);
      this.body = null;
    }
    this.mixer?.stopAllAction();
    this.mixer = null;
    if (this.ownsCache) {
      for (const p of this.cache.values()) void p.then((t) => disposeOwned([t.scene], EMPTY), () => undefined);
      this.cache.clear();
    }
  }

  /**
   * Skin tone: each skin material's colour = target / average texture colour, so the texture keeps
   * its detail (pores, lips, shading) and its mean becomes the chosen tone. null = as built.
   */
  setSkin(hex: string | null) {
    for (const p of this.body?.parts ?? []) {
      if (p.isHair) continue;
      for (const mat of materialsOf(p.mesh)) if (!/strand|lash|brow|eye|teeth|tongue/i.test(mat.name)) recolor(mat, hex);
    }
  }

  /** Brows and stubble (body 'strands' material) follow the hair colour. */
  setBrows(hex: string | null) {
    for (const p of this.body?.parts ?? []) for (const mat of materialsOf(p.mesh)) if (/strand|brow/i.test(mat.name)) recolor(mat, hex);
  }

  /** Hair colour when hair is part of the body (v0). */
  setBodyHairColor(hex: string | null) {
    for (const p of this.body?.parts ?? []) if (p.isHair) for (const u of p.uniforms) {
      u.uTintOn.value = hex ? 1 : 0;
      if (hex) u.uTint.value.set(hex);
    }
  }

  private partsOf(slot: Panel): PartMesh[] {
    if (slot === 'skin') return this.body?.parts.filter((p) => !p.isHair) ?? [];
    const it = this.items.get(slot);
    if (it) return it.parts;
    if (slot === 'hair') return this.body?.parts.filter((p) => p.isHair) ?? [];
    return [];
  }

  private refreshMasks() {
    if (!this.body) return;
    const all = [...this.items.values()];
    // A cap or hat may declare hide_hair: the hair item is not drawn while it is worn.
    const hair = this.items.get('hair');
    if (hair) this.setItemVisible(hair, !all.some((i) => i.meta.hideHair));
    const apply = (parts: PartMesh[], hidden: Set<string>) => {
      for (const p of parts) {
        if (!p.zones) continue;
        const m = zoneMask(p.zones, hidden);
        for (const u of p.uniforms) u.uHide.value.set(m);
      }
    };
    apply(this.body.parts.filter((p) => !p.isHair), hiddenZoneKeys(all.map((i) => i.meta.hide)));
    for (const it of all)
      apply(it.parts, hiddenZoneKeys(all.filter((o) => o.meta.layer > it.meta.layer && o.meta.slot !== 'hair').map((o) => o.meta.hideItems ?? o.meta.hide)));
  }

  /** Meshes for raycasting. */
  pickables(): Mesh[] {
    const out: Mesh[] = [];
    this.root.traverse((o) => {
      if (!(o as Mesh).isMesh) return;
      for (let p: Object3D | null = o; p; p = p.parent) if (!p.visible) return;
      out.push(o as Mesh);
    });
    return out;
  }

  /** Maps a raycast hit to a panel: garment -> its slot; hair -> hair; bare body skin -> skin. */
  slotForHit(mesh: Mesh, _vertex: number): Panel | null {
    for (const [slot, it] of this.items) if (it.parts.some((p) => p.mesh === mesh)) return slot;
    const part = this.body?.parts.find((p) => p.mesh === mesh);
    if (!part) return null;
    if (part.isHair) return 'hair';
    return 'skin';
  }

  /** Hover/selection glow for every mesh of a slot. */
  highlight(slot: Panel | null, pinned = false) {
    if (pinned) this.pinnedSlot = slot;
    else this.glowSlot = slot;
    const all = [...(this.body?.parts ?? []), ...[...this.items.values()].flatMap((i) => i.parts)];
    for (const p of all) for (const u of p.uniforms) u.uGlow.value = 0;
    const set = (s: Panel | null, v: number) => {
      if (s) for (const p of this.partsOf(s)) for (const u of p.uniforms) u.uGlow.value = Math.max(u.uGlow.value, v);
    };
    // Selection stays unlit (camera focus shows it) so colours read true; hover gets a soft glow.
    set(this.glowSlot === this.pinnedSlot ? null : this.glowSlot, 0.3);
  }

  /** World-space box of a slot's meshes (for camera focus). */
  slotBox(slot: Panel): Box3 | null {
    const parts = this.partsOf(slot);
    if (!parts.length) return null;
    const box = new Box3();
    for (const p of parts) {
      p.mesh.updateWorldMatrix(true, false);
      if ((p.mesh as SkinnedMesh).isSkinnedMesh) {
        const sm = p.mesh as SkinnedMesh;
        sm.computeBoundingBox();
        box.union(sm.boundingBox!.clone().applyMatrix4(sm.matrixWorld));
      } else box.expandByObject(p.mesh);
    }
    return box;
  }

  stats() {
    let tris = 0;
    let meshes = 0;
    this.root.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      meshes++;
      const g = m.geometry as BufferGeometry;
      tris += (g.index ? g.index.count : g.getAttribute('position').count) / 3;
    });
    return { tris: Math.round(tris), meshes, items: [...this.items.values()].map((i) => i.entry.id) };
  }
}

function materialsOf(m: Mesh): MeshStandardMaterial[] {
  return (Array.isArray(m.material) ? m.material : [m.material]).filter(
    (x): x is MeshStandardMaterial => (x as MeshStandardMaterial).isMeshStandardMaterial,
  );
}

/** Average linear colour of a material's base colour texture (8x8 downsample), cached on the material. */
function averageColor(mat: MeshStandardMaterial): Color {
  const cached = mat.userData.avgColor as Color | undefined;
  if (cached) return cached;
  const avg = new Color(1, 1, 1);
  const img = mat.map?.image as CanvasImageSource | undefined;
  if (img) {
    try {
      const c = document.createElement('canvas');
      c.width = c.height = 8;
      const g = c.getContext('2d', { willReadFrequently: true })!;
      g.drawImage(img, 0, 0, 8, 8);
      const d = g.getImageData(0, 0, 8, 8).data;
      let r = 0, gg = 0, b = 0, n = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3]! < 128) continue;
        r += d[i]!; gg += d[i + 1]!; b += d[i + 2]!; n++;
      }
      if (n) avg.setRGB(r / n / 255, gg / n / 255, b / n / 255, SRGBColorSpace);
    } catch {
      /* non-drawable image (e.g. compressed KTX2): keep white */
    }
  }
  avg.multiply(mat.userData.origColor ?? mat.color);
  mat.userData.avgColor = avg;
  return avg;
}

/** Sets a material's colour factor so its average becomes `hex`; null restores the authored colour. */
function recolor(mat: MeshStandardMaterial, hex: string | null) {
  if (!mat.userData.origColor) mat.userData.origColor = mat.color.clone();
  if (!hex) {
    mat.color.copy(mat.userData.origColor as Color);
    return;
  }
  const avg = averageColor(mat);
  const t = new Color(hex);
  const orig = mat.userData.origColor as Color;
  const k = (a: number, o: number, x: number) => Math.min(4, (x / Math.max(a, 0.01)) * o);
  mat.color.setRGB(k(avg.r, orig.r, t.r), k(avg.g, orig.g, t.g), k(avg.b, orig.b, t.b));
}
