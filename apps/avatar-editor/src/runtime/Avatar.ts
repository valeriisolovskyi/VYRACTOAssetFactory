// Assembles a body + per-body garment GLBs into one animated avatar (WARDROBE.md "Runtime").
// Items are re-bound to the body's bones by name; hide masks are recomputed on every change.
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
  root: Object3D;
  parts: PartMesh[];
}

interface Template {
  scene: Group;
  animations: AnimationClip[];
}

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
  private loader: GLTFLoader;
  private cache = new Map<string, Promise<Template>>();
  private body: { id: string; scene: Object3D; bones: Map<string, Bone>; parts: PartMesh[] } | null = null;
  private items = new Map<Slot, LoadedItem>();
  private glowSlot: Panel | null = null;
  private pinnedSlot: Panel | null = null;
  clips: AnimationClip[] = [];

  constructor(
    renderer: WebGLRenderer,
    private readonly index: WardrobeIndex,
    private readonly baseUrl: string,
  ) {
    const ktx2 = new KTX2Loader().setTranscoderPath(new URL('basis/', document.baseURI).href).detectSupport(renderer);
    this.loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).setKTX2Loader(ktx2);
    this.root.name = 'avatar';
  }

  private load(url: string): Promise<Template> {
    let p = this.cache.get(url);
    if (!p) {
      p = this.loader.loadAsync(this.baseUrl + url).then((g) => ({ scene: g.scene, animations: g.animations }));
      p.catch(() => this.cache.delete(url));
      this.cache.set(url, p);
    }
    return p;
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
    root: Object3D,
    slot: Slot | 'body',
    tint: [number, number, number] | null,
    tintMode: 'multiply' | 'luminance' = 'luminance',
  ): PartMesh[] {
    const parts: PartMesh[] = [];
    root.traverse((o) => {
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

  async setBody(id: string): Promise<void> {
    if (this.body?.id === id) return;
    const entry = this.index.bodies.find((b) => b.id === id);
    if (!entry) throw new Error(`unknown body ${id}`);
    const t = await this.load(entry.url);
    for (const it of this.items.values()) it.root.removeFromParent();
    this.items.clear();
    if (this.body) this.body.scene.removeFromParent();
    const scene = this.instantiate(t);
    const bones = new Map<string, Bone>();
    scene.traverse((o) => {
      if ((o as Bone).isBone) bones.set(o.name, o as Bone);
    });
    this.body = { id, scene, bones, parts: this.collectParts(scene, 'body', null) };
    this.feet = this.footRigs(scene, bones);
    this.baseHeight = new Box3().setFromObject(scene, true).max.y;
    this.heelApplied = 0;
    this.root.add(scene);
    this.mixer?.stopAllAction();
    this.mixer = new AnimationMixer(scene);
    this.clips = t.animations;
    this.action = null;
    this.play(this.currentClip);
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

  async setItem(slot: Slot, logical: string | null): Promise<void> {
    const body = this.body;
    if (!body) throw new Error('no body');
    const old = this.items.get(slot);
    if (logical === null) {
      if (old) old.root.removeFromParent();
      this.items.delete(slot);
      this.refreshMasks();
      return;
    }
    const entry = variantFor(this.index, logical, body.id);
    if (!entry) throw new Error(`unknown item ${logical}`);
    if (old && old.entry.id === entry.id) return;
    const t = await this.load(entry.url);
    if (this.body !== body) return; // body changed meanwhile
    const inst = this.instantiate(t);
    const holder = new Group();
    holder.name = entry.id;
    let meta: ItemMeta = { slot, layer: SLOT_LAYER[slot], hide: {} };
    const skinned: SkinnedMesh[] = [];
    inst.traverse((o) => {
      if ((o as SkinnedMesh).isSkinnedMesh) skinned.push(o as SkinnedMesh);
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
    for (const sm of skinned) {
      const names = sm.skeleton.bones.map((b) => b.name);
      const missing = names.filter((n) => !body.bones.has(n));
      if (missing.length) throw new Error(`${entry.id}: bones missing on ${body.id}: ${missing.slice(0, 4).join(', ')}`);
      // Same bone names on every body. An item made for another body keeps its own inverse bind
      // matrices, so its rest pose is mapped onto this body's bones: a skeleton-driven re-fit.
      const bindMatrix = sm.bindMatrix.clone();
      const skel = new Skeleton(names.map((n) => body.bones.get(n)!), sm.skeleton.boneInverses);
      sm.removeFromParent();
      holder.add(sm);
      sm.bind(skel, bindMatrix);
    }
    // Rigid meshes (no skin) stay as they are; rare for garments.
    if (!skinned.length) holder.add(inst);
    const parts = this.collectParts(holder, slot, entry.tint, entry.tintMode);
    if (old) old.root.removeFromParent();
    body.scene.add(holder);
    this.items.set(slot, { entry, meta, root: holder, parts });
    this.refreshMasks();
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

  async apply(cfg: AvatarConfig): Promise<void> {
    await this.setBody(cfg.body);
    const slots = new Set<Slot>([...this.items.keys(), ...(Object.keys(cfg.outfit) as Slot[])]);
    await Promise.all(
      [...slots].map(async (slot) => {
        const c = cfg.outfit[slot];
        if (slot === 'hair' && this.bodyHasHair && !this.index.items.some((i) => i.slot === 'hair')) return;
        await this.setItem(slot, c ? c.item : null);
      }),
    );
    for (const slot of [...Object.keys(cfg.outfit), 'hair'] as Slot[]) {
      const c = cfg.outfit[slot];
      if (slot === 'hair' && !c) continue;
      this.setColor(slot, c?.color ?? null);
      this.setSize(slot, c?.size ?? 'M');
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
    if (hair) hair.root.visible = !all.some((i) => i.meta.hideHair);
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
      if ((o as Mesh).isMesh && o.visible) out.push(o as Mesh);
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
