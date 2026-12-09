// Builds a self-contained static demo of the showroom: the production build, a copy of a runtime
// package (catalog.json + GLBs + previews) and, optionally, extra GLBs that have not been packaged
// by tools/package.mjs yet (for example the NPCs from the character work).
//
// The output folder runs from any static web server (python -m http.server, npx serve, ...).
// Opening index.html straight from disk does not work, because browsers block file:// fetches.
//
//   node tools/build-demo.mjs --out <dir> [--runtime <runtime dir>] [--extra <id>=<file.glb> ...]
//        [--recipes <repo root>] [--skip-build]
//
// Extra entries are a demo aid, not a second catalog generator. They hold only:
//   - recipe fields (name, category, district, version, source, license, pivot, front, engine)
//     from <repo root>/assets/<id>/asset.json, when that recipe exists;
//   - facts read from the GLB's JSON chunk (triangles, primitives, materials, KTX2 image sizes,
//     animation clips) and its bytes/sha256.
// They get no `validation` and no `art_review`, so the showroom shows both as "not recorded".
// The real record comes from packaging the asset with tools/package.mjs.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { glbAnimations, readGlbJson } from '../../../tools/lib/glb-info.mjs';

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(APP, '..', '..');
const KTX2_ID = Buffer.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]);
const ID_RE = /^[a-z0-9][a-z0-9._-]*$/;

/** Builds one catalog entry from a GLB buffer and an optional recipe. Pure; exported for tests. */
export function extraEntry(id, glb, recipe, fileName) {
  if (!ID_RE.test(id)) throw new Error(`invalid asset id "${id}"`);
  const bytes = glb instanceof Uint8Array ? glb : new Uint8Array(glb);
  const json = readGlbJson(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonLength = view.getUint32(12, true);
  const binStart = 20 + jsonLength + 8;
  const accessors = json.accessors ?? [];
  let triangles = 0, primitives = 0;
  for (const m of json.meshes ?? []) for (const p of m.primitives ?? []) {
    primitives++;
    const a = p.indices !== undefined ? accessors[p.indices] : accessors[p.attributes?.POSITION];
    triangles += Math.floor((a?.count ?? 0) / 3);
  }
  const textures = (json.images ?? []).map((img, i) => {
    const bv = img.bufferView !== undefined ? json.bufferViews?.[img.bufferView] : undefined;
    const t = { name: img.name || `image_${i}` };
    if (bv) {
      t.bytes = bv.byteLength;
      const off = binStart + (bv.byteOffset ?? 0);
      if (off + 28 <= bytes.byteLength && Buffer.from(bytes.subarray(off, off + 12)).equals(KTX2_ID)) {
        t.px = [view.getUint32(off + 20, true), view.getUint32(off + 24, true)];
      }
    }
    return t;
  });
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const r = recipe ?? {};
  const entry = {
    id,
    ...(r.name ? { name: r.name } : {}),
    ...(r.category ? { category: r.category } : {}),
    ...(r.district ? { district: r.district } : {}),
    ...(r.version ? { version: r.version } : {}),
    ...(r.description ? { description: r.description } : {}),
    ...(r.source ? { source: r.source } : {}),
    ...(r.license ? { license: r.license } : {}),
    units: 'metres', up_axis: '+Y',
    ...(r.front ? { front: r.front } : {}),
    ...(r.pivot ? { pivot: r.pivot } : {}),
    triangles,
    materials: (json.materials ?? []).map((m, i) => m.name || `material_${i}`),
    lods: [{ lod: 0, url: `assets/${id}/${fileName(sha256)}`, bytes: bytes.byteLength, sha256, triangles, draw_calls: primitives, textures }],
    animations: glbAnimations(json),
    previews: [],
    ...(r.engine ? { engine: r.engine } : {}),
    demo_note: 'Added by apps/model-showroom/tools/build-demo.mjs from an unpackaged GLB. No validation or art review record.',
  };
  return { entry, sha256 };
}

function parseArgs(argv) {
  const out = { extras: [], skipBuild: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--skip-build') out.skipBuild = true;
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--runtime') out.runtime = argv[++i];
    else if (a === '--recipes') out.recipes = argv[++i];
    else if (a === '--extra') {
      const v = argv[++i] ?? '';
      const eq = v.indexOf('=');
      if (eq < 1) throw new Error(`--extra expects <id>=<file.glb>, got "${v}"`);
      out.extras.push({ id: v.slice(0, eq), file: v.slice(eq + 1) });
    } else throw new Error(`unknown argument ${a}`);
  }
  if (!out.out) throw new Error('--out <dir> is required');
  return out;
}

async function exists(p) {
  try { await stat(p); return true; } catch { return false; }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const out = resolve(args.out);
  const runtime = resolve(args.runtime ?? join(REPO, 'dist', 'runtime'));
  const recipes = resolve(args.recipes ?? REPO);
  if (!(await exists(join(runtime, 'catalog.json')))) throw new Error(`no catalog.json in ${runtime}`);

  if (!args.skipBuild) {
    execFileSync('npx', ['vite', 'build', '--outDir', out, '--emptyOutDir'], { cwd: APP, stdio: 'inherit', env: { ...process.env, SHOWROOM_BUNDLE_RUNTIME: '0' } });
  } else if (!(await exists(join(out, 'index.html')))) {
    throw new Error(`--skip-build needs an existing build in ${out}`);
  }
  await rm(join(out, 'runtime'), { recursive: true, force: true });
  await cp(runtime, join(out, 'runtime'), { recursive: true });

  const catPath = join(out, 'runtime', 'catalog.json');
  const catalog = JSON.parse(await readFile(catPath, 'utf8'));
  for (const { id, file } of args.extras) {
    const glb = await readFile(resolve(file));
    const recipePath = join(recipes, 'assets', id, 'asset.json');
    const recipe = (await exists(recipePath)) ? JSON.parse(await readFile(recipePath, 'utf8')) : null;
    const stem = (recipe?.file_stem ?? basename(file, '.glb').replace(/_LOD0$/, '')) + '_LOD0';
    const { entry } = extraEntry(id, glb, recipe, (sha) => `${stem}.${sha.slice(0, 10)}.glb`);
    const dest = join(out, 'runtime', entry.lods[0].url);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, glb);
    catalog.assets = (catalog.assets ?? []).filter((a) => a.id !== id).concat(entry);
    console.log(`${id}: added ${entry.lods[0].url} (${entry.triangles} triangles, clips: ${entry.animations.map((c) => c.name).join(', ') || 'none'})${recipe ? '' : ' [no recipe found: name/category not recorded]'}`);
  }
  catalog.assets.sort((a, b) => a.id.localeCompare(b.id));
  await writeFile(catPath, JSON.stringify(catalog, null, 2) + '\n');
  console.log(`demo ready in ${out}: ${catalog.assets.length} assets. Serve it with: python -m http.server 8000 (from that folder)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`build-demo: ${e.message}`);
    process.exit(1);
  });
}
