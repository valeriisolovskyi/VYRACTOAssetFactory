// Releases GPU resources owned by a loaded model. Materials and textures can be shared between
// meshes, so each is disposed once.
import type { Material, Object3D, Texture } from 'three';

export interface DisposeCounts {
  geometries: number;
  materials: number;
  textures: number;
  skeletons: number;
}

export function materialTextures(material: Material): Texture[] {
  const out: Texture[] = [];
  for (const value of Object.values(material as unknown as Record<string, unknown>)) {
    if (value && typeof value === 'object' && (value as Texture).isTexture) out.push(value as Texture);
  }
  return out;
}

export function disposeObject(root: Object3D): DisposeCounts {
  const geometries = new Set<{ dispose(): void }>();
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  const skeletons = new Set<{ dispose(): void }>();
  root.traverse((o) => {
    const mesh = o as Object3D & {
      geometry?: { dispose(): void };
      material?: Material | Material[];
      skeleton?: { dispose(): void };
    };
    if (mesh.geometry) geometries.add(mesh.geometry);
    if (mesh.material) for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) materials.add(m);
    if (mesh.skeleton) skeletons.add(mesh.skeleton);
  });
  for (const m of materials) for (const t of materialTextures(m)) textures.add(t);
  geometries.forEach((g) => g.dispose());
  textures.forEach((t) => t.dispose());
  materials.forEach((m) => m.dispose());
  skeletons.forEach((s) => s.dispose());
  root.removeFromParent();
  return { geometries: geometries.size, materials: materials.size, textures: textures.size, skeletons: skeletons.size };
}
