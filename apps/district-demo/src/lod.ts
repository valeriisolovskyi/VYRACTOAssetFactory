// Runtime far LODs from a LOD0 geometry (no extra downloads; materials and textures shared).
// Foliage: keep a random subset of leaf cards / leaves (connected components), each scaled about
// its centre so the crown keeps its coverage. Opaque parts (trunks, branches): keep the biggest
// components (trunk and main limbs) up to a triangle fraction.
import { BufferAttribute, BufferGeometry } from 'three';
import { MeshoptSimplifier } from 'meshoptimizer/simplifier';

export const lodReady = MeshoptSimplifier.ready;

interface Components {
  /** component id per triangle */
  triComp: Int32Array;
  /** triangle count per component */
  size: Map<number, number>;
  /** centroid accumulators per component */
  centre: Map<number, [number, number, number, number]>;
  find: (i: number) => number;
}

function components(geo: BufferGeometry): Components | null {
  const index = geo.index;
  const pos = geo.getAttribute('position');
  if (!index || !pos) return null;
  const n = pos.count;
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  // weld vertices that share a position (cards are often split by UV / normal seams)
  const seen = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const k = `${pos.getX(i).toFixed(4)},${pos.getY(i).toFixed(4)},${pos.getZ(i).toFixed(4)}`;
    const j = seen.get(k);
    if (j === undefined) seen.set(k, i);
    else parent[find(i)] = find(j);
  }
  const ia = index.array;
  for (let t = 0; t < ia.length; t += 3) {
    const a = find(ia[t]!);
    parent[find(ia[t + 1]!)] = a;
    parent[find(ia[t + 2]!)] = a;
  }
  const triComp = new Int32Array(ia.length / 3);
  const size = new Map<number, number>();
  for (let t = 0; t < triComp.length; t++) {
    const c = find(ia[t * 3]!);
    triComp[t] = c;
    size.set(c, (size.get(c) ?? 0) + 1);
  }
  const centre = new Map<number, [number, number, number, number]>();
  for (let i = 0; i < n; i++) {
    const c = find(i);
    const acc = centre.get(c) ?? [0, 0, 0, 0];
    acc[0] += pos.getX(i);
    acc[1] += pos.getY(i);
    acc[2] += pos.getZ(i);
    acc[3]++;
    centre.set(c, acc);
  }
  return { triComp, size, centre, find };
}

function rand(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9) >>> 0) / 4294967296);
}

function rebuild(geo: BufferGeometry, keepTri: (t: number) => boolean, scale?: { grow: number; comps: Components; keep: Set<number> }): BufferGeometry {
  const out = new BufferGeometry();
  for (const [name, attr] of Object.entries(geo.attributes)) out.setAttribute(name, attr);
  if (scale) {
    // float copy of positions (quantized attributes could overflow when cards grow)
    const pos = geo.getAttribute('position');
    const f = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i);
      let z = pos.getZ(i);
      const c = scale.comps.find(i);
      if (scale.keep.has(c)) {
        const a = scale.comps.centre.get(c)!;
        const cx = a[0] / a[3];
        const cy = a[1] / a[3];
        const cz = a[2] / a[3];
        x = cx + (x - cx) * scale.grow;
        y = cy + (y - cy) * scale.grow;
        z = cz + (z - cz) * scale.grow;
      }
      f[i * 3] = x;
      f[i * 3 + 1] = y;
      f[i * 3 + 2] = z;
    }
    out.setAttribute('position', new BufferAttribute(f, 3));
  }
  const ia = geo.index!.array;
  const kept: number[] = [];
  for (let t = 0; t < ia.length / 3; t++) if (keepTri(t)) kept.push(ia[t * 3]!, ia[t * 3 + 1]!, ia[t * 3 + 2]!);
  out.setIndex(kept);
  out.computeBoundingSphere();
  return out;
}

/** Foliage LOD: keep `keep` of the components, grown by `grow`. */
export function thinFoliage(geo: BufferGeometry, keep: number, grow: number, seed = 1): BufferGeometry | null {
  const comps = components(geo);
  if (!comps) return null;
  const r = rand(seed);
  const kept = new Set<number>();
  for (const c of comps.size.keys()) if (r() < keep) kept.add(c);
  if (!kept.size) return null;
  return rebuild(geo, (t) => kept.has(comps.triComp[t]!), { grow, comps, keep: kept });
}

/** Opaque LOD: keep the largest components until `fraction` of the triangles. */
export function keepLargest(geo: BufferGeometry, fraction: number): BufferGeometry | null {
  const comps = components(geo);
  if (!comps) return null;
  const total = comps.triComp.length;
  const order = [...comps.size.entries()].sort((a, b) => b[1] - a[1]);
  const kept = new Set<number>();
  let sum = 0;
  for (const [c, n] of order) {
    if (sum >= fraction * total && kept.size) break;
    kept.add(c);
    sum += n;
  }
  return rebuild(geo, (t) => kept.has(comps.triComp[t]!));
}

/** Topology-free simplification (meshoptimizer simplifySloppy) to about `ratio` of the triangles. */
export function sloppy(geo: BufferGeometry, ratio: number): BufferGeometry | null {
  const pos = geo.getAttribute('position');
  if (!geo.index || !pos) return null;
  const p = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    p[i * 3] = pos.getX(i);
    p[i * 3 + 1] = pos.getY(i);
    p[i * 3 + 2] = pos.getZ(i);
  }
  const idx = Uint32Array.from(geo.index.array as ArrayLike<number>);
  const target = Math.max(3, Math.floor((idx.length / 3) * ratio) * 3);
  const [out] = MeshoptSimplifier.simplifySloppy(idx, p, 3, null, target, 0.05);
  if (out.length < 3) return null;
  const g = new BufferGeometry();
  for (const [name, attr] of Object.entries(geo.attributes)) g.setAttribute(name, attr);
  g.setIndex(new BufferAttribute(out, 1));
  g.computeBoundingSphere();
  return g;
}
