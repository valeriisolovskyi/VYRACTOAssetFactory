// Pure LOD selection and per-frame telemetry for InstanceField (src/world.ts). No imports, so
// tools/test-lod-select.ts tests it in Node: mixed LOD visibility, frustum culling, distance culling,
// shadow-only casters, and triangle / draw-call accounting from the ACTIVE LOD geometries.

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface LodPlacement {
  x: number;
  y: number;
  z: number;
  scale: number;
}

/** Per placement: level drawn (0..n-1) or -1 (culled), and whether it is drawn only for its shadow. */
export interface Selection {
  level: Int8Array;
  shadowOnly: Uint8Array;
}

/**
 * Same rules the demo always used: beyond limits[2] -> culled; outside the frustum -> culled unless it
 * is a shadow caster (tree / building) whose shadow can reach the player's shadow box; else level by
 * distance (limits[0], limits[1]), clamped to the levels the asset has.
 */
export function selectLevels(
  list: LodPlacement[],
  centreY: number,
  radius: number,
  cam: Vec3,
  limits: [number, number, number],
  levels: number,
  inView: (x: number, y: number, z: number, r: number) => boolean,
  casts: boolean,
  shadowFocus: Vec3,
  shadowR: number,
): Selection {
  const level = new Int8Array(list.length).fill(-1);
  const shadowOnly = new Uint8Array(list.length);
  for (let i = 0; i < list.length; i++) {
    const p = list[i]!;
    const y = p.y + centreY * p.scale;
    const d = Math.hypot(p.x - cam.x, y - cam.y, p.z - cam.z);
    if (d > limits[2]) continue;
    if (!inView(p.x, y, p.z, radius)) {
      if (!casts || Math.hypot(p.x - shadowFocus.x, p.z - shadowFocus.z) > shadowR + radius) continue;
      shadowOnly[i] = 1;
    }
    const l = d < limits[0] ? 0 : d < limits[1] ? 1 : 2;
    level[i] = Math.min(l, levels - 1);
  }
  return { level, shadowOnly };
}

export interface AssetFrame {
  category: string;
  sel: Selection;
  /** Triangles of one instance at each level (sum over its parts). */
  levelTris: number[];
  /** InstancedMeshes (parts) per level: geometry-level draw-call estimate per non-empty level. */
  levelParts: number[];
}

export interface CategoryTally {
  /** Instances drawn per LOD level (in view). */
  visible: number[];
  /** Off-screen instances drawn only for their shadow, per LOD level. */
  shadowOnly: number[];
  culled: number;
  /** Triangles submitted for the main pass, from the active level geometries. */
  triangles: number;
}

export interface FrameTally {
  byCategory: Record<string, CategoryTally>;
  total: number;
  visible: number;
  shadowOnly: number;
  culled: number;
  triangles: number;
  /** ESTIMATE: one instanced draw per non-empty (asset, level, part), main pass only, before three.js
   *  material splits / shadow passes. The real number is renderer.info.render.calls. */
  estimatedDrawCalls: number;
}

export function tallyFrame(assets: AssetFrame[]): FrameTally {
  const out: FrameTally = { byCategory: {}, total: 0, visible: 0, shadowOnly: 0, culled: 0, triangles: 0, estimatedDrawCalls: 0 };
  for (const a of assets) {
    const n = a.levelTris.length;
    const t = (out.byCategory[a.category] ??= { visible: [], shadowOnly: [], culled: 0, triangles: 0 });
    while (t.visible.length < n) t.visible.push(0), t.shadowOnly.push(0);
    const perLevel = new Array(n).fill(0);
    for (let i = 0; i < a.sel.level.length; i++) {
      const l = a.sel.level[i]!;
      out.total++;
      if (l < 0) {
        t.culled++;
        out.culled++;
        continue;
      }
      perLevel[l]++;
      if (a.sel.shadowOnly[i]) {
        t.shadowOnly[l]!++;
        out.shadowOnly++;
      } else {
        t.visible[l]!++;
        out.visible++;
      }
    }
    perLevel.forEach((c, l) => {
      if (!c) return;
      const tris = c * (a.levelTris[l] ?? 0);
      t.triangles += tris;
      out.triangles += tris;
      out.estimatedDrawCalls += a.levelParts[l] ?? 0;
    });
  }
  return out;
}
