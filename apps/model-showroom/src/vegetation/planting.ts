// Instanced vegetation with distance LODs and per-instance frustum culling.
//
// One InstancedMesh per (asset, LOD, primitive), the way the City Engine draws props. Every frame
// each plant is tested against the camera frustum (bounding sphere, widened so plants just
// outside the view still cast their shadows into it) and assigned to a LOD bucket by distance.
// Buckets are rewritten in place; the draw call count per kind stays at LODs x primitives no
// matter how many plants there are.
import {
  Box3,
  Frustum,
  InstancedMesh,
  Matrix4,
  Mesh,
  Object3D,
  Quaternion,
  Sphere,
  Vector3,
  type Camera,
  type Material,
  type MeshStandardMaterial,
} from 'three';
import type { LoadedAsset } from '../loaders/AssetLoader';
import { isFoliage, makeVegetationMaterial, type WindProfile } from './wind';

export interface KindSpec {
  id: string;
  /** Loaded LOD GLBs, LOD0 first. */
  lods: LoadedAsset[];
  /** Distance (m) at which LOD n starts; switchM[0] = 0. */
  switchM: number[];
  /** Beyond this distance the plant is not drawn. */
  cullM: number;
  wind: { bend: number; flutter: number };
}

interface Part {
  mesh: InstancedMesh;
  local: Matrix4;
}

export interface Plant {
  position: Vector3;
  yaw: number;
  scale: number;
}

const _m = new Matrix4();
const _q = new Quaternion();
const _s = new Vector3();
const _sphere = new Sphere();
const _frustum = new Frustum();
const _pv = new Matrix4();
const UP = new Vector3(0, 1, 0);

export class VegetationKind {
  readonly root = new Object3D();
  readonly plants: Plant[] = [];
  readonly height: number;
  readonly radius: number;
  private readonly lodParts: Part[][] = [];
  private readonly plantMatrices: Matrix4[] = [];
  forceLod: number | null = null;
  /** Instances drawn per LOD in the last update. */
  readonly lastCounts: number[];

  constructor(readonly spec: KindSpec, capacity: number) {
    this.root.name = `veg:${spec.id}`;
    const box = new Box3().setFromObject(spec.lods[0]!.scene);
    const size = box.getSize(new Vector3());
    this.height = Math.max(size.y, 0.05);
    this.radius = Math.max(size.x, size.z, size.y) * 0.6;
    const profile: WindProfile = {
      // gentle breeze: ~0.6 % of the height at the top for trees, more for soft plants
      bendTopM: spec.wind.bend * (0.006 * this.height + 0.025),
      flutterM: spec.wind.flutter * 0.012,
      heightM: this.height,
    };
    spec.lods.forEach((lod, li) => {
      const parts: Part[] = [];
      lod.scene.updateMatrixWorld(true);
      lod.scene.traverse((o) => {
        const src = o as Mesh;
        if (!src.isMesh) return;
        const local = src.matrixWorld.clone();
        for (const mat of Array.isArray(src.material) ? src.material : [src.material]) {
          const m = mat as MeshStandardMaterial;
          const foliage = isFoliage(m);
          if (foliage) {
            m.envMapIntensity = 0.75; // less sky sheen on leaves (plastic look)
          }
          const depth = makeVegetationMaterial(m, { profile, foliage, local });
          const im = new InstancedMesh(src.geometry, m, capacity);
          im.name = `${spec.id}#lod${li}:${m.name}`;
          im.castShadow = true;
          im.receiveShadow = true;
          im.customDepthMaterial = depth;
          im.frustumCulled = false; // culled per instance below
          im.count = 0;
          parts.push({ mesh: im, local });
          this.root.add(im);
        }
      });
      this.lodParts.push(parts);
    });
    this.lastCounts = spec.lods.map(() => 0);
  }

  get lodCount(): number {
    return this.lodParts.length;
  }

  add(p: Plant) {
    this.plants.push(p);
    _q.setFromAxisAngle(UP, p.yaw);
    this.plantMatrices.push(new Matrix4().compose(p.position, _q, _s.setScalar(p.scale)));
  }

  clear() {
    this.plants.length = 0;
    this.plantMatrices.length = 0;
  }

  /** Re-buckets every plant for this camera. Returns instances drawn. */
  update(camera: Camera, cullEnabled = true): number {
    _pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_pv);
    const counts = this.lastCounts.fill(0);
    const camPos = (camera as Camera & { position: Vector3 }).getWorldPosition(new Vector3());
    for (let i = 0; i < this.plants.length; i++) {
      const p = this.plants[i]!;
      _sphere.center.copy(p.position).addScaledVector(UP, this.height * p.scale * 0.5);
      _sphere.radius = this.radius * p.scale + 2; // margin: shadows of plants just off-screen
      if (cullEnabled && !_frustum.intersectsSphere(_sphere)) continue;
      const d = _sphere.center.distanceTo(camPos);
      if (cullEnabled && d > this.spec.cullM) continue;
      let lod = 0;
      if (this.forceLod !== null) lod = Math.min(this.forceLod, this.lodParts.length - 1);
      else for (let l = 1; l < this.lodParts.length; l++) if (d >= (this.spec.switchM[l] ?? Infinity)) lod = l;
      const slot = counts[lod]!++;
      const pm = this.plantMatrices[i]!;
      for (const part of this.lodParts[lod]!) {
        _m.multiplyMatrices(pm, part.local);
        part.mesh.setMatrixAt(slot, _m);
      }
    }
    this.lodParts.forEach((parts, l) => {
      for (const part of parts) {
        part.mesh.count = counts[l]!;
        part.mesh.instanceMatrix.needsUpdate = true;
      }
    });
    return counts.reduce((a, b) => a + b, 0);
  }

  materials(): Material[] {
    return this.lodParts.flatMap((ps) => ps.map((p) => p.mesh.material as Material));
  }

  meshes(): InstancedMesh[] {
    return this.lodParts.flat().map((p) => p.mesh);
  }

  dispose() {
    for (const p of this.lodParts.flat()) {
      p.mesh.dispose();
      p.mesh.customDepthMaterial?.dispose();
    }
    this.root.removeFromParent();
  }
}
