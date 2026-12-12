// A small contemporary Manhattan courtyard (about 40 x 30 m) to judge vegetation against
// concrete, glass and metal. Geometry is plain boxes; the materials carry the look
// (board-formed concrete, honed stone paving with joints, reflective low-iron glass, dark bronze
// metal, oak slats). Textures are generated on a canvas at start-up: no third-party files.
import {
  BoxGeometry,
  CanvasTexture,
  Color,
  Group,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  RepeatWrapping,
  SRGBColorSpace,
  type Texture,
} from 'three';

function noiseCanvas(size: number, draw: (ctx: CanvasRenderingContext2D, s: number, rnd: () => number) => void, seed = 7): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  let x = seed;
  const rnd = () => ((x = (x * 16807) % 2147483647) / 2147483647);
  draw(ctx, size, rnd);
  return c;
}

function tex(c: HTMLCanvasElement, repeat: [number, number], srgb = true): Texture {
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.repeat.set(...repeat);
  t.anisotropy = 8;
  if (srgb) t.colorSpace = SRGBColorSpace;
  return t;
}

function speckle(ctx: CanvasRenderingContext2D, s: number, rnd: () => number, base: string, n: number, spread: number, alpha: number) {
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, s, s);
  for (let i = 0; i < n; i++) {
    const v = Math.floor(128 + (rnd() - 0.5) * spread);
    ctx.fillStyle = `rgba(${v},${v},${v},${alpha})`;
    const r = 1 + rnd() * 3;
    ctx.fillRect(rnd() * s, rnd() * s, r, r);
  }
}

export interface Courtyard {
  group: Group;
  /** Planting beds: centre x, z, size w, d (m), top height. */
  beds: { x: number; z: number; w: number; d: number; top: number; kind: 'tree' | 'shrub' | 'flower' | 'grass' }[];
  dispose(): void;
}

export function buildCourtyard(): Courtyard {
  const g = new Group();
  g.name = 'courtyard';
  const disposables: { dispose(): void }[] = [];
  const mat = (p: ConstructorParameters<typeof MeshStandardMaterial>[0]) => {
    const m = new MeshStandardMaterial(p);
    disposables.push(m);
    return m;
  };

  // honed limestone pavers, 1.2 x 0.6 m, stretcher bond, 6 mm joints
  const paving = noiseCanvas(1024, (ctx, s, rnd) => {
    speckle(ctx, s, rnd, '#9b968c', 9000, 40, 0.18);
    ctx.strokeStyle = 'rgba(70,66,60,0.55)';
    ctx.lineWidth = 3;
    const rows = 8, cols = 4;
    for (let r = 0; r < rows; r++) {
      const y = (r * s) / rows;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(s, y); ctx.stroke();
      for (let c = 0; c < cols; c++) {
        const x = ((c + (r % 2) * 0.5) * s) / cols;
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y + s / rows); ctx.stroke();
        const v = rnd() > 0.5 ? 255 : 0; // per-slab value variation, no hue shift
        ctx.fillStyle = `rgba(${v},${v},${v},${0.02 + rnd() * 0.05})`;
        ctx.fillRect(x + 2, y + 2, s / cols - 4, s / rows - 4);
      }
    }
  });
  const concrete = noiseCanvas(512, (ctx, s, rnd) => {
    speckle(ctx, s, rnd, '#99958d', 6000, 50, 0.15);
    // board-form lines
    for (let i = 0; i < 8; i++) {
      ctx.fillStyle = `rgba(0,0,0,${0.03 + rnd() * 0.04})`;
      ctx.fillRect(0, (i * s) / 8, s, 2);
    }
  }, 11);
  const soil = noiseCanvas(256, (ctx, s, rnd) => speckle(ctx, s, rnd, '#3b2f25', 5000, 90, 0.35), 3);
  const wood = noiseCanvas(256, (ctx, s, rnd) => {
    ctx.fillStyle = '#8a6a4c';
    ctx.fillRect(0, 0, s, s);
    for (let i = 0; i < 120; i++) {
      ctx.strokeStyle = `rgba(60,40,25,${0.08 + rnd() * 0.1})`;
      ctx.beginPath(); const y = rnd() * s; ctx.moveTo(0, y); ctx.lineTo(s, y + (rnd() - 0.5) * 8); ctx.stroke();
    }
  }, 5);
  const pavingTex = tex(paving, [9, 13]);
  const concreteTex = tex(concrete, [1, 1]);
  const soilTex = tex(soil, [4, 4]);
  const woodTex = tex(wood, [1, 1]);
  disposables.push(pavingTex, concreteTex, soilTex, woodTex);

  const mPaving = mat({ map: pavingTex, roughness: 0.78 });
  const mConcrete = mat({ map: concreteTex, roughness: 0.88 });
  const mConcreteDark = mat({ map: concreteTex, color: new Color(0.72, 0.72, 0.72), roughness: 0.9 });
  const mGlass = mat({ color: 0x9fb4bf, metalness: 0.85, roughness: 0.06, envMapIntensity: 1.2 });
  const mGlassClear = mat({ color: 0xbfd0d8, metalness: 0.6, roughness: 0.04, transparent: true, opacity: 0.35, depthWrite: false });
  const mGlassDark = mat({ color: 0x55636b, metalness: 0.9, roughness: 0.08 });
  const mLobby = mat({ color: 0x3b3833, emissive: 0x1d1a16, roughness: 0.6 });
  const mBronze = mat({ color: 0x3a3029, metalness: 1, roughness: 0.38 });
  const mSoil = mat({ map: soilTex, roughness: 1 });
  const mWood = mat({ map: woodTex, roughness: 0.7 });
  const mSteel = mat({ color: 0x8c8f92, metalness: 1, roughness: 0.3 });

  const box = (w: number, h: number, d: number, m: MeshStandardMaterial, x: number, y: number, z: number, shadow = true) => {
    const geo = new BoxGeometry(w, h, d);
    disposables.push(geo);
    const mesh = new Mesh(geo, m);
    mesh.position.set(x, y + h / 2, z);
    mesh.castShadow = shadow;
    mesh.receiveShadow = true;
    g.add(mesh);
    return mesh;
  };

  // ground
  const groundGeo = new PlaneGeometry(120, 120);
  disposables.push(groundGeo);
  pavingTex.repeat.set(120 / 4.8, 120 / 4.8);
  const ground = new Mesh(groundGeo, mPaving);
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  g.add(ground);

  // north: 60 m glass tower with bronze vertical fins
  box(46, 60, 14, mGlass, 0, 0, -24);
  for (let x = -22.5; x <= 22.5; x += 1.5) box(0.12, 60, 0.5, mBronze, x, 0, -16.8, false);
  for (let y = 0; y <= 60; y += 4) box(46, 0.25, 0.3, mBronze, 0, y, -16.85, false);
  box(46, 4.5, 1, mLobby, 0, 0, -16.9); // lobby interior
  box(46, 4.5, 0.05, mGlassClear, 0, 0, -16.3); // lobby glazing
  for (let x = -22.5; x <= 22.5; x += 3) box(0.1, 4.5, 0.15, mBronze, x, 0, -16.2, false);
  box(46, 0.6, 3, mConcrete, 0, 4.5, -15.2); // canopy

  // east: board-formed concrete frame, recessed glazing, 7 storeys
  box(14, 28, 34, mGlassDark, 28, 0, 0);
  for (let y = 0; y <= 28; y += 4) box(1.2, 0.7, 34, mConcrete, 21.4, y - 0.35, 0);
  for (let z = -16; z <= 16; z += 4) box(1.2, 28, 0.7, mConcrete, 21.4, 0, z);

  // west: low stone-and-glass pavilion (café), 2 storeys + roof terrace rail
  box(12, 8, 26, mConcreteDark, -27, 0, 2);
  box(0.4, 3.6, 24, mGlassClear, -20.8, 0, 2);
  box(0.5, 3.6, 24, mLobby, -21.4, 0, 2); // café interior
  for (let z = -10; z <= 14; z += 3) box(0.15, 3.6, 0.15, mSteel, -20.6, 0, z, false);
  box(12, 1.1, 0.06, mGlassClear, -27, 8, 15);

  // south: street edge, a low glass screen so the courtyard reads as enclosed
  box(30, 1.1, 0.06, mGlassClear, 0, 0.45, 17);

  // planting beds: raised concrete with soil
  const beds: Courtyard['beds'] = [
    { x: -9, z: -6, w: 6, d: 6, top: 0.45, kind: 'tree' },
    { x: 9, z: -6, w: 6, d: 6, top: 0.45, kind: 'tree' },
    { x: 0, z: 6, w: 8, d: 8, top: 0.45, kind: 'tree' },
    { x: -14, z: 9, w: 3, d: 12, top: 0.45, kind: 'shrub' },
    { x: 14, z: 6, w: 3, d: 14, top: 0.45, kind: 'grass' },
    { x: 0, z: -12, w: 18, d: 2.4, top: 0.45, kind: 'flower' },
  ];
  for (const b of beds) {
    const t = 0.25;
    box(b.w, b.top, t, mConcrete, b.x, 0, b.z - b.d / 2 + t / 2);
    box(b.w, b.top, t, mConcrete, b.x, 0, b.z + b.d / 2 - t / 2);
    box(t, b.top, b.d - 2 * t, mConcrete, b.x - b.w / 2 + t / 2, 0, b.z);
    box(t, b.top, b.d - 2 * t, mConcrete, b.x + b.w / 2 - t / 2, 0, b.z);
    const s = box(b.w - 2 * t, 0.02, b.d - 2 * t, mSoil, b.x, b.top - 0.06, b.z, false);
    s.receiveShadow = true;
  }

  // benches: oak slats on steel
  for (const [x, z, r] of [[-4, 1, 0], [4, 1, 0], [6, -12, Math.PI / 2]] as const) {
    const bench = new Group();
    for (let i = 0; i < 5; i++) {
      const geo = new BoxGeometry(2.2, 0.04, 0.07);
      disposables.push(geo);
      const sl = new Mesh(geo, mWood);
      sl.position.set(0, 0.45, -0.18 + i * 0.09);
      sl.castShadow = sl.receiveShadow = true;
      bench.add(sl);
    }
    for (const lx of [-0.9, 0.9]) {
      const geo = new BoxGeometry(0.06, 0.45, 0.45);
      disposables.push(geo);
      const leg = new Mesh(geo, mSteel);
      leg.position.set(lx, 0.225, 0);
      leg.castShadow = true;
      bench.add(leg);
    }
    bench.position.set(x, 0, z);
    bench.rotation.y = r;
    g.add(bench);
  }

  return {
    group: g,
    beds,
    dispose() {
      for (const d of disposables) d.dispose();
      g.removeFromParent();
    },
  };
}
