// Builds the district into a three.js Group: textured ground (material library sets baked by
// tools/district/bake_ground.py), markings, curbs, pits and beds, plus instanced factory GLBs.
import {
  BufferGeometry,
  CanvasTexture,
  Color,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  Quaternion,
  RepeatWrapping,
  SRGBColorSpace,
  Texture,
  TextureLoader,
  Vector3,
  type Material,
  type WebGLRenderer,
} from 'three';
import type { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { Kit } from './kits';
import { CURB_H, EXTENT, LINE, ROAD_HALF, type Layout, type Placement, type Rect } from './layout';

const FAR = EXTENT + 60;

// ------------------------------------------------------------------------------- geometry helper
class Quads {
  pos: number[] = [];
  nor: number[] = [];
  uv: number[] = [];
  idx: number[] = [];
  /** Quad from 4 corners (counter-clockwise seen from the normal side); UVs from world coords / tile. */
  add(p: Array<[number, number, number]>, n: [number, number, number], tile: number, uvMode: 'xz' | 'side' = 'xz') {
    const base = this.pos.length / 3;
    // Fix the winding so the face's front side matches n.
    const [a, b, c] = [p[0]!, p[1]!, p[2]!];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const cx = u[1]! * w[2]! - u[2]! * w[1]!;
    const cy = u[2]! * w[0]! - u[0]! * w[2]!;
    const cz = u[0]! * w[1]! - u[1]! * w[0]!;
    if (cx * n[0] + cy * n[1] + cz * n[2] < 0) p = [p[0]!, p[3]!, p[2]!, p[1]!];
    for (const v of p) {
      this.pos.push(...v);
      this.nor.push(...n);
      if (uvMode === 'xz') this.uv.push(v[0] / tile, -v[2] / tile);
      else this.uv.push((Math.abs(n[0]) > 0.5 ? v[2] : v[0]) / tile, v[1] / tile);
    }
    this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  /** Horizontal rectangle at height y, facing up. */
  flat(r: Rect, y: number, tile: number) {
    this.add(
      [
        [r.minX, y, r.maxZ],
        [r.maxX, y, r.maxZ],
        [r.maxX, y, r.minZ],
        [r.minX, y, r.minZ],
      ],
      [0, 1, 0],
      tile,
    );
  }
  geometry(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.idx);
    return g;
  }
}

// ------------------------------------------------------------------------------- materials
interface GroundSet {
  size_m: number;
}
async function groundMaterial(
  renderer: WebGLRenderer,
  base: string,
  name: string,
  opts: { color?: number; normalScale?: number; envIntensity?: number } = {},
): Promise<{ mat: MeshStandardMaterial; tile: number }> {
  const meta = (await (await fetch(base + 'ground.json')).json()) as Record<string, GroundSet>;
  const tl = new TextureLoader();
  const aniso = renderer.capabilities.getMaxAnisotropy();
  const load = async (k: string, srgb: boolean) => {
    const t: Texture = await tl.loadAsync(`${base}${name}_${k}.png`);
    t.wrapS = t.wrapT = RepeatWrapping;
    t.anisotropy = Math.min(aniso, 8);
    if (srgb) t.colorSpace = SRGBColorSpace;
    return t;
  };
  const [map, orm, normal] = await Promise.all([load('base', true), load('orm', false), load('normal', false)]);
  const mat = new MeshStandardMaterial({ map, roughnessMap: orm, metalnessMap: orm, aoMap: orm, normalMap: normal, roughness: 1, metalness: 1 });
  mat.normalScale.setScalar(opts.normalScale ?? 1);
  if (opts.color !== undefined) mat.color.setHex(opts.color);
  mat.envMapIntensity = opts.envIntensity ?? 0.6;
  mat.name = `ground_${name}`;
  return { mat, tile: meta[name]?.size_m ?? 2 };
}

/** Small noise texture for soil / mulch (no third-party data). */
function soilTexture(): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#3b2c20';
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 9000; i++) {
    const v = Math.random();
    g.fillStyle = v < 0.5 ? `rgba(20,14,9,${0.5 * Math.random()})` : v < 0.85 ? `rgba(92,70,48,${0.6 * Math.random()})` : `rgba(120,104,80,${0.7 * Math.random()})`;
    const s = 1 + Math.random() * 3;
    g.fillRect(Math.random() * 256, Math.random() * 256, s, s * (0.4 + Math.random()));
  }
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.colorSpace = SRGBColorSpace;
  return t;
}

// ------------------------------------------------------------------------------- ground
export async function buildGround(renderer: WebGLRenderer, kit: Kit, layout: Layout, groundBase: string): Promise<Group> {
  const root = new Group();
  root.name = 'ground';
  const [asphalt, walk, curb] = await Promise.all([
    groundMaterial(renderer, groundBase, 'asphalt', { normalScale: 0.8, envIntensity: 0.3, color: 0xc8c4bf }),
    groundMaterial(renderer, groundBase, kit.sidewalk, { envIntensity: 0.35, color: 0xdccab2 }),
    groundMaterial(renderer, groundBase, 'curb', { envIntensity: 0.4 }),
  ]);

  // Carriageway: one plane under everything.
  const road = new Quads();
  road.flat({ minX: -FAR, maxX: FAR, minZ: -FAR, maxZ: FAR }, 0, asphalt.tile);
  const roadMesh = new Mesh(road.geometry(), asphalt.mat);
  roadMesh.receiveShadow = true;
  root.add(roadMesh);

  // Four raised sidewalk quadrants with granite curbs on the two road edges.
  const top = new Quads();
  const kerb = new Quads();
  const CW = 0.3; // curb top width
  for (const sx of [1, -1])
    for (const sz of [1, -1]) {
      const x0 = sx * ROAD_HALF;
      const z0 = sz * ROAD_HALF;
      const x1 = sx * FAR;
      const z1 = sz * FAR;
      const r = (ax: number, bx: number, az: number, bz: number): Rect => ({ minX: Math.min(ax, bx), maxX: Math.max(ax, bx), minZ: Math.min(az, bz), maxZ: Math.max(az, bz) });
      top.flat(r(x0 + sx * CW, x1, z0 + sz * CW, z1), CURB_H, walk.tile);
      // curb tops (L shape)
      kerb.flat(r(x0, x1, z0, z0 + sz * CW), CURB_H, curb.tile);
      kerb.flat(r(x0, x0 + sx * CW, z0 + sz * CW, z1), CURB_H, curb.tile);
      // curb faces toward the road
      const fz: [number, number, number] = [0, 0, -sz];
      const zA = Math.min(x0, x1);
      const zB = Math.max(x0, x1);
      const faceZ: Array<[number, number, number]> =
        sz > 0
          ? [[zA, 0, z0], [zB, 0, z0], [zB, CURB_H, z0], [zA, CURB_H, z0]]
          : [[zB, 0, z0], [zA, 0, z0], [zA, CURB_H, z0], [zB, CURB_H, z0]];
      kerb.add(faceZ, fz, curb.tile, 'side');
      const xA = Math.min(z0, z1);
      const xB = Math.max(z0, z1);
      const faceX: Array<[number, number, number]> =
        sx > 0
          ? [[x0, 0, xB], [x0, 0, xA], [x0, CURB_H, xA], [x0, CURB_H, xB]]
          : [[x0, 0, xA], [x0, 0, xB], [x0, CURB_H, xB], [x0, CURB_H, xA]];
      kerb.add(faceX, [-sx, 0, 0], curb.tile, 'side');
    }
  const topMesh = new Mesh(top.geometry(), walk.mat);
  topMesh.receiveShadow = true;
  topMesh.renderOrder = 1;
  const kerbMesh = new Mesh(kerb.geometry(), curb.mat);
  kerbMesh.receiveShadow = true;
  root.add(topMesh, kerbMesh);

  // Road markings: centre double yellow, dashed lane lines, stop lines, ladder crosswalks.
  const white = new Quads();
  const yellow = new Quads();
  const Y = 0.006;
  const box = (q: Quads, cx: number, cz: number, hx: number, hz: number) => q.flat({ minX: cx - hx, maxX: cx + hx, minZ: cz - hz, maxZ: cz + hz }, Y, 1);
  const XW = LINE + 0.5; // crosswalk ends at the building line
  for (const s of [1, -1]) {
    for (const axis of ['x', 'z'] as const) {
      const put = (q: Quads, along: number, across: number, hAlong: number, hAcross: number) =>
        axis === 'x' ? box(q, along, across, hAlong, hAcross) : box(q, across, along, hAcross, hAlong);
      const start = XW + 2.2;
      const len = FAR - start;
      // double yellow
      put(yellow, s * (start + len / 2), 0.12, len / 2, 0.06);
      put(yellow, s * (start + len / 2), -0.12, len / 2, 0.06);
      // dashed lane lines (3 m dash, 9 m gap)
      for (let d = start + 1; d < FAR; d += 12) {
        put(white, s * (d + 1.5), 3, 1.5, 0.06);
        put(white, s * (d + 1.5), -3, 1.5, 0.06);
      }
      // stop line on the approaching lanes
      put(white, s * (start - 0.6), s * (axis === 'x' ? -3 : 3), 0.2, 3);
      // ladder crosswalk across the arm
      for (let a = -ROAD_HALF + 0.5; a < ROAD_HALF; a += 1.2) put(white, s * (LINE - 1.5), a + 0.3, 1.5, 0.3);
    }
  }
  const markMat = (c: number) => {
    const m = new MeshStandardMaterial({ color: c, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, envMapIntensity: 0.5 });
    return m;
  };
  const wm = new Mesh(white.geometry(), markMat(0xcfcac0));
  const ym = new Mesh(yellow.geometry(), markMat(0xc99a2e));
  wm.receiveShadow = ym.receiveShadow = true;
  root.add(wm, ym);

  // Tree pits (mulch) and planter beds (granite walls + soil).
  const soilMat = new MeshStandardMaterial({ map: soilTexture(), roughness: 0.95, envMapIntensity: 0.4 });
  const soil = new Quads();
  for (const p of layout.pits) soil.flat({ minX: p.x - 0.7, maxX: p.x + 0.7, minZ: p.z - 0.7, maxZ: p.z + 0.7 }, CURB_H + 0.004, 1.2);
  const H = 0.45;
  const wall = new Quads();
  for (const b of layout.beds) {
    soil.flat({ minX: b.minX + 0.08, maxX: b.maxX - 0.08, minZ: b.minZ + 0.08, maxZ: b.maxZ - 0.08 }, CURB_H + H - 0.04, 1.2);
    const y0 = CURB_H;
    const y1 = CURB_H + H;
    wall.flat({ minX: b.minX, maxX: b.maxX, minZ: b.minZ, maxZ: b.minZ + 0.08 }, y1, curb.tile);
    wall.flat({ minX: b.minX, maxX: b.maxX, minZ: b.maxZ - 0.08, maxZ: b.maxZ }, y1, curb.tile);
    wall.flat({ minX: b.minX, maxX: b.minX + 0.08, minZ: b.minZ, maxZ: b.maxZ }, y1, curb.tile);
    wall.flat({ minX: b.maxX - 0.08, maxX: b.maxX, minZ: b.minZ, maxZ: b.maxZ }, y1, curb.tile);
    wall.add([[b.minX, y0, b.maxZ], [b.maxX, y0, b.maxZ], [b.maxX, y1, b.maxZ], [b.minX, y1, b.maxZ]], [0, 0, 1], curb.tile, 'side');
    wall.add([[b.maxX, y0, b.minZ], [b.minX, y0, b.minZ], [b.minX, y1, b.minZ], [b.maxX, y1, b.minZ]], [0, 0, -1], curb.tile, 'side');
    wall.add([[b.maxX, y0, b.maxZ], [b.maxX, y0, b.minZ], [b.maxX, y1, b.minZ], [b.maxX, y1, b.maxZ]], [1, 0, 0], curb.tile, 'side');
    wall.add([[b.minX, y0, b.minZ], [b.minX, y0, b.maxZ], [b.minX, y1, b.maxZ], [b.minX, y1, b.minZ]], [-1, 0, 0], curb.tile, 'side');
  }
  const soilMesh = new Mesh(soil.geometry(), soilMat);
  soilMesh.receiveShadow = true;
  const wallMesh = new Mesh(wall.geometry(), curb.mat);
  wallMesh.receiveShadow = wallMesh.castShadow = true;
  root.add(soilMesh, wallMesh);
  return root;
}

// ------------------------------------------------------------------------------- instanced GLBs
interface Part {
  geometry: BufferGeometry;
  material: Material;
  local: Matrix4;
}

const TINTABLE = /brick|limestone_panel|lime_render|travertine|stucco/i;

export interface InstanceStats {
  assets: number;
  missing: string[];
  instances: number;
  drawCalls: number;
  triangles: number;
}

export async function buildInstances(loader: GLTFLoader, assetBase: string, placements: Placement[], onProgress?: (done: number, total: number) => void): Promise<{ group: Group; stats: InstanceStats }> {
  const group = new Group();
  group.name = 'instances';
  const byId = new Map<string, Placement[]>();
  for (const p of placements) {
    const l = byId.get(p.id);
    if (l) l.push(p);
    else byId.set(p.id, [p]);
  }
  const stats: InstanceStats = { assets: 0, missing: [], instances: 0, drawCalls: 0, triangles: 0 };
  let done = 0;
  const m = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const tmp = new Matrix4();
  const col = new Color();
  await Promise.all(
    [...byId.entries()].map(async ([id, list]) => {
      let scene: Object3D;
      try {
        scene = (await loader.loadAsync(`${assetBase}${id}.glb`)).scene;
      } catch {
        stats.missing.push(id);
        onProgress?.(++done, byId.size);
        return;
      }
      stats.assets++;
      scene.updateMatrixWorld(true);
      const parts: Part[] = [];
      scene.traverse((o) => {
        const mesh = o as Mesh;
        if (!mesh.isMesh) return;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        if (mats.length > 1) {
          // multi-material: split by groups
          for (const gr of mesh.geometry.groups) {
            const g = mesh.geometry.clone();
            g.clearGroups();
            g.setIndex(mesh.geometry.index ? [...mesh.geometry.index.array.slice(gr.start, gr.start + gr.count)] : null);
            parts.push({ geometry: g, material: mats[gr.materialIndex ?? 0]!, local: mesh.matrixWorld.clone() });
          }
        } else parts.push({ geometry: mesh.geometry, material: mats[0]!, local: mesh.matrixWorld.clone() });
      });
      const isBuilding = id.startsWith('bld.');
      const isTree = id.startsWith('veg.tree.');
      const isPlant = id.startsWith('veg.plant.');
      for (const part of parts) {
        const mat = part.material as MeshStandardMaterial;
        if (mat.vertexColors && isPlant) mat.vertexColors = false; // Megascans vertex colours read red in three.js
        const inst = new InstancedMesh(part.geometry, mat, list.length);
        const tint = isBuilding && TINTABLE.test(mat.name);
        list.forEach((p, i) => {
          q.setFromAxisAngle(up, p.rotY);
          m.compose(new Vector3(p.x, p.y, p.z), q, new Vector3(p.scale, p.scale, p.scale));
          tmp.multiplyMatrices(m, part.local);
          inst.setMatrixAt(i, tmp);
          if (tint) inst.setColorAt(i, col.setRGB(...(p.tint ?? [1, 1, 1])));
        });
        inst.instanceMatrix.needsUpdate = true;
        inst.castShadow = isBuilding || isTree || id.startsWith('prop.');
        inst.receiveShadow = true;
        inst.name = `${id}:${mat.name}`;
        inst.computeBoundingSphere();
        group.add(inst);
        stats.drawCalls++;
        const tris = (part.geometry.index ? part.geometry.index.count : part.geometry.attributes.position!.count) / 3;
        stats.triangles += tris * list.length;
      }
      stats.instances += list.length;
      onProgress?.(++done, byId.size);
    }),
  );
  return { group, stats };
}
