// Pure layout of one city block around a four-way intersection: two crossing streets, raised
// sidewalks with granite curbs, attached building rows on all four corners, street trees in pits,
// planter beds, street furniture and pedestrian lanes. Deterministic per seed.
import type { Kit } from './kits';
import { PROPS } from './kits';

export const ROAD_HALF = 6; // 4 lanes of 3 m
export const SIDEWALK = 5; // curb face to building line
export const LINE = ROAD_HALF + SIDEWALK; // building line distance from street axis
export const CURB_H = 0.15;
export const EXTENT = 125; // streets run from -EXTENT to +EXTENT

export interface Placement {
  id: string;
  x: number;
  y: number;
  z: number;
  rotY: number;
  scale: number;
  /** Optional per-instance tint (buildings: subtle facade variation). */
  tint?: [number, number, number];
}

export interface Rect {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}
export interface Circle {
  x: number;
  z: number;
  r: number;
}

export interface Lane {
  /** Walk segment for pedestrians. */
  a: [number, number];
  b: [number, number];
}

export interface Layout {
  placements: Placement[];
  rects: Rect[];
  circles: Circle[];
  pits: Array<{ x: number; z: number }>;
  beds: Rect[];
  lanes: Lane[];
  spawn: { x: number; z: number; rotY: number };
}

export function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * One street "arm side": a frontage that runs away from the intersection.
 * dir = unit vector along the arm (away from centre), n = unit vector from the building line toward the road.
 */
interface Side {
  dir: [number, number];
  n: [number, number];
  /** Rotation that turns local +Z (building front / lamp arm) toward the road. */
  faceRoad: number;
}

function sides(): Side[] {
  const out: Side[] = [];
  // Arms along X (east / west), each with a north (z<0) and south (z>0) side.
  for (const sx of [1, -1])
    for (const sz of [-1, 1]) out.push({ dir: [sx, 0], n: [0, -sz], faceRoad: sz < 0 ? 0 : Math.PI });
  // Arms along Z (south / north), each with an east (x>0) and west (x<0) side.
  for (const sz of [1, -1])
    for (const sx of [1, -1]) out.push({ dir: [0, sz], n: [-sx, 0], faceRoad: sx > 0 ? -Math.PI / 2 : Math.PI / 2 });
  return out;
}

/** Point at distance `along` from the centre on the arm, `off` from the street axis on this side. */
function at(s: Side, along: number, off: number): [number, number] {
  // The side lies at -n * off from the axis.
  return [s.dir[0] * along - s.n[0] * off, s.dir[1] * along - s.n[1] * off];
}

export function makeLayout(kit: Kit, seed = 7): Layout {
  const r = rng(seed);
  const pick = <T>(a: T[]): T => a[Math.floor(r() * a.length)]!;
  const placements: Placement[] = [];
  const rects: Rect[] = [];
  const circles: Circle[] = [];
  const pits: Array<{ x: number; z: number }> = [];
  const beds: Rect[] = [];
  const lanes: Lane[] = [];
  const maxDepth = Math.max(...kit.buildings.map((b) => b.depth + b.facade));
  const y = CURB_H;

  const all = sides();
  all.forEach((s, i) => {
    const alongX = s.dir[0] !== 0;
    // Corner building belongs to the X arms; Z arms start behind it.
    let along = alongX ? LINE : LINE + maxDepth + 1;
    let k = i;
    // --- buildings (attached row, NYC style) ---------------------------------------------------
    while (along < EXTENT - 4) {
      const b = kit.buildings[(k++ + (i % 2)) % kit.buildings.length]!;
      const w = b.width;
      if (along + w > EXTENT + 18) break;
      const mid = along + w / 2;
      const [cx, cz] = at(s, mid, LINE + b.facade);
      const t = 0.9 + r() * 0.12;
      placements.push({ id: b.id, x: cx, y, z: cz, rotY: s.faceRoad, scale: 1, tint: [t, t * (0.97 + r() * 0.04), t * (0.94 + r() * 0.06)] });
      const [ax, az] = at(s, along, LINE);
      const [bx, bz] = at(s, along + w, LINE + b.facade + b.depth);
      rects.push({ minX: Math.min(ax, bx), maxX: Math.max(ax, bx), minZ: Math.min(az, bz), maxZ: Math.max(az, bz) });
      along += w;
    }

    // --- street trees in pits, 1.3 m behind the curb -----------------------------------------
    const pitOff = ROAD_HALF + 1.3;
    for (let d = 15; d < EXTENT - 6; d += kit.treeSpacing + (r() - 0.5) * 1.5) {
      const [x, z] = at(s, d, pitOff);
      pits.push({ x, z });
      placements.push({ id: pick(kit.trees), x, y, z, rotY: r() * Math.PI * 2, scale: 0.85 + r() * 0.25 });
      circles.push({ x, z, r: 0.35 });
      // low planting in the pit around the trunk
      const nPlants = 1 + Math.floor(r() * 2);
      for (let p = 0; p < nPlants; p++) {
        const ang = r() * Math.PI * 2;
        const rad = 0.35 + r() * 0.25;
        placements.push({ id: pick(kit.pitPlants), x: x + Math.cos(ang) * rad, y: y - 0.02, z: z + Math.sin(ang) * rad, rotY: r() * 6.28, scale: 0.8 + r() * 0.4 });
      }
    }

    // --- lamps between trees, benches and bins ---------------------------------------------------
    for (let d = 19 + (i % 2) * 2; d < EXTENT - 8; d += 22) {
      const [x, z] = at(s, d, ROAD_HALF + 0.55);
      placements.push({ id: PROPS.lamp, x, y, z, rotY: s.faceRoad, scale: 1 });
      circles.push({ x, z, r: 0.2 });
    }
    for (let d = 26 + (i % 3) * 3; d < EXTENT - 10; d += 33) {
      const [x, z] = at(s, d, ROAD_HALF + 2.6);
      placements.push({ id: PROPS.bench, x, y, z, rotY: s.faceRoad, scale: 1 });
      circles.push({ x, z, r: 0.9 });
      const [bx, bz] = at(s, d + 1.8, ROAD_HALF + 2.6);
      placements.push({ id: PROPS.bin, x: bx, y, z: bz, rotY: s.faceRoad, scale: 1 });
      circles.push({ x: bx, z: bz, r: 0.3 });
    }
    // bollards at the corner, along the curb
    for (let d = ROAD_HALF + 0.6; d < LINE - 0.5; d += 1.4) {
      const [x, z] = at(s, d, ROAD_HALF + 0.35);
      placements.push({ id: PROPS.bollard, x, y, z, rotY: 0, scale: 1 });
    }

    // --- planter beds against the facade (every other building gap) -----------------------------
    for (let d = (alongX ? LINE : LINE + maxDepth + 1) + 3; d < EXTENT - 8; d += 14 + r() * 6) {
      if (r() < 0.35) continue;
      const len = 3 + r() * 2.5;
      const [ax, az] = at(s, d, LINE - 0.15);
      const [bx, bz] = at(s, d + len, LINE - 0.95);
      const bed = { minX: Math.min(ax, bx), maxX: Math.max(ax, bx), minZ: Math.min(az, bz), maxZ: Math.max(az, bz) };
      beds.push(bed);
      rects.push(bed);
      const n = Math.max(3, Math.round(len * 1.6));
      for (let p = 0; p < n; p++) {
        const t = (p + 0.5) / n;
        const [px, pz] = at(s, d + t * len, LINE - 0.55 + (r() - 0.5) * 0.25);
        placements.push({ id: pick(kit.bedPlants), x: px, y: y + 0.45, z: pz, rotY: r() * 6.28, scale: 0.75 + r() * 0.35 });
      }
      if (kit.accents.length) {
        const [px, pz] = at(s, d + len / 2, LINE - 0.55);
        placements.push({ id: pick(kit.accents), x: px, y: y + 0.45, z: pz, rotY: r() * 6.28, scale: 0.9 + r() * 0.3 });
      }
    }

    // --- pedestrian lane (between tree pits and buildings) ----------------------------------------
    const laneOff = ROAD_HALF + 3.5;
    lanes.push({ a: at(s, LINE + 1, laneOff), b: at(s, EXTENT - 12, laneOff) });
  });

  return { placements, rects, circles, pits, beds, lanes, spawn: { x: 9.4, z: 16, rotY: Math.PI } };
}

/** Ground height: sidewalks (outside both carriageways) are raised by the curb. */
export function groundY(x: number, z: number): number {
  return Math.abs(x) > ROAD_HALF && Math.abs(z) > ROAD_HALF ? CURB_H : 0;
}
