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
//
// Safety: --out is checked (checkOutDir) before Vite runs with --emptyOutDir. Relative paths are
// resolved from the folder npm was started in. Extra GLBs that reference external files
// (images[].uri / buffers[].uri) get those files copied beside them with the same relative path;
// unsafe or missing references stop the run before anything is written. A runtime package that
// contains symlinks, or an --extra id that is already packaged, also stops the run up front.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { glbAnimations, readGlbJson } from '../../../tools/lib/glb-info.mjs';

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(APP, '..', '..');
const KTX2_ID = Buffer.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]);
const ID_RE = /^[a-z0-9][a-z0-9._-]*$/;
/** Written into every demo folder this script builds; an existing non-empty --out must carry it. */
export const DEMO_MARKER = '.vyracto-showroom-demo';

// ---------------------------------------------------------------------------------------------
// Triangle counting (glTF 2.0 primitive modes)

/** glTF primitive mode -> triangle count for `n` vertices (indexed: index count). */
export function trianglesForMode(mode, n) {
  if (!Number.isInteger(n) || n < 0) return 0;
  switch (mode ?? 4) {
    case 4: return Math.floor(n / 3); // TRIANGLES (default when omitted)
    case 5: // TRIANGLE_STRIP
    case 6: return Math.max(0, n - 2); // TRIANGLE_FAN
    default: return 0; // POINTS (0), LINES (1), LINE_LOOP (2), LINE_STRIP (3), unknown modes
  }
}

/**
 * Triangles drawn by one primitive: the index accessor's count when the primitive is indexed,
 * else the POSITION accessor's count, interpreted by the primitive mode. A reference to an
 * accessor that does not exist (or has no integer count) yields 0 instead of throwing.
 */
export function primitiveTriangles(prim, accessors) {
  const ref = prim?.indices !== undefined ? prim.indices : prim?.attributes?.POSITION;
  const acc = Number.isInteger(ref) && ref >= 0 ? accessors?.[ref] : undefined;
  return trianglesForMode(prim?.mode, acc?.count);
}

// ---------------------------------------------------------------------------------------------
// Output path safety

const fold = (p) => (process.platform === 'win32' || process.platform === 'darwin' ? p.toLowerCase() : p);

/** True when `child` is `parent` or lies inside it (path-boundary aware, not a string prefix test). */
export function isInside(child, parent) {
  const rel = relative(fold(parent), fold(child));
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}

/**
 * Absolute path with every existing symlink resolved: realpath of the deepest existing ancestor,
 * plus the segments that do not exist yet.
 */
export function canonicalPath(p) {
  let head = resolve(p);
  const tail = [];
  while (!existsSync(head)) {
    const up = dirname(head);
    if (up === head) break;
    tail.unshift(basename(head));
    head = up;
  }
  let real = head;
  try { real = realpathSync.native(head); } catch { /* keep the resolved path */ }
  return tail.length ? join(real, ...tail) : real;
}

export class UnsafeOutputError extends Error {}

/**
 * Checks the --out directory before anything is built or deleted (vite --emptyOutDir empties it).
 * Throws UnsafeOutputError with the reason; returns the canonical path when it is safe.
 *
 * ctx: { cwd, repo, app, protect: [{ path, what }], isIgnored(path) -> boolean }
 *  - never the filesystem root, the repository, the app, or a folder that contains either;
 *  - never equal to, inside of, or containing a protected input (runtime package, recipes, GLBs);
 *  - inside the repository only at a git-ignored path (e.g. dist/showroom-demo);
 *  - an existing non-empty folder only if an earlier run of this script marked it as a demo.
 */
export function checkOutDir(outArg, ctx) {
  if (typeof outArg !== 'string' || outArg.trim() === '') throw new UnsafeOutputError('--out is empty');
  const out = canonicalPath(resolve(ctx.cwd, outArg));
  const shown = `--out ${outArg} (resolves to ${out})`;
  const refuse = (why) => { throw new UnsafeOutputError(`refusing ${shown}: ${why}. Nothing was built or deleted.`); };
  if (parse(out).root === out) refuse('it is a filesystem root');
  const repo = canonicalPath(ctx.repo);
  const app = canonicalPath(ctx.app);
  if (isInside(repo, out)) refuse(isInside(out, repo) ? 'it is the repository root' : 'it contains the repository');
  if (isInside(app, out)) refuse(isInside(out, app) ? 'it is the showroom app folder' : 'it contains the showroom app folder');
  for (const { path, what } of ctx.protect ?? []) {
    const p = canonicalPath(path);
    if (isInside(p, out)) refuse(`it is or contains the ${what} (${p})`);
    if (isInside(out, p)) refuse(`it is inside the ${what} (${p})`);
  }
  if (isInside(out, repo) && !ctx.isIgnored(out)) {
    refuse('it is inside the repository at a path git does not ignore (use an outside folder or a git-ignored one such as dist/showroom-demo)');
  }
  if (existsSync(out)) {
    const st = lstatSync(out);
    if (!st.isDirectory()) refuse('it exists and is not a folder');
    if (readdirSync(out).length > 0 && !existsSync(join(out, DEMO_MARKER))) {
      refuse(`it is a non-empty folder that this script did not create (no ${DEMO_MARKER} marker); pick an empty or new folder`);
    }
  }
  return out;
}

function gitIgnored(repo) {
  return (p) => {
    try {
      execFileSync('git', ['-C', repo, 'check-ignore', '-q', relative(repo, p) || '.'], { stdio: 'ignore' });
      return true;
    } catch {
      return false; // not ignored, or git unavailable: treat as source
    }
  };
}

// ---------------------------------------------------------------------------------------------
// External GLB dependencies (images[].uri, buffers[].uri)

/** Every image or buffer the GLB loads from a separate file (data: URIs and the BIN chunk are embedded). */
export function externalDependencies(json) {
  const deps = [];
  (json.images ?? []).forEach((img, i) => {
    if (typeof img?.uri === 'string' && !img.uri.startsWith('data:')) deps.push({ kind: 'image', index: i, uri: img.uri });
  });
  (json.buffers ?? []).forEach((b, i) => {
    if (typeof b?.uri === 'string' && !b.uri.startsWith('data:')) deps.push({ kind: 'buffer', index: i, uri: b.uri });
  });
  return deps;
}

/**
 * Turns a dependency URI into a relative path below the GLB's folder, or throws with the reason.
 * Accepted: relative paths made of plain segments (percent-encoding allowed, decoded once). Rejected:
 * URLs with a scheme, absolute or drive paths, backslashes, query/fragment, malformed or nested
 * percent-encoding, encoded separators or NUL, empty, "." or ".." segments.
 */
export function dependencyRelPath(uri) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(uri)) throw new Error('URLs with a scheme (http:, file:, C:, ...) are not copied');
  if (uri.startsWith('/') || uri.startsWith('\\') || uri.includes('\\')) throw new Error('absolute paths and backslashes are not allowed');
  if (/[?#]/.test(uri)) throw new Error('query strings and fragments are not allowed');
  const segs = uri.split('/').map((s) => {
    let d;
    try { d = decodeURIComponent(s); } catch { throw new Error('invalid percent-encoding'); }
    if (d === '' || d === '.' || d === '..' || /[\\/\0]/.test(d)) throw new Error('path leaves the asset folder or has an empty, "." or ".." segment');
    // Still an escape after one decode (%252e -> %2e): a second decoder could turn it into a
    // separator or dot segment. A literal % not followed by two hex digits stays allowed.
    if (/%[0-9a-f]{2}/i.test(d)) throw new Error('nested percent-encoding is not allowed');
    // Browsers drop tabs/newlines anywhere in a URL and trim leading/trailing spaces and control
    // characters, so "..%09" would be copied as "..<TAB>" but requested as "..".
    if (/[\x00-\x1f\x7f]/.test(d)) throw new Error('control characters (tab, newline, ...) are not allowed');
    if (d !== d.trim()) throw new Error('leading or trailing whitespace in a path segment is not allowed');
    return d;
  });
  return segs.join('/');
}

/**
 * Resolves and reads every external dependency of a GLB on disk. Throws a message naming the asset
 * and the dependency when one is unsafe or missing, so no entry is written with missing files.
 * Returns [{ kind, index, uri, rel, bytes }].
 */
export async function readDependencies(id, glbFile, json) {
  const base = canonicalPath(dirname(resolve(glbFile)));
  const out = [];
  for (const d of externalDependencies(json)) {
    const label = `${id}: ${d.kind}s[${d.index}].uri "${d.uri}"`;
    let rel;
    try { rel = dependencyRelPath(d.uri); } catch (e) { throw new Error(`${label}: ${e.message}`); }
    const file = canonicalPath(join(base, ...rel.split('/')));
    if (!isInside(file, base) || file === base) throw new Error(`${label}: resolves outside the GLB's folder (${file})`);
    let st;
    try { st = statSync(file); } catch { throw new Error(`${label}: missing file ${file}`); }
    if (!st.isFile()) throw new Error(`${label}: ${file} is not a file`);
    out.push({ ...d, rel, bytes: new Uint8Array(await readFile(file)) });
  }
  return out;
}

function ktx2Px(bytes, off, view) {
  if (off + 28 <= bytes.byteLength && Buffer.from(bytes.subarray(off, off + 12)).equals(KTX2_ID)) {
    return [view.getUint32(off + 20, true), view.getUint32(off + 24, true)];
  }
  return undefined;
}

/**
 * Builds one catalog entry from a GLB buffer and an optional recipe. Pure; exported for tests.
 * `deps` are the GLB's external files as returned by readDependencies (for texture sizes).
 */
export function extraEntry(id, glb, recipe, fileName, deps = []) {
  if (!ID_RE.test(id)) throw new Error(`invalid asset id "${id}"`);
  const bytes = glb instanceof Uint8Array ? glb : new Uint8Array(glb);
  const json = readGlbJson(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonLength = view.getUint32(12, true);
  const binStart = 20 + jsonLength + 8;
  const accessors = json.accessors ?? [];
  let triangles = 0, primitives = 0;
  // Draw calls = primitives; triangles depend on each primitive's mode (points/lines draw none).
  for (const m of json.meshes ?? []) for (const p of m.primitives ?? []) {
    primitives++;
    triangles += primitiveTriangles(p, accessors);
  }
  const textures = (json.images ?? []).map((img, i) => {
    const t = { name: img.name || `image_${i}` };
    const bv = img.bufferView !== undefined ? json.bufferViews?.[img.bufferView] : undefined;
    // Only bufferViews into the GLB's own BIN chunk (buffer 0 without uri) can be read here.
    if (bv && (bv.buffer ?? 0) === 0 && json.buffers?.[0]?.uri === undefined) {
      t.bytes = bv.byteLength;
      const px = ktx2Px(bytes, binStart + (bv.byteOffset ?? 0), view);
      if (px) t.px = px;
    } else {
      const ext = deps.find((d) => d.kind === 'image' && d.index === i);
      if (ext) {
        t.bytes = ext.bytes.byteLength;
        const px = ktx2Px(ext.bytes, 0, new DataView(ext.bytes.buffer, ext.bytes.byteOffset, ext.bytes.byteLength));
        if (px) t.px = px;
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

/**
 * Every symlink below `dir` (not followed). fs.cp would copy them verbatim, so the demo would point
 * at files outside the runtime package; the run refuses instead.
 */
export function findSymlinks(dir) {
  const found = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isSymbolicLink()) found.push(p);
    else if (e.isDirectory()) found.push(...findSymlinks(p));
  }
  return found;
}

/** --extra ids that already name a packaged entry; an unvalidated GLB must not replace it. */
export function extraIdCollisions(catalog, ids) {
  const packaged = new Set((Array.isArray(catalog?.assets) ? catalog.assets : []).map((a) => a?.id));
  return [...new Set(ids)].filter((id) => packaged.has(id));
}

async function exists(p) {
  try { await stat(p); return true; } catch { return false; }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  // npm runs scripts from the app folder; resolve relative paths from where the user typed them.
  const cwd = process.env.INIT_CWD ?? process.cwd();
  const runtime = canonicalPath(resolve(cwd, args.runtime ?? join(REPO, 'dist', 'runtime')));
  const recipes = canonicalPath(resolve(cwd, args.recipes ?? REPO));
  if (!(await exists(join(runtime, 'catalog.json')))) throw new Error(`no catalog.json in ${runtime}`);
  const links = findSymlinks(runtime);
  if (links.length) throw new Error(`the runtime package contains symlinks, which would be copied into the demo pointing outside it: ${links.join(', ')}. Nothing was built or deleted.`);
  const collisions = extraIdCollisions(JSON.parse(await readFile(join(runtime, 'catalog.json'), 'utf8')), args.extras.map((x) => x.id));
  if (collisions.length) throw new Error(`--extra ${collisions.join(', ')} would replace the packaged (validated) catalog entry with an unvalidated GLB; use another id. Nothing was built or deleted.`);

  // Read every extra GLB and its external files first: a missing or unsafe dependency stops the
  // run before anything is built, deleted or written.
  const extras = [];
  for (const { id, file } of args.extras) {
    if (!ID_RE.test(id)) throw new Error(`invalid asset id "${id}"`);
    const path = canonicalPath(resolve(cwd, file));
    const glb = await readFile(path);
    const deps = await readDependencies(id, path, readGlbJson(glb));
    extras.push({ id, path, glb, deps });
  }

  const out = checkOutDir(args.out, {
    cwd,
    repo: REPO,
    app: APP,
    isIgnored: gitIgnored(REPO),
    protect: [
      { path: runtime, what: 'source runtime package' },
      { path: join(recipes, 'assets'), what: 'asset recipes folder' },
      ...extras.flatMap((x) => [{ path: x.path, what: `GLB for ${x.id}` }, ...x.deps.map((d) => ({ path: join(dirname(x.path), ...d.rel.split('/')), what: `dependency of ${x.id}` }))]),
    ],
  });

  if (!args.skipBuild) {
    execFileSync('npx', ['vite', 'build', '--outDir', out, '--emptyOutDir'], { cwd: APP, stdio: 'inherit', env: { ...process.env, SHOWROOM_BUNDLE_RUNTIME: '0' } });
  } else if (!(await exists(join(out, 'index.html')))) {
    throw new Error(`--skip-build needs an existing build in ${out}`);
  }
  await writeFile(join(out, DEMO_MARKER), 'Built by apps/model-showroom/tools/build-demo.mjs. Safe to delete; the script empties this folder on the next run.\n');
  await rm(join(out, 'runtime'), { recursive: true, force: true });
  await cp(runtime, join(out, 'runtime'), { recursive: true });

  const catPath = join(out, 'runtime', 'catalog.json');
  const catalog = JSON.parse(await readFile(catPath, 'utf8'));
  for (const { id, path, glb, deps } of extras) {
    const recipePath = join(recipes, 'assets', id, 'asset.json');
    const recipe = (await exists(recipePath)) ? JSON.parse(await readFile(recipePath, 'utf8')) : null;
    const stem = (recipe?.file_stem ?? basename(path, '.glb').replace(/_LOD0$/, '')) + '_LOD0';
    const { entry } = extraEntry(id, glb, recipe, (sha) => `${stem}.${sha.slice(0, 10)}.glb`, deps);
    const dest = join(out, 'runtime', entry.lods[0].url);
    const destDir = dirname(dest);
    await mkdir(destDir, { recursive: true });
    await writeFile(dest, glb);
    // External files keep their path relative to the GLB, so the GLB's URIs stay valid unchanged.
    for (const d of deps) {
      const target = join(destDir, ...d.rel.split('/'));
      if (!isInside(target, destDir) || target === dest) throw new Error(`${id}: dependency "${d.uri}" would overwrite the GLB or leave its folder`);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, d.bytes);
    }
    catalog.assets = (catalog.assets ?? []).filter((a) => a.id !== id).concat(entry);
    const depNote = deps.length ? `, ${deps.length} external file${deps.length === 1 ? '' : 's'} copied` : '';
    console.log(`${id}: added ${entry.lods[0].url} (${entry.triangles} triangles, clips: ${entry.animations.map((c) => c.name).join(', ') || 'none'}${depNote})${recipe ? '' : ' [no recipe found: name/category not recorded]'}`);
  }
  catalog.assets.sort((a, b) => a.id.localeCompare(b.id));
  await writeFile(catPath, JSON.stringify(catalog, null, 2) + '\n');
  console.log(`demo ready in ${out}: ${catalog.assets.length} assets. Serve it with any static server from that folder, e.g. python -m http.server 8000`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`build-demo: ${e.message}`);
    process.exit(1);
  });
}
