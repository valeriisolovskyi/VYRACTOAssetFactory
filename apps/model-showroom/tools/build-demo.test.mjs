// node --test tools/build-demo.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEMO_MARKER, UnsafeOutputError, checkOutDir, dependencyRelPath, externalDependencies, extraEntry,
  extraIdCollisions, findSymlinks, isInside, primitiveTriangles, readDependencies, trianglesForMode,
} from './build-demo.mjs';

/** Minimal GLB: one indexed primitive (12 indices), one KTX2 image of 256x128, two clips. */
function makeGlb(patch = (j) => j) {
  const ktx2 = Buffer.alloc(64);
  Buffer.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]).copy(ktx2, 0);
  ktx2.writeUInt32LE(256, 20);
  ktx2.writeUInt32LE(128, 24);
  const json = {
    asset: { version: '2.0' },
    accessors: [{ count: 12 }, { count: 8 }, { count: 3, max: [4] }, { count: 3, max: [1.25] }],
    meshes: [{ primitives: [{ indices: 0, attributes: { POSITION: 1 } }] }],
    materials: [{ name: 'skin' }],
    images: [{ name: 'base', mimeType: 'image/ktx2', bufferView: 0 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: ktx2.length }],
    animations: [
      { name: 'idle', samplers: [{ input: 2, output: 1 }], channels: [{ sampler: 0 }] },
      { name: 'walk', samplers: [{ input: 3, output: 1 }], channels: [{ sampler: 0 }, { sampler: 0 }] },
    ],
  };
  let j = Buffer.from(JSON.stringify(patch(json)));
  j = Buffer.concat([j, Buffer.alloc((4 - (j.length % 4)) % 4, 0x20)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(12 + 8 + j.length + 8 + ktx2.length, 8);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(j.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(ktx2.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jh, j, bh, ktx2]);
}

const name = (sha) => `npc_test_LOD0.${sha.slice(0, 10)}.glb`;

test('reads geometry, texture and clip facts from the GLB', () => {
  const { entry, sha256 } = extraEntry('npc.test_a', makeGlb(), null, name);
  assert.equal(entry.triangles, 4);
  assert.equal(entry.lods[0].draw_calls, 1);
  assert.equal(entry.lods[0].url, `assets/npc.test_a/npc_test_LOD0.${sha256.slice(0, 10)}.glb`);
  assert.deepEqual(entry.lods[0].textures, [{ name: 'base', bytes: 64, px: [256, 128] }]);
  assert.deepEqual(entry.animations, [{ name: 'idle', duration_s: 4, channels: 1 }, { name: 'walk', duration_s: 1.25, channels: 2 }]);
  assert.deepEqual(entry.materials, ['skin']);
});

test('copies only recipe fields and never invents validation or art approval', () => {
  const recipe = { name: 'Test NPC', category: 'character/npc', version: '0.1.0', license: { spdx: 'X' }, budget_class: 'npc', params: { a: 1 } };
  const { entry } = extraEntry('npc.test_a', makeGlb(), recipe, name);
  assert.equal(entry.name, 'Test NPC');
  assert.equal(entry.category, 'character/npc');
  assert.equal(entry.validation, undefined);
  assert.equal(entry.art_review, undefined);
  assert.equal(entry.params, undefined);
  const bare = extraEntry('npc.test_a', makeGlb(), null, name).entry;
  assert.equal(bare.name, undefined);
  assert.equal(bare.category, undefined);
});

test('rejects ids that could escape the runtime folder', () => {
  assert.throws(() => extraEntry('../x', makeGlb(), null, name), /invalid asset id/);
  assert.throws(() => extraEntry('a/b', makeGlb(), null, name), /invalid asset id/);
});

// --- triangle counting --------------------------------------------------------------------------

test('counts triangles per glTF primitive mode', () => {
  assert.equal(trianglesForMode(0, 12), 0, 'POINTS');
  assert.equal(trianglesForMode(1, 12), 0, 'LINES');
  assert.equal(trianglesForMode(2, 12), 0, 'LINE_LOOP');
  assert.equal(trianglesForMode(3, 12), 0, 'LINE_STRIP');
  assert.equal(trianglesForMode(4, 12), 4, 'TRIANGLES');
  assert.equal(trianglesForMode(4, 14), 4, 'TRIANGLES floors a partial triangle');
  assert.equal(trianglesForMode(5, 12), 10, 'TRIANGLE_STRIP');
  assert.equal(trianglesForMode(6, 12), 10, 'TRIANGLE_FAN');
  assert.equal(trianglesForMode(5, 1), 0, 'strip with fewer than 3 vertices');
  assert.equal(trianglesForMode(6, 0), 0, 'empty fan');
  assert.equal(trianglesForMode(undefined, 9), 3, 'mode omitted = TRIANGLES');
  assert.equal(trianglesForMode(7, 9), 0, 'unknown mode');
});

test('uses the index count when indexed and the POSITION count otherwise', () => {
  const acc = [{ count: 30 }, { count: 9 }];
  assert.equal(primitiveTriangles({ indices: 0, attributes: { POSITION: 1 } }, acc), 10);
  assert.equal(primitiveTriangles({ attributes: { POSITION: 1 } }, acc), 3);
  assert.equal(primitiveTriangles({ attributes: { POSITION: 1 }, mode: 5 }, acc), 7);
  assert.equal(primitiveTriangles({ indices: 0, attributes: { POSITION: 1 }, mode: 6 }, acc), 28);
});

test('malformed or missing accessor references count as 0 instead of throwing', () => {
  const acc = [{ count: 30 }, {}, { count: -3 }, { count: 2.5 }];
  assert.equal(primitiveTriangles({ indices: 9, attributes: { POSITION: 0 } }, acc), 0, 'index accessor out of range');
  assert.equal(primitiveTriangles({ attributes: {} }, acc), 0, 'no POSITION');
  assert.equal(primitiveTriangles({ attributes: { POSITION: 1 } }, acc), 0, 'accessor without count');
  assert.equal(primitiveTriangles({ attributes: { POSITION: 2 } }, acc), 0, 'negative count');
  assert.equal(primitiveTriangles({ attributes: { POSITION: 3 } }, acc), 0, 'fractional count');
  assert.equal(primitiveTriangles({ indices: 'x', attributes: { POSITION: 0 } }, acc), 0, 'non-integer reference');
  assert.equal(primitiveTriangles({ attributes: { POSITION: 0 } }, undefined), 0, 'no accessors array');
  assert.equal(primitiveTriangles(undefined, acc), 0, 'no primitive');
});

test('entry triangles follow primitive modes while draw calls still count every primitive', () => {
  const glb = makeGlb((j) => ({
    ...j,
    accessors: [...j.accessors, { count: 6 }],
    meshes: [{ primitives: [
      { indices: 0, attributes: { POSITION: 1 } }, // 12 indices, TRIANGLES -> 4
      { attributes: { POSITION: 4 }, mode: 5 }, // 6 verts strip -> 4
      { attributes: { POSITION: 4 }, mode: 1 }, // lines -> 0
      { indices: 99, attributes: { POSITION: 4 } }, // broken reference -> 0
    ] }],
  }));
  const { entry } = extraEntry('npc.test_a', glb, null, name);
  assert.equal(entry.triangles, 8);
  assert.equal(entry.lods[0].triangles, 8);
  assert.equal(entry.lods[0].draw_calls, 4);
});

// --- external dependencies ----------------------------------------------------------------------

const tmpRoot = () => realpathSync(mkdtempSync(join(tmpdir(), 'build-demo-test-')));

test('embedded resources (BIN chunk, data: URIs, Meshopt fallback buffer) have no external dependencies', () => {
  assert.deepEqual(externalDependencies({ images: [{ bufferView: 0 }], buffers: [{ byteLength: 64 }] }), []);
  assert.deepEqual(externalDependencies({
    images: [{ uri: 'data:image/png;base64,AAAA' }],
    buffers: [{ byteLength: 64 }, { byteLength: 1024, extensions: { EXT_meshopt_compression: { fallback: true } } }],
  }), []);
});

test('detects external images and buffers', () => {
  assert.deepEqual(externalDependencies({ images: [{ bufferView: 0 }, { uri: 'tex/a.ktx2' }], buffers: [{ byteLength: 4 }, { uri: 'geo.bin' }] }), [
    { kind: 'image', index: 1, uri: 'tex/a.ktx2' },
    { kind: 'buffer', index: 1, uri: 'geo.bin' },
  ]);
});

test('accepts plain relative dependency paths and rejects traversal, absolute paths and URLs', () => {
  assert.equal(dependencyRelPath('tex/leaf%20a.ktx2'), 'tex/leaf a.ktx2');
  assert.equal(dependencyRelPath('geo.bin'), 'geo.bin');
  for (const bad of ['../secret.png', 'tex/../../x.png', '%2e%2e/x.png', 'tex/%2e%2e%2fx.png', './a.png', 'a//b.png', '/etc/passwd',
    '\\\\server\\share.png', 'tex\\a.png', 'C:/x.png', 'file:///etc/passwd', 'https://example.com/a.png', 'a.png?v=1', 'a.png#x', '%zz.png', '']) {
    assert.throws(() => dependencyRelPath(bad), Error, bad);
  }
});

test('rejects nested percent-encoding that a second decode would turn into traversal', () => {
  for (const bad of ['tex/%252e%252e/x.ktx2', '%252e%252e/x.ktx2', 'tex/%252F/x.ktx2', 'tex%252Fx.ktx2', 'tex/%255c/x.ktx2', 'tex%255cx.ktx2', '%25%32%65%25%32%65/x.ktx2', 'tex/a%2500.ktx2']) {
    assert.throws(() => dependencyRelPath(bad), /nested percent-encoding/, bad);
  }
});

test('rejects control characters and edge whitespace that a browser would strip from the URL', () => {
  for (const bad of ['..\t/x.ktx2', '..%09/x.ktx2', 'tex/a\n.ktx2', 'tex/%0Aa.ktx2', 'tex/a%7F.ktx2', '%01.bin']) {
    assert.throws(() => dependencyRelPath(bad), /control characters/, JSON.stringify(bad));
  }
  for (const bad of ['%20../x.ktx2', '..%20/x.ktx2', 'tex/ a.ktx2', 'tex/a.ktx2%20', 'tex/%C2%A0a.ktx2']) {
    assert.throws(() => dependencyRelPath(bad), /whitespace/, JSON.stringify(bad));
  }
});

test('accepts encoded spaces, Unicode and literal percent signs that do not form an escape', () => {
  assert.equal(dependencyRelPath('tex/leaf%20a.ktx2'), 'tex/leaf a.ktx2');
  assert.equal(dependencyRelPath('%C3%A1rbol/%E6%9C%A8.ktx2'), 'árbol/木.ktx2');
  assert.equal(dependencyRelPath('tex/100%25_leaf.ktx2'), 'tex/100%_leaf.ktx2');
  assert.equal(dependencyRelPath('tex/%25zz.ktx2'), 'tex/%zz.ktx2', 'decoded % followed by non-hex is a plain character');
  // A raw % that is not a valid escape is malformed URI syntax (it must be written %25).
  assert.throws(() => dependencyRelPath('tex/100%_leaf.ktx2'), /invalid percent-encoding/);
});

test('readDependencies names the asset and reference for nested encodings and copies legit encoded names', async () => {
  const dir = tmpRoot();
  try {
    mkdirSync(join(dir, 'asset', 'tex'), { recursive: true });
    writeFileSync(join(dir, 'asset', 'tex', '100%_leaf.ktx2'), Buffer.alloc(12));
    writeFileSync(join(dir, 'asset', 'tex', 'árbol a.bin'), Buffer.alloc(20));
    const glb = join(dir, 'asset', 'x_LOD0.glb');
    for (const uri of ['tex/%252e%252e/x.ktx2', 'tex%252Fx.ktx2', 'tex/%255cx.ktx2', '%25%32%65%25%32%65/x.ktx2']) {
      await assert.rejects(readDependencies('veg.x', glb, { images: [{ uri }] }), (e) => {
        assert.equal(e.message, `veg.x: images[0].uri "${uri}": nested percent-encoding is not allowed`);
        return true;
      });
    }
    await assert.rejects(readDependencies('veg.x', glb, { buffers: [{ uri: 'tex/%252e%252e/geo.bin' }] }), /^Error: veg\.x: buffers\[0\]\.uri .*nested percent-encoding/);
    const ok = await readDependencies('veg.x', glb, { images: [{ uri: 'tex/100%25_leaf.ktx2' }], buffers: [{ uri: 'tex/%C3%A1rbol%20a.bin' }] });
    assert.deepEqual(ok.map((d) => [d.rel, d.bytes.byteLength]), [['tex/100%_leaf.ktx2', 12], ['tex/árbol a.bin', 20]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readDependencies reads relative external files and names the asset and dependency on failure', async () => {
  const dir = tmpRoot();
  try {
    mkdirSync(join(dir, 'asset', 'tex'), { recursive: true });
    writeFileSync(join(dir, 'asset', 'tex', 'a.ktx2'), Buffer.alloc(40));
    writeFileSync(join(dir, 'asset', 'geo.bin'), Buffer.alloc(16));
    writeFileSync(join(dir, 'outside.png'), Buffer.alloc(8));
    const glb = join(dir, 'asset', 'x_LOD0.glb');
    const ok = await readDependencies('veg.x', glb, { images: [{ uri: 'tex/a.ktx2' }], buffers: [{ uri: 'geo.bin' }] });
    assert.deepEqual(ok.map((d) => [d.kind, d.rel, d.bytes.byteLength]), [['image', 'tex/a.ktx2', 40], ['buffer', 'geo.bin', 16]]);
    await assert.rejects(readDependencies('veg.x', glb, { images: [{ uri: 'tex/missing.png' }] }), /veg\.x: images\[0\]\.uri "tex\/missing\.png": missing file/);
    await assert.rejects(readDependencies('veg.x', glb, { images: [{ uri: '../outside.png' }] }), /veg\.x: images\[0\]\.uri "\.\.\/outside\.png"/);
    await assert.rejects(readDependencies('veg.x', glb, { buffers: [{ uri: 'https://example.com/geo.bin' }] }), /veg\.x: buffers\[0\]\.uri .*scheme/);
    await assert.rejects(readDependencies('veg.x', glb, { buffers: [{ uri: '/etc/hostname' }] }), /buffers\[0\].*absolute/);
    await assert.rejects(readDependencies('veg.x', glb, { images: [{ uri: 'tex' }] }), /is not a file/);
    // A symlink inside the asset folder that points outside it is an escape, not a dependency.
    try {
      symlinkSync(join(dir, 'outside.png'), join(dir, 'asset', 'link.png'));
      await assert.rejects(readDependencies('veg.x', glb, { images: [{ uri: 'link.png' }] }), /outside the GLB's folder/);
    } catch (e) {
      if (e.code !== 'EPERM') throw e; // symlinks not permitted here (e.g. Windows without dev mode)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('external image sizes come from the dependency file; the entry still has no validation or art record', () => {
  const ktx2 = Buffer.alloc(48);
  Buffer.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]).copy(ktx2, 0);
  ktx2.writeUInt32LE(512, 20); ktx2.writeUInt32LE(512, 24);
  const glb = makeGlb((j) => ({ ...j, images: [...j.images, { name: 'leaf', uri: 'tex/leaf.ktx2' }] }));
  const { entry } = extraEntry('veg.x', glb, null, name, [{ kind: 'image', index: 1, uri: 'tex/leaf.ktx2', rel: 'tex/leaf.ktx2', bytes: new Uint8Array(ktx2) }]);
  assert.deepEqual(entry.lods[0].textures, [{ name: 'base', bytes: 64, px: [256, 128] }, { name: 'leaf', bytes: 48, px: [512, 512] }]);
  assert.equal(entry.validation, undefined);
  assert.equal(entry.art_review, undefined);
});

// --- output path safety -------------------------------------------------------------------------

/** A throwaway repository layout: <root>/repo/{apps/model-showroom/src, dist/runtime, assets}. */
function fakeRepo() {
  const root = tmpRoot();
  const repo = join(root, 'repo');
  const app = join(repo, 'apps', 'model-showroom');
  const runtime = join(repo, 'dist', 'runtime');
  mkdirSync(join(app, 'src'), { recursive: true });
  writeFileSync(join(app, 'src', 'main.ts'), '// source');
  mkdirSync(runtime, { recursive: true });
  writeFileSync(join(runtime, 'catalog.json'), '{}');
  mkdirSync(join(repo, 'assets'), { recursive: true });
  const ctx = (cwd = app) => ({
    cwd, repo, app,
    // stands in for `git check-ignore`: dist/ is ignored, everything else is source
    isIgnored: (p) => isInside(p, join(repo, 'dist')),
    protect: [{ path: runtime, what: 'source runtime package' }, { path: join(repo, 'assets'), what: 'asset recipes folder' }],
  });
  return { root, repo, app, runtime, ctx, done: () => rmSync(root, { recursive: true, force: true }) };
}

test('rejects --out . and --out .. (the app and its parent)', () => {
  const f = fakeRepo();
  try {
    assert.throws(() => checkOutDir('.', f.ctx()), (e) => e instanceof UnsafeOutputError && /showroom app folder/.test(e.message));
    assert.throws(() => checkOutDir('..', f.ctx()), /contains the showroom app folder/);
    assert.throws(() => checkOutDir('.', f.ctx(f.repo)), /repository root/);
  } finally { f.done(); }
});

test('rejects the repository root, the app root and any folder containing them', () => {
  const f = fakeRepo();
  try {
    assert.throws(() => checkOutDir(f.repo, f.ctx()), /it is the repository root/);
    assert.throws(() => checkOutDir(f.app, f.ctx()), /it is the showroom app folder/);
    assert.throws(() => checkOutDir(f.root, f.ctx()), /it contains the repository/);
    assert.throws(() => checkOutDir(resolve('/'), f.ctx()), /filesystem root|contains the repository/);
  } finally { f.done(); }
});

test('rejects outputs that overlap the runtime package or other sources', () => {
  const f = fakeRepo();
  try {
    assert.throws(() => checkOutDir(f.runtime, f.ctx()), /source runtime package/);
    assert.throws(() => checkOutDir(join(f.runtime, 'demo'), f.ctx()), /inside the source runtime package/);
    assert.throws(() => checkOutDir(join(f.repo, 'dist'), f.ctx()), /contains the source runtime package/);
    assert.throws(() => checkOutDir(join(f.app, 'src'), f.ctx()), /git does not ignore/);
    assert.throws(() => checkOutDir(join(f.app, 'demo-out'), f.ctx()), /git does not ignore/);
    assert.throws(() => checkOutDir(join(f.repo, 'assets', 'x'), f.ctx()), /asset recipes folder/);
  } finally { f.done(); }
});

test('rejects relative traversal that lands on a protected folder', () => {
  const f = fakeRepo();
  try {
    assert.throws(() => checkOutDir('src/../..', f.ctx()), /contains the showroom app folder/);
    assert.throws(() => checkOutDir('../../dist/runtime/../runtime', f.ctx()), /source runtime package/);
    assert.throws(() => checkOutDir('../model-showroom/./src/..', f.ctx()), /showroom app folder/);
    assert.throws(() => checkOutDir(join(f.root, 'outside', '..', 'repo'), f.ctx()), /repository root/);
  } finally { f.done(); }
});

test('rejects symlinks that point back into protected folders', (t) => {
  const f = fakeRepo();
  try {
    try {
      symlinkSync(f.repo, join(f.root, 'repo-link'), 'dir');
      symlinkSync(f.runtime, join(f.root, 'runtime-link'), 'dir');
      symlinkSync(join(f.app, 'src'), join(f.root, 'src-link'), 'dir');
    } catch (e) {
      if (e.code === 'EPERM') return t.skip('symlinks not permitted in this environment');
      throw e;
    }
    assert.throws(() => checkOutDir(join(f.root, 'repo-link'), f.ctx()), /repository root/);
    assert.throws(() => checkOutDir(join(f.root, 'runtime-link'), f.ctx()), /source runtime package/);
    assert.throws(() => checkOutDir(join(f.root, 'runtime-link', 'new'), f.ctx()), /inside the source runtime package/);
    assert.throws(() => checkOutDir(join(f.root, 'src-link'), f.ctx()), /git does not ignore/);
  } finally { f.done(); }
});

test('accepts a new or marked folder outside the repository and git-ignored folders inside it', () => {
  const f = fakeRepo();
  try {
    const ext = join(f.root, 'external', 'showroom-demo');
    assert.equal(checkOutDir(ext, f.ctx()), ext, 'new folder outside the repo');
    assert.equal(checkOutDir('../../../external/showroom-demo', f.ctx()), ext, 'relative from the app folder');
    mkdirSync(ext, { recursive: true });
    assert.equal(checkOutDir(ext, f.ctx()), ext, 'existing empty folder');
    writeFileSync(join(ext, 'index.html'), 'x');
    assert.throws(() => checkOutDir(ext, f.ctx()), /non-empty folder that this script did not create/);
    writeFileSync(join(ext, DEMO_MARKER), '');
    assert.equal(checkOutDir(ext, f.ctx()), ext, 'folder from an earlier run');
    assert.equal(checkOutDir(join(f.repo, 'dist', 'showroom-demo'), f.ctx()), join(f.repo, 'dist', 'showroom-demo'), 'git-ignored path in the repo');
    writeFileSync(join(f.root, 'a-file'), 'x');
    assert.throws(() => checkOutDir(join(f.root, 'a-file'), f.ctx()), /not a folder/);
  } finally { f.done(); }
});

test('isInside respects path boundaries instead of string prefixes', () => {
  assert.equal(isInside('/a/b/c', '/a/b'), true);
  assert.equal(isInside('/a/b', '/a/b'), true);
  assert.equal(isInside('/a/bc', '/a/b'), false);
  assert.equal(isInside('/a/..b', '/a'), true);
  assert.equal(isInside('/a', '/a/b'), false);
});

test('CLI refuses --out . before building or deleting anything', () => {
  const app = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const rt = tmpRoot();
  try {
    writeFileSync(join(rt, 'catalog.json'), '{"assets":[]}');
    const before = readdirSync(app).sort();
    const status = () => execFileSync('git', ['status', '--porcelain', '--', '.'], { cwd: app, encoding: 'utf8' });
    const statusBefore = status();
    for (const out of ['.', '..', '../..', 'src', 'tools']) {
      const r = spawnSync(process.execPath, ['tools/build-demo.mjs', '--out', out, '--runtime', rt], { cwd: app, encoding: 'utf8', env: { ...process.env, INIT_CWD: app } });
      assert.equal(r.status, 1, `--out ${out} must fail`);
      assert.match(r.stderr, /refusing --out/);
      assert.match(r.stderr, /Nothing was built or deleted/);
    }
    assert.deepEqual(readdirSync(app).sort(), before);
    assert.ok(existsSync(join(app, 'src', 'main.ts')));
    assert.equal(status(), statusBefore, 'git status of the app is unchanged');
  } finally {
    rmSync(rt, { recursive: true, force: true });
  }
});

test('findSymlinks lists every link in the runtime package, also nested and dangling ones', (t) => {
  const dir = tmpRoot();
  try {
    mkdirSync(join(dir, 'rt', 'assets', 'a'), { recursive: true });
    writeFileSync(join(dir, 'rt', 'catalog.json'), '{"assets":[]}');
    writeFileSync(join(dir, 'secret.txt'), 'secret');
    assert.deepEqual(findSymlinks(join(dir, 'rt')), []);
    try {
      symlinkSync(join(dir, 'secret.txt'), join(dir, 'rt', 'leak.json'));
      symlinkSync(dir, join(dir, 'rt', 'assets', 'a', 'up'), 'dir');
      symlinkSync(join(dir, 'gone.txt'), join(dir, 'rt', 'assets', 'dangling.glb'));
    } catch (e) {
      if (e.code === 'EPERM') return t.skip('symlinks not permitted in this environment');
      throw e;
    }
    assert.deepEqual(findSymlinks(join(dir, 'rt')).sort(), [
      join(dir, 'rt', 'assets', 'a', 'up'), join(dir, 'rt', 'assets', 'dangling.glb'), join(dir, 'rt', 'leak.json'),
    ].sort());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('extraIdCollisions finds --extra ids that are already packaged', () => {
  const catalog = { assets: [{ id: 'prop.d02.bench_a' }, { id: 'bld.a' }] };
  assert.deepEqual(extraIdCollisions(catalog, ['npc.man.casual_a']), []);
  assert.deepEqual(extraIdCollisions(catalog, ['prop.d02.bench_a', 'npc.man.casual_a', 'prop.d02.bench_a']), ['prop.d02.bench_a']);
  assert.deepEqual(extraIdCollisions({}, ['bld.a']), []);
});

test('CLI refuses a symlinked runtime package and a colliding --extra id before writing anything', (t) => {
  const app = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const dir = tmpRoot();
  try {
    const rt = join(dir, 'rt');
    mkdirSync(rt);
    writeFileSync(join(rt, 'catalog.json'), JSON.stringify({ assets: [{ id: 'prop.test_a' }] }));
    writeFileSync(join(dir, 'npc.glb'), makeGlb());
    const run = (...extra) => spawnSync(process.execPath, ['tools/build-demo.mjs', '--out', join(dir, 'out'), '--runtime', rt, ...extra], { cwd: app, encoding: 'utf8', env: { ...process.env, INIT_CWD: app } });

    const collide = run('--extra', `prop.test_a=${join(dir, 'npc.glb')}`);
    assert.equal(collide.status, 1);
    assert.match(collide.stderr, /--extra prop\.test_a would replace the packaged \(validated\) catalog entry/);
    assert.equal(existsSync(join(dir, 'out')), false);

    writeFileSync(join(dir, 'secret.txt'), 'secret');
    try {
      symlinkSync(join(dir, 'secret.txt'), join(rt, 'leak.json'));
    } catch (e) {
      if (e.code === 'EPERM') return t.skip('symlinks not permitted in this environment');
      throw e;
    }
    const linked = run();
    assert.equal(linked.status, 1);
    assert.match(linked.stderr, /contains symlinks/);
    assert.match(linked.stderr, /leak\.json/);
    assert.equal(existsSync(join(dir, 'out')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
