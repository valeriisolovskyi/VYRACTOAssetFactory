import { Box3, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { computePresentation, fitDistance, frameBox, layoutRow, normalisedScale, podiumFor } from '../src/viewer/framing';

describe('computePresentation', () => {
  it('centres an off-pivot model on X/Z and puts its base on the ground', () => {
    // Model authored with its pivot far from the geometry and partly below y=0.
    const box = new Box3(new Vector3(10, -2, 4), new Vector3(14, 3, 6));
    const p = computePresentation(box);
    expect(p.offset.toArray()).toEqual([-12, 2, -5]);
    const moved = box.clone().translate(p.offset);
    expect(moved.min.y).toBe(0);
    expect(moved.getCenter(new Vector3()).x).toBe(0);
    expect(moved.getCenter(new Vector3()).z).toBe(0);
    expect(p.size.toArray()).toEqual([4, 5, 2]);
  });

  it('leaves a factory-conformant model (base-centre pivot) in place', () => {
    const p = computePresentation(new Box3(new Vector3(-1, 0, -0.3), new Vector3(1, 0.9, 0.3)));
    expect(p.offset.length()).toBeCloseTo(0);
  });

  it('handles empty scenes', () => {
    expect(computePresentation(new Box3()).empty).toBe(true);
  });
});

describe('camera framing', () => {
  it('fits a bounding sphere inside the narrower field of view', () => {
    const r = 5;
    const d = fitDistance(r, 35, 1.6, 1);
    expect(Math.sin((35 * Math.PI) / 360) * d).toBeCloseTo(r);
    // Portrait viewport: horizontal FOV is narrower, so the camera moves back.
    expect(fitDistance(r, 35, 0.6)).toBeGreaterThan(fitDistance(r, 35, 1.6));
  });

  it('scales distance with model size and aims at the box centre', () => {
    const small = frameBox(new Box3(new Vector3(-0.3, 0, -0.3), new Vector3(0.3, 0.9, 0.3)), 35, 1.5);
    const big = frameBox(new Box3(new Vector3(-10, 0, -8), new Vector3(10, 15, 8)), 35, 1.5);
    expect(big.distance / small.distance).toBeGreaterThan(20);
    expect(small.target.toArray()).toEqual([0, 0.45, 0]);
    expect(small.position.distanceTo(small.target)).toBeCloseTo(small.distance);
    expect(small.near).toBeLessThan(small.distance);
  });
});

describe('podium and comparison layout', () => {
  it('sizes the podium to the footprint with a margin', () => {
    const s = podiumFor(new Vector3(2, 0.9, 0.58));
    expect(s.width).toBeGreaterThan(2);
    expect(s.depth).toBeGreaterThan(0.58);
    expect(s.height).toBeGreaterThanOrEqual(0.05);
    const b = podiumFor(new Vector3(20, 15, 16));
    expect(b.width).toBe(b.depth); // near-square footprint gets a square plinth
    expect(b.height).toBeLessThanOrEqual(0.9);
  });

  it('places items in a centred row without overlap', () => {
    const xs = layoutRow([2, 4, 1], 0.5);
    expect(xs[0]! + 1 + 0.5).toBeCloseTo(xs[1]! - 2);
    expect(xs[1]! + 2 + 0.5).toBeCloseTo(xs[2]! - 0.5);
    expect((xs[0]! - 1 + xs[2]! + 0.5) / 2).toBeCloseTo(0);
    expect(layoutRow([3], 1)).toEqual([0]);
  });

  it('normalises models to the same presentation height', () => {
    expect(normalisedScale(new Vector3(0.5, 1.8, 0.4), 2)).toBeCloseTo(2 / 1.8);
    expect(normalisedScale(new Vector3(20, 15, 16), 2)).toBeCloseTo(2 / 15);
    expect(normalisedScale(new Vector3(0, 0, 0), 2)).toBe(1);
  });
});
