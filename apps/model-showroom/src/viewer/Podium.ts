// Architectural plinth: concrete block with a recessed shadow gap at the base and a thin brushed
// metal band at the top edge. Materials are shared and owned by PodiumMaterials; geometry is
// owned by each podium.
import { BoxGeometry, CanvasTexture, Group, Mesh, MeshStandardMaterial, RepeatWrapping, SRGBColorSpace, type BufferGeometry } from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { PodiumSpec } from './framing';

function concreteTexture(): CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  if (!g) return null;
  const img = g.createImageData(size, size);
  let seed = 1337;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < size * size; i++) {
    const v = 118 + (rnd() - 0.5) * 22 + (rnd() < 0.004 ? -40 : 0);
    img.data[i * 4] = v;
    img.data[i * 4 + 1] = v;
    img.data[i * 4 + 2] = v + 2;
    img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.colorSpace = SRGBColorSpace;
  return t;
}

export class PodiumMaterials {
  readonly concrete: MeshStandardMaterial;
  readonly recess = new MeshStandardMaterial({ color: 0x111113, roughness: 0.9, metalness: 0 });
  readonly metal = new MeshStandardMaterial({ color: 0xb4b0a8, roughness: 0.3, metalness: 1 });
  private readonly texture = concreteTexture();

  constructor() {
    this.concrete = new MeshStandardMaterial({ color: 0x8a8986, roughness: 0.8, metalness: 0, map: this.texture ?? null });
  }

  dispose() {
    this.concrete.dispose();
    this.recess.dispose();
    this.metal.dispose();
    this.texture?.dispose();
  }
}

export class Podium {
  readonly group = new Group();
  private readonly geometries: BufferGeometry[] = [];

  constructor(readonly spec: PodiumSpec, materials: PodiumMaterials) {
    const { width: w, depth: d, height: h } = spec;
    const gap = Math.min(h * 0.18, 0.08);
    const inset = Math.min(gap * 0.6, Math.min(w, d) * 0.04);
    const band = Math.max(h * 0.05, 0.004);
    const body = new RoundedBoxGeometry(w, h - gap, d, 2, Math.min(band * 0.8, (h - gap) * 0.2));
    const recess = new BoxGeometry(w - inset * 2, gap, d - inset * 2);
    const trim = new BoxGeometry(w + band * 0.3, band, d + band * 0.3);
    this.geometries.push(body, recess, trim);

    const bodyMesh = new Mesh(body, materials.concrete);
    bodyMesh.position.y = gap + (h - gap) / 2;
    const recessMesh = new Mesh(recess, materials.recess);
    recessMesh.position.y = gap / 2;
    const trimMesh = new Mesh(trim, materials.metal);
    trimMesh.position.y = h - band / 2 - band * 0.6;
    for (const m of [bodyMesh, recessMesh, trimMesh]) {
      m.castShadow = true;
      m.receiveShadow = true;
      this.group.add(m);
    }
    this.group.name = 'podium';
  }

  get topY(): number {
    return this.spec.height;
  }

  dispose() {
    this.geometries.forEach((g) => g.dispose());
    this.group.removeFromParent();
  }
}
