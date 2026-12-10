// One displayed model: podium, contact shadow and the loaded scene inside a presentation wrapper.
// Only the wrapper is transformed (centring, ground alignment, optional comparison scale); the
// loaded scene keeps its own transforms.
import { Box3, Group, Vector3 } from 'three';
import type { LoadedAsset } from '../loaders/AssetLoader';
import { AnimationController } from './AnimationController';
import { CONTACT_LAYER, ContactShadow } from './ContactShadow';
import { disposeObject } from './dispose';
import { computePresentation, podiumFor, type PodiumSpec, type Presentation } from './framing';
import { Podium, type PodiumMaterials } from './Podium';

export interface ExhibitStats {
  meshes: number;
  triangles: number;
  skinned: boolean;
  size: Vector3;
}

export class Exhibit {
  /** Placed in the stage layout. */
  readonly root = new Group();
  /** Rotated by the turntable (podium, shadow and model turn together). */
  readonly turntable = new Group();
  readonly wrapper = new Group();
  readonly podium: Podium;
  readonly contact: ContactShadow;
  readonly presentation: Presentation;
  readonly stats: ExhibitStats;
  readonly animation: AnimationController | null;
  private contactDirty = true;

  /**
   * @param scale   presentation scale (comparison "normalised" mode); 1 = true size
   * @param podiumSpec  shared podium size for comparison rows; default fits this model
   */
  constructor(readonly asset: LoadedAsset, materials: PodiumMaterials, readonly label: string, scale = 1, podiumSpec?: PodiumSpec) {
    const model = asset.scene;
    let meshes = 0, triangles = 0, skinned = false;
    model.traverse((o) => {
      const m = o as { isMesh?: boolean; isSkinnedMesh?: boolean; geometry?: { index: { count: number } | null; attributes: { position?: { count: number } } }; castShadow: boolean; receiveShadow: boolean };
      if (!m.isMesh) return;
      meshes++;
      if (m.isSkinnedMesh) skinned = true;
      const g = m.geometry;
      if (g) triangles += (g.index ? g.index.count : (g.attributes.position?.count ?? 0)) / 3;
      m.castShadow = true;
      m.receiveShadow = true;
      o.layers.enable(CONTACT_LAYER);
    });

    model.updateMatrixWorld(true);
    // precise=true reads vertex positions (accounts for skinning bind pose and tight bounds).
    const box = new Box3().setFromObject(model, true);
    this.presentation = computePresentation(box);
    const size = this.presentation.size.clone();
    this.stats = { meshes, triangles: Math.round(triangles), skinned, size };

    const scaled = size.clone().multiplyScalar(scale);
    this.podium = new Podium(podiumSpec ?? podiumFor(scaled), materials);
    this.contact = new ContactShadow(this.podium.spec.width, this.podium.spec.depth, Math.max(scaled.y, 0.05) * 1.05);
    this.contact.group.position.y = this.podium.topY + 0.0015;

    this.wrapper.add(model);
    this.wrapper.scale.setScalar(scale);
    this.wrapper.position.copy(this.presentation.offset).multiplyScalar(scale);
    this.wrapper.position.y += this.podium.topY;
    this.wrapper.name = 'presentation-wrapper';

    this.turntable.add(this.podium.group, this.contact.group, this.wrapper);
    this.root.add(this.turntable);
    this.root.name = `exhibit:${label}`;
    this.animation = asset.animations.length > 0 ? new AnimationController(model, asset.animations) : null;
  }

  /** Footprint width of the podium along X (for comparison layout). */
  get width(): number {
    return this.podium.spec.width;
  }

  get height(): number {
    return this.podium.topY + this.stats.size.y * this.wrapper.scale.x;
  }

  markContactDirty() {
    this.contactDirty = true;
  }

  update(dt: number) {
    if (this.animation) {
      this.animation.update(dt);
      if (this.animation.playing) this.contactDirty = true;
    }
  }

  needsContactUpdate(): boolean {
    const d = this.contactDirty;
    this.contactDirty = false;
    return d;
  }

  worldBox(target = new Box3()): Box3 {
    this.root.updateMatrixWorld(true);
    return target.setFromObject(this.root);
  }

  /** Disposes the presentation (podium, shadow, mixer) but keeps the loaded model for reuse. */
  release(): LoadedAsset {
    this.animation?.dispose();
    this.podium.dispose();
    this.contact.dispose();
    this.asset.scene.removeFromParent();
    this.root.removeFromParent();
    return this.asset;
  }

  /** Disposes everything, including the model's GPU resources. */
  dispose() {
    this.release();
    disposeObject(this.asset.scene);
  }
}
