// Presentation maths. Pure functions on three.js math types so they can be unit tested without
// WebGL. They describe transforms applied to a wrapper Group in the viewer; the loaded model's own
// transforms are never changed.
import { Box3, MathUtils, Vector3 } from 'three';

export interface Presentation {
  /** Translation for the wrapper so the model's bounding box sits centred on X/Z with its base at y=0. */
  offset: Vector3;
  size: Vector3;
  /** Distance from the model's original pivot to the bounding-box base centre (diagnostic). */
  pivotOffset: number;
  empty: boolean;
}

export function computePresentation(box: Box3): Presentation {
  if (box.isEmpty()) return { offset: new Vector3(), size: new Vector3(), pivotOffset: 0, empty: true };
  const centre = box.getCenter(new Vector3());
  const size = box.getSize(new Vector3());
  const offset = new Vector3(-centre.x, -box.min.y, -centre.z);
  return { offset, size, pivotOffset: offset.length(), empty: false };
}

export interface PodiumSpec {
  width: number;
  depth: number;
  height: number;
  /** Rim around the model footprint. */
  margin: number;
}

/** Podium proportional to the model footprint, with limits so small props and buildings both read well. */
export function podiumFor(size: Vector3): PodiumSpec {
  const footprint = Math.max(size.x, size.z, 0.05);
  const margin = MathUtils.clamp(footprint * 0.14, 0.08, 4);
  const height = MathUtils.clamp(Math.max(footprint, size.y) * 0.06, 0.05, 0.9);
  // Square-ish plinth unless the footprint is strongly elongated (benches, street sections).
  const w = size.x + margin * 2;
  const d = size.z + margin * 2;
  const ratio = Math.max(w, d) / Math.max(Math.min(w, d), 1e-6);
  if (ratio < 1.6) {
    const s = Math.max(w, d);
    return { width: s, depth: s, height, margin };
  }
  return { width: w, depth: d, height, margin };
}

export interface CameraFrame {
  position: Vector3;
  target: Vector3;
  distance: number;
  near: number;
  far: number;
}

/**
 * Distance at which a bounding sphere fits the view for a perspective camera, taking the narrower
 * of the vertical and horizontal field of view.
 */
export function fitDistance(radius: number, fovDeg: number, aspect: number, padding = 1.15): number {
  const vFov = MathUtils.degToRad(fovDeg);
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);
  const fov = Math.min(vFov, hFov);
  return (Math.max(radius, 1e-3) * padding) / Math.sin(fov / 2);
}

/** Camera placement looking at the box from `direction` (front three-quarter view by default). */
export function frameBox(box: Box3, fovDeg: number, aspect: number, direction = new Vector3(-0.6, 0.38, 1)): CameraFrame {
  const target = box.getCenter(new Vector3());
  const radius = box.isEmpty() ? 1 : box.getSize(new Vector3()).length() / 2;
  const distance = fitDistance(radius, fovDeg, aspect);
  const position = target.clone().addScaledVector(direction.clone().normalize(), distance);
  return { position, target, distance, near: Math.max(distance / 200, 0.005), far: distance * 40 + radius * 10 };
}

/**
 * Frontal framing for a row of exhibits (comparison): fits the box's width and height to the
 * horizontal and vertical field of view from a slightly raised viewpoint on +Z.
 */
export function frameBoxFront(box: Box3, fovDeg: number, aspect: number, padding = 1.12, elevation = 0.32): CameraFrame {
  const size = box.getSize(new Vector3());
  const target = box.getCenter(new Vector3());
  const vHalf = MathUtils.degToRad(fovDeg) / 2;
  const hHalf = Math.atan(Math.tan(vHalf) * aspect);
  const byHeight = size.y / 2 / Math.tan(vHalf);
  const byWidth = size.x / 2 / Math.tan(hHalf);
  const distance = Math.max(byHeight, byWidth, 0.5) * padding + size.z / 2;
  const dir = new Vector3(0, elevation, 1).normalize();
  const position = target.clone().addScaledVector(dir, distance);
  const radius = size.length() / 2;
  return { position, target, distance, near: Math.max(distance / 200, 0.005), far: distance * 40 + radius * 10 };
}

/** Uniform scale that brings a model to a target height (comparison "normalised" mode). */
export function normalisedScale(size: Vector3, targetHeight: number): number {
  const ref = Math.max(size.y, size.x * 0.5, size.z * 0.5);
  return ref > 0 ? targetHeight / ref : 1;
}

/** X positions for items of the given widths placed in a centred row with a gap between them. */
export function layoutRow(widths: readonly number[], gap: number): number[] {
  const total = widths.reduce((s, w) => s + w, 0) + gap * Math.max(widths.length - 1, 0);
  let x = -total / 2;
  return widths.map((w) => {
    const centre = x + w / 2;
    x += w + gap;
    return centre;
  });
}
