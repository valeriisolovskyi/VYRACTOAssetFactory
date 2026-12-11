// Rig compatibility, garment fit and resource ownership for avatar assembly (no DOM, no renderer:
// runs in vitest under node and in the browser).
//
// Skeleton compatibility (checkSkeleton): an item's skin is re-bound to the body's bones by name.
// That is only sound when, besides the names, (1) every bone has the same parent bone, (2) the
// bind-pose segment lengths agree within a tolerance, and (3) the skin attributes only point at
// bones that exist with usable weights. Otherwise the garment is distorted or detached.
//
// Garment fit (measureFit): the garment is skinned onto the body's REST pose (not the current
// animation frame) and compared with the body's rest surface: how much of it sinks into the body
// (penetration, signed distance along the nearest body normal) and how much floats away from it.
// Limits are per slot (FIT_LIMITS). This is a structural check: it does not judge how a garment
// looks, and the zone hide mask can still hide body skin under a garment that clips slightly.
import {
  Box3,
  Matrix3,
  Matrix4,
  Vector3,
  type Bone,
  type BufferGeometry,
  type Material,
  type Mesh,
  type Object3D,
  type Skeleton,
  type SkinnedMesh,
  type Texture,
} from 'three';
import type { Slot } from '../core/wardrobe';

// ---- skeleton -------------------------------------------------------------------------------

export interface RigProblem {
  code: 'missing_bone' | 'hierarchy' | 'bind_length' | 'skin_index' | 'skin_weight';
  bone?: string;
  detail: string;
}

export interface SkeletonTolerance {
  /** Allowed bind-pose segment length ratio item/body: [1/maxRatio, maxRatio]. */
  maxRatio: number;
  /** Segments shorter than this on both rigs are not compared (metres). */
  minSegment: number;
}
export const SKELETON_TOLERANCE: SkeletonTolerance = { maxRatio: 1.35, minSegment: 0.02 };

/** Nearest ancestor that is a bone (null for a root bone). */
export function parentBone(b: Object3D): Bone | null {
  for (let p = b.parent; p; p = p.parent) if ((p as Bone).isBone) return p as Bone;
  return null;
}

/**
 * Rest-pose position of every bone of a skin, from the item's own armature (its bone nodes), in the
 * item scene's frame. The caller updates world matrices first. (The inverse bind matrices are not
 * used here: optimised GLBs fold vertex dequantisation into them, so they are not plain bone poses.)
 */
export function armaturePositions(skel: Skeleton): Map<string, Vector3> {
  const out = new Map<string, Vector3>();
  for (const b of skel.bones) out.set(b.name, new Vector3().setFromMatrixPosition(b.matrixWorld));
  return out;
}

export interface BodyRig {
  bones: Map<string, Bone>;
  /** Rest-pose world matrix of each body bone (taken before any animation ran). */
  rest: Map<string, Matrix4>;
}

/** Snapshot of a body's bones in rest pose. Call before the mixer touches the scene. */
export function captureRig(scene: Object3D): BodyRig {
  scene.updateMatrixWorld(true);
  const bones = new Map<string, Bone>();
  const rest = new Map<string, Matrix4>();
  scene.traverse((o) => {
    if (!(o as Bone).isBone) return;
    bones.set(o.name, o as Bone);
    rest.set(o.name, o.matrixWorld.clone());
  });
  return { bones, rest };
}

export function checkSkeleton(sm: SkinnedMesh, body: BodyRig, tol: SkeletonTolerance = SKELETON_TOLERANCE): RigProblem[] {
  const problems: RigProblem[] = [];
  const bones = sm.skeleton.bones;
  for (const b of bones)
    if (!body.bones.has(b.name)) problems.push({ code: 'missing_bone', bone: b.name, detail: `bone ${b.name} not on body` });
  if (problems.length) return problems;
  // Hierarchy: the parent of each skin bone must be the same bone on the body. A parent that is
  // not part of the item's skin (unused bone in between) is resolved by name on both sides.
  for (const b of bones) {
    const ip = parentBone(b)?.name ?? null;
    const bp = parentBone(body.bones.get(b.name)!)?.name ?? null;
    if (ip !== bp) problems.push({ code: 'hierarchy', bone: b.name, detail: `parent ${ip ?? '(root)'} on item, ${bp ?? '(root)'} on body` });
  }
  // Rest-pose proportions: compare each bone-to-parent segment.
  const itemPos = armaturePositions(sm.skeleton);
  const bodyPos = (n: string) => new Vector3().setFromMatrixPosition(body.rest.get(n)!);
  for (const b of bones) {
    const p = parentBone(b);
    if (!p || !itemPos.has(p.name)) continue;
    const li = itemPos.get(b.name)!.distanceTo(itemPos.get(p.name)!);
    const lb = bodyPos(b.name).distanceTo(bodyPos(p.name));
    if (li < tol.minSegment && lb < tol.minSegment) continue;
    const r = Math.max(li, 1e-6) / Math.max(lb, 1e-6);
    if (r > tol.maxRatio || r < 1 / tol.maxRatio)
      problems.push({ code: 'bind_length', bone: b.name, detail: `segment ${p.name}->${b.name} ${li.toFixed(3)} m on item vs ${lb.toFixed(3)} m on body` });
  }
  // Skin attributes: every influence must point at a bone of this skin, weights must sum to ~1.
  const si = sm.geometry.getAttribute('skinIndex');
  const sw = sm.geometry.getAttribute('skinWeight');
  if (!si || !sw) problems.push({ code: 'skin_weight', detail: 'no skinIndex/skinWeight attribute' });
  else {
    let badIndex = 0;
    let badWeight = 0;
    for (let v = 0; v < si.count; v++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        const w = sw.getComponent(v, k);
        sum += w;
        if (w > 0 && si.getComponent(v, k) >= bones.length) badIndex++;
      }
      if (!(Math.abs(sum - 1) < 0.02)) badWeight++;
    }
    if (badIndex) problems.push({ code: 'skin_index', detail: `${badIndex} influences point past the skin's ${bones.length} bones` });
    if (badWeight) problems.push({ code: 'skin_weight', detail: `${badWeight} of ${si.count} vertices have weights not summing to 1` });
  }
  return problems;
}

// ---- rest-pose geometry ---------------------------------------------------------------------

/**
 * Positions (and normals) of a mesh's vertices in the body's rest pose, in the frame of the
 * topmost ancestor of `mesh` (the body scene or an unattached item holder). A skinned mesh is
 * skinned with the body's rest bone matrices looked up by name (what the re-bind will draw when
 * the body stands in rest pose); a rigid mesh uses its world matrix.
 */
export function restVertices(
  mesh: Mesh,
  rest: Map<string, Matrix4> | null,
  withNormals = false,
  world?: Matrix4,
): { pos: Float32Array; nrm: Float32Array | null } {
  const geo = mesh.geometry as BufferGeometry;
  const P = geo.getAttribute('position');
  const N = withNormals ? geo.getAttribute('normal') : undefined;
  const n = P.count;
  const pos = new Float32Array(n * 3);
  const nrm = N ? new Float32Array(n * 3) : null;
  const v = new Vector3();
  const nv = new Vector3();
  const sm = mesh as SkinnedMesh;
  if (sm.isSkinnedMesh && rest) {
    const si = geo.getAttribute('skinIndex');
    const sw = geo.getAttribute('skinWeight');
    const mats = sm.skeleton.bones.map((b, i) => {
      const r = rest.get(b.name);
      return r ? r.clone().multiply(sm.skeleton.boneInverses[i]!).multiply(sm.bindMatrix) : null;
    });
    // What three.js draws: matrixWorld * bindMatrixInverse * sum(w * boneWorld * boneInverse) * bindMatrix * v.
    mesh.updateWorldMatrix(true, false);
    const outer = mesh.matrixWorld.clone().multiply(sm.bindMatrixInverse);
    for (const m of mats) m?.premultiply(outer);
    const acc = new Matrix4();
    const tmp = new Matrix4();
    const nm = new Matrix3();
    for (let i = 0; i < n; i++) {
      acc.multiplyScalar(0); // zero
      for (let k = 0; k < 4; k++) {
        const w = sw.getComponent(i, k);
        if (!w) continue;
        const m = mats[si.getComponent(i, k)];
        if (!m) continue;
        tmp.copy(m).multiplyScalar(w);
        for (let e = 0; e < 16; e++) acc.elements[e]! += tmp.elements[e]!;
      }
      v.fromBufferAttribute(P, i).applyMatrix4(acc);
      pos.set([v.x, v.y, v.z], i * 3);
      if (N && nrm) {
        nv.fromBufferAttribute(N, i).applyMatrix3(nm.setFromMatrix4(acc)).normalize();
        nrm.set([nv.x, nv.y, nv.z], i * 3);
      }
    }
  } else {
    if (!world) mesh.updateWorldMatrix(true, false);
    const mw = world ?? mesh.matrixWorld;
    const nm = new Matrix3().getNormalMatrix(mw);
    for (let i = 0; i < n; i++) {
      v.fromBufferAttribute(P, i).applyMatrix4(mw);
      pos.set([v.x, v.y, v.z], i * 3);
      if (N && nrm) {
        nv.fromBufferAttribute(N, i).applyMatrix3(nm).normalize();
        nrm.set([nv.x, nv.y, nv.z], i * 3);
      }
    }
  }
  return { pos, nrm };
}

/** A body mesh for the surface; `zones` is its wardrobe v0 zone table (with a `_zone` attribute). */
export interface SurfaceMesh {
  mesh: Mesh;
  zones?: ReadonlyArray<readonly [string, number]> | null;
}

/** Body rest surface as points + normals with a uniform grid for nearest-point queries. */
export class BodySurface {
  readonly box = new Box3();
  private cells = new Map<string, number[]>();
  private pos: Float32Array;
  private nrm: Float32Array;
  /** Zone key (`bone:band`) of each point, null when the mesh has no zones. */
  readonly zone: Array<string | null> = [];
  constructor(
    meshes: Array<Mesh | SurfaceMesh>,
    rest: Map<string, Matrix4>,
    readonly cell = 0.04,
  ) {
    const ps: Float32Array[] = [];
    const ns: Float32Array[] = [];
    for (const x of meshes) {
      const { mesh: m, zones } = (x as Mesh).isMesh ? { mesh: x as Mesh, zones: null } : (x as SurfaceMesh);
      const r = restVertices(m, rest, true);
      ps.push(r.pos);
      ns.push(r.nrm ?? new Float32Array(r.pos.length));
      const za = zones ? (m.geometry as BufferGeometry).getAttribute('_zone') : undefined;
      for (let i = 0; i < r.pos.length / 3; i++) {
        const z = za ? zones![Math.round(za.getX(i))] : undefined;
        this.zone.push(z ? `${z[0]}:${z[1]}` : null);
      }
    }
    const total = ps.reduce((s, a) => s + a.length, 0);
    this.pos = new Float32Array(total);
    this.nrm = new Float32Array(total);
    let o = 0;
    ps.forEach((a, k) => {
      this.pos.set(a, o);
      this.nrm.set(ns[k]!, o);
      o += a.length;
    });
    const v = new Vector3();
    for (let i = 0; i < total / 3; i++) {
      v.fromArray(this.pos, i * 3);
      this.box.expandByPoint(v);
      const key = this.key(v.x, v.y, v.z);
      let c = this.cells.get(key);
      if (!c) this.cells.set(key, (c = []));
      c.push(i);
    }
  }
  private key(x: number, y: number, z: number) {
    return `${Math.floor(x / this.cell)},${Math.floor(y / this.cell)},${Math.floor(z / this.cell)}`;
  }
  /**
   * Nearest body point within `cell` (or, failing that, within 2 x cell): distance and signed
   * distance along its normal (<0 = inside the body). null when no body point is that close.
   */
  signedDistance(x: number, y: number, z: number): { d: number; signed: number; index: number } | null {
    return this.nearest(x, y, z, 1) ?? this.nearest(x, y, z, 2);
  }
  private nearest(x: number, y: number, z: number, ring: number): { d: number; signed: number; index: number } | null {
    const cx = Math.floor(x / this.cell), cy = Math.floor(y / this.cell), cz = Math.floor(z / this.cell);
    let best = -1;
    let bd = Infinity;
    for (let a = -ring; a <= ring; a++)
      for (let b = -ring; b <= ring; b++)
        for (let c = -ring; c <= ring; c++)
          for (const i of this.cells.get(`${cx + a},${cy + b},${cz + c}`) ?? []) {
            const dx = x - this.pos[i * 3]!, dy = y - this.pos[i * 3 + 1]!, dz = z - this.pos[i * 3 + 2]!;
            const d = dx * dx + dy * dy + dz * dz;
            if (d < bd) (bd = d), (best = i);
          }
    const lim = ring * this.cell;
    if (best < 0 || bd > lim * lim) return null;
    const signed =
      (x - this.pos[best * 3]!) * this.nrm[best * 3]! + (y - this.pos[best * 3 + 1]!) * this.nrm[best * 3 + 1]! + (z - this.pos[best * 3 + 2]!) * this.nrm[best * 3 + 2]!;
    return { d: Math.sqrt(bd), signed, index: best };
  }
}

// ---- garment fit ----------------------------------------------------------------------------

export interface FitLimit {
  /** Max share of garment vertices deeper than `depth` inside the body surface. */
  penetration: number;
  depth: number;
  /** Max share of garment vertices (not inside the body) with no body surface within 4 cm. */
  floating: number;
  /** Max distance (metres) the garment box may extend past the body's rest box. */
  boxMargin: number;
}

// Calibrated on the factory wardrobe (6 bodies x 3 figures, 510 items, 2026-12-11): every item on
// its own body passes. Penetration is counted before the zone hide mask, so tight trousers on their
// own body already show ~13 % (that skin is hidden); skirts and loose tops stand off the body.
// These limits catch gross misfit (wrong rig proportions, detached or scaled garments), not subtle
// clipping, which needs a visual review.
const CLOTH: FitLimit = { penetration: 0.2, depth: 0.01, floating: 0.6, boxMargin: 0.12 };
/** Per-slot limits. Hair, hats, bags and skirts legitimately stand off the body. */
export const FIT_LIMITS: Record<Slot, FitLimit> = {
  top: CLOTH,
  outer: { ...CLOTH, floating: 0.75, boxMargin: 0.2 },
  bottom: { ...CLOTH, floating: 0.92, boxMargin: 0.25 },
  feet: { ...CLOTH, floating: 0.6, boxMargin: 0.12 },
  hair: { penetration: 0.3, depth: 0.01, floating: 1, boxMargin: 0.25 },
  beard: { penetration: 0.3, depth: 0.01, floating: 0.8, boxMargin: 0.1 },
  brows: { penetration: 0.3, depth: 0.01, floating: 0.8, boxMargin: 0.05 },
  head: { penetration: 0.3, depth: 0.01, floating: 1, boxMargin: 0.3 },
  eyes: { penetration: 0.4, depth: 0.01, floating: 1, boxMargin: 0.1 },
  ears: { penetration: 0.4, depth: 0.01, floating: 1, boxMargin: 0.1 },
  neck: { penetration: 0.3, depth: 0.01, floating: 1, boxMargin: 0.15 },
  wrist: { penetration: 0.4, depth: 0.01, floating: 1, boxMargin: 0.1 },
  bag: { penetration: 0.3, depth: 0.01, floating: 1, boxMargin: 0.4 },
};

export interface FitReport {
  vertices: number;
  penetration: number;
  floating: number;
  boxOverflow: number;
  problems: string[];
}

/** A garment mesh to measure; `world` overrides the rest-pose world matrix of a rigid mesh. */
export interface FitMesh {
  mesh: Mesh;
  world?: Matrix4;
}

/**
 * `hidden`: body zones (`bone:band`) the garment hides with the zone mask. A garment vertex inside
 * the body next to hidden skin is not a penetration (that skin is not drawn).
 */
export function measureFit(
  meshes: FitMesh[],
  rest: Map<string, Matrix4>,
  surface: BodySurface,
  limit: FitLimit,
  hidden: ReadonlySet<string> = new Set(),
): FitReport {
  let total = 0;
  let deep = 0;
  let far = 0;
  const box = new Box3();
  const v = new Vector3();
  for (const m of meshes) {
    const { pos } = restVertices(m.mesh, rest, false, m.world);
    for (let i = 0; i < pos.length; i += 3) {
      if (!Number.isFinite(pos[i]!) || !Number.isFinite(pos[i + 1]!) || !Number.isFinite(pos[i + 2]!)) {
        far++;
        total++;
        continue;
      }
      total++;
      box.expandByPoint(v.fromArray(pos, i));
      const s = surface.signedDistance(pos[i]!, pos[i + 1]!, pos[i + 2]!);
      if (s && s.signed < -limit.depth) {
        const z = surface.zone[s.index];
        if (!z || !hidden.has(z)) deep++;
      } else if (!s || s.d > surface.cell) far++;
    }
  }
  const b = surface.box;
  const boxOverflow = box.isEmpty()
    ? Infinity
    : Math.max(0, b.min.x - box.min.x, b.min.y - box.min.y, b.min.z - box.min.z, box.max.x - b.max.x, box.max.y - b.max.y, box.max.z - b.max.z);
  const r: FitReport = { vertices: total, penetration: total ? deep / total : 0, floating: total ? far / total : 1, boxOverflow, problems: [] };
  if (!total) r.problems.push('no vertices');
  if (r.penetration > limit.penetration)
    r.problems.push(`${(r.penetration * 100).toFixed(1)}% of vertices sink >${limit.depth * 100} cm into visible skin (limit ${limit.penetration * 100}%)`);
  if (r.floating > limit.floating) r.problems.push(`${(r.floating * 100).toFixed(1)}% of vertices float >${surface.cell * 100} cm off the body (limit ${limit.floating * 100}%)`);
  if (r.boxOverflow > limit.boxMargin) r.problems.push(`extends ${r.boxOverflow.toFixed(2)} m past the body (limit ${limit.boxMargin} m)`);
  return r;
}

// ---- resource ownership ---------------------------------------------------------------------

export interface Resources {
  geometries: Set<BufferGeometry>;
  materials: Set<Material>;
  textures: Set<Texture>;
  skeletons: Set<Skeleton>;
}

export function collectResources(...roots: Object3D[]): Resources {
  const r: Resources = { geometries: new Set(), materials: new Set(), textures: new Set(), skeletons: new Set() };
  for (const root of roots)
    root.traverse((o) => {
      const m = o as SkinnedMesh;
      if (!m.isMesh) return;
      r.geometries.add(m.geometry);
      if (m.isSkinnedMesh && m.skeleton) r.skeletons.add(m.skeleton);
      for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
        r.materials.add(mat);
        for (const v of Object.values(mat)) if (v && (v as Texture).isTexture) r.textures.add(v as Texture);
      }
    });
  return r;
}

/**
 * Disposes what an instance owns: every geometry, material, texture and skeleton reachable from
 * `roots` that is NOT in `shared` (the cached template's resources). Returns what was disposed.
 */
export function disposeOwned(roots: Object3D[], shared: Resources): Resources {
  const own = collectResources(...roots);
  const out: Resources = { geometries: new Set(), materials: new Set(), textures: new Set(), skeletons: new Set() };
  for (const g of own.geometries) if (!shared.geometries.has(g)) (g.dispose(), out.geometries.add(g));
  for (const t of own.textures) if (!shared.textures.has(t)) (t.dispose(), out.textures.add(t));
  for (const m of own.materials) if (!shared.materials.has(m)) (m.dispose(), out.materials.add(m));
  for (const s of own.skeletons) if (!shared.skeletons.has(s)) (s.dispose(), out.skeletons.add(s));
  return out;
}
