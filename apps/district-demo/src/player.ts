// Third-person walk controller for the editor avatar, plus simple lane-walking pedestrians.
import { PerspectiveCamera, Vector3 } from 'three';
import type { Avatar } from '../../avatar-editor/src/runtime/Avatar';
import { EXTENT, groundY, type Circle, type Lane, type Rect } from './layout';

const WALK = 1.45; // m/s
const RUN = 4.2;
const RADIUS = 0.32;
const LIMIT = EXTENT + 30;

export interface Colliders {
  rects: Rect[];
  circles: Circle[];
}

/** Pushes a circle at (x, z) out of the colliders; returns the corrected position. */
export function resolve(x: number, z: number, c: Colliders, r = RADIUS): [number, number] {
  for (const b of c.rects) {
    const nx = Math.max(b.minX, Math.min(x, b.maxX));
    const nz = Math.max(b.minZ, Math.min(z, b.maxZ));
    const dx = x - nx;
    const dz = z - nz;
    const d2 = dx * dx + dz * dz;
    if (d2 >= r * r) continue;
    if (d2 > 1e-8) {
      const d = Math.sqrt(d2);
      x = nx + (dx / d) * r;
      z = nz + (dz / d) * r;
    } else {
      // centre inside: leave by the nearest edge
      const opts: Array<[number, number, number]> = [
        [x - b.minX, b.minX - r, z],
        [b.maxX - x, b.maxX + r, z],
        [z - b.minZ, x, b.minZ - r],
        [b.maxZ - z, x, b.maxZ + r],
      ];
      opts.sort((a, bb) => a[0] - bb[0]);
      x = opts[0]![1];
      z = opts[0]![2];
    }
  }
  for (const k of c.circles) {
    const dx = x - k.x;
    const dz = z - k.z;
    const d = Math.hypot(dx, dz);
    const m = k.r + r;
    if (d < m && d > 1e-6) {
      x = k.x + (dx / d) * m;
      z = k.z + (dz / d) * m;
    }
  }
  return [Math.max(-LIMIT, Math.min(LIMIT, x)), Math.max(-LIMIT, Math.min(LIMIT, z))];
}

function angleLerp(a: number, b: number, t: number) {
  let d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

export class Player {
  readonly pos = new Vector3();
  facing = 0;
  camYaw = 0;
  camPitch = 0.28;
  camDist = 4.6;
  private keys = new Set<string>();
  private moving: 'idle' | 'walk' | 'run' = 'idle';
  private y = 0;
  enabled = true;

  constructor(
    readonly avatar: Avatar,
    private readonly camera: PerspectiveCamera,
    dom: HTMLElement,
    private readonly colliders: Colliders,
  ) {
    addEventListener('keydown', (e) => {
      if (/INPUT|SELECT|BUTTON/.test((e.target as HTMLElement)?.tagName ?? '')) return;
      this.keys.add(e.code);
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
    let drag: { x: number; y: number } | null = null;
    dom.addEventListener('pointerdown', (e) => {
      drag = { x: e.clientX, y: e.clientY };
      dom.setPointerCapture(e.pointerId);
    });
    dom.addEventListener('pointermove', (e) => {
      if (!drag) return;
      this.camYaw -= (e.clientX - drag.x) * 0.005;
      this.camPitch = Math.max(-0.15, Math.min(1.25, this.camPitch + (e.clientY - drag.y) * 0.004));
      drag = { x: e.clientX, y: e.clientY };
    });
    dom.addEventListener('pointerup', () => (drag = null));
    dom.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.camDist = Math.max(1.6, Math.min(14, this.camDist * (1 + Math.sign(e.deltaY) * 0.1)));
      },
      { passive: false },
    );
  }

  place(x: number, z: number, facing: number) {
    this.pos.set(x, groundY(x, z), z);
    this.y = this.pos.y;
    this.facing = facing;
    this.camYaw = facing + Math.PI;
  }

  update(dt: number) {
    const k = this.keys;
    let f = 0;
    let s = 0;
    if (this.enabled) {
      if (k.has('KeyW') || k.has('ArrowUp')) f += 1;
      if (k.has('KeyS') || k.has('ArrowDown')) f -= 1;
      if (k.has('KeyD') || k.has('ArrowRight')) s += 1;
      if (k.has('KeyA') || k.has('ArrowLeft')) s -= 1;
      if (k.has('KeyQ')) this.camYaw += dt * 1.6;
      if (k.has('KeyE')) this.camYaw -= dt * 1.6;
    }
    const run = k.has('ShiftLeft') || k.has('ShiftRight');
    const fx = -Math.sin(this.camYaw);
    const fz = -Math.cos(this.camYaw);
    let mx = fx * f + -fz * s;
    let mz = fz * f + fx * s;
    const len = Math.hypot(mx, mz);
    const state = len > 0.01 ? (run ? 'run' : 'walk') : 'idle';
    if (len > 0.01) {
      mx /= len;
      mz /= len;
      const v = run ? RUN : WALK;
      const [nx, nz] = resolve(this.pos.x + mx * v * dt, this.pos.z + mz * v * dt, this.colliders);
      this.pos.x = nx;
      this.pos.z = nz;
      this.facing = angleLerp(this.facing, Math.atan2(mx, mz), Math.min(1, dt * 10));
    }
    if (state !== this.moving) {
      this.moving = state;
      this.avatar.play(state === 'run' ? 'run' : state === 'walk' ? 'walk_casual' : 'idle');
    }
    // step up / down the curb smoothly
    const gy = groundY(this.pos.x, this.pos.z);
    this.y += (gy - this.y) * Math.min(1, dt * 14);
    this.pos.y = this.y;
    this.avatar.root.position.copy(this.pos);
    this.avatar.root.rotation.y = this.facing;
    this.avatar.update(dt);
    // camera
    const h = 1.5 * this.avatar.root.scale.y;
    const target = new Vector3(this.pos.x, this.pos.y + h, this.pos.z);
    const cp = Math.cos(this.camPitch);
    const off = new Vector3(Math.sin(this.camYaw) * cp, Math.sin(this.camPitch), Math.cos(this.camYaw) * cp).multiplyScalar(this.camDist);
    // pull the camera in front of building walls (march from the head outwards)
    let dist = this.camDist;
    const dir = off.clone().normalize();
    for (let d = 0.4; d <= this.camDist; d += 0.25) {
      const px = target.x + dir.x * d;
      const pz = target.z + dir.z * d;
      if (this.colliders.rects.some((b) => px > b.minX - 0.25 && px < b.maxX + 0.25 && pz > b.minZ - 0.25 && pz < b.maxZ + 0.25)) {
        dist = Math.max(0.6, d - 0.3);
        break;
      }
    }
    const want = target.clone().add(dir.multiplyScalar(dist));
    want.y = Math.max(want.y, groundY(want.x, want.z) + 0.3);
    this.camera.position.lerp(want, Math.min(1, dt * 12));
    this.camera.lookAt(target);
  }

  get state() {
    return this.moving;
  }
}

/** A pedestrian walking up and down a sidewalk lane. */
export class Walker {
  private t: number;
  private dir: 1 | -1;
  private pause = 0;
  private len: number;
  private readonly speed: number;
  constructor(
    readonly avatar: Avatar,
    private readonly lane: Lane,
    seed: number,
    private readonly side = 0,
  ) {
    this.len = Math.hypot(lane.b[0] - lane.a[0], lane.b[1] - lane.a[1]);
    this.t = (seed * 0.618) % 1;
    this.dir = seed % 2 ? 1 : -1;
    this.speed = 1.2 + (seed % 5) * 0.06;
    avatar.play('walk_casual');
  }
  /** Moves along the lane without animating (for pedestrians out of view). */
  advance(dt: number) {
    this.step(dt);
  }
  update(dt: number) {
    this.step(dt);
    this.avatar.update(dt);
  }
  private step(dt: number) {
    if (this.pause > 0) {
      this.pause -= dt;
      if (this.pause <= 0) this.avatar.play('walk_casual');
    } else {
      this.t += (this.dir * this.speed * dt) / this.len;
      if (this.t > 1 || this.t < 0) {
        this.t = Math.max(0, Math.min(1, this.t));
        this.dir = this.dir === 1 ? -1 : 1;
        this.pause = 1.5 + Math.random() * 3;
        this.avatar.play(Math.random() < 0.5 ? 'phone' : 'idle');
      }
    }
    const { a, b } = this.lane;
    const dx = (b[0] - a[0]) / this.len;
    const dz = (b[1] - a[1]) / this.len;
    // keep right: offset perpendicular to the walking direction
    const off = this.side * this.dir;
    const x = a[0] + (b[0] - a[0]) * this.t + -dz * off;
    const z = a[1] + (b[1] - a[1]) * this.t + dx * off;
    const r = this.avatar.root;
    r.position.set(x, groundY(x, z), z);
    if (this.pause <= 0) r.rotation.y = Math.atan2(dx * this.dir, dz * this.dir);
  }
}
