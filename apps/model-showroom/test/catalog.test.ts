import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkPackagePath, normalizeArtReviewStatus, normalizeValidationStatus, parseCatalog, resolvePackageUrl } from '../src/catalog/parse';

const CATALOG_URL = 'http://localhost:5180/runtime/catalog.json';
const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/catalog.m1-excerpt.json', import.meta.url), 'utf8'));
const entry = (over: Record<string, unknown> = {}) => ({
  id: 'prop.test_a',
  name: 'Test prop',
  category: 'street_prop/test',
  lods: [{ lod: 0, url: 'assets/prop.test_a/prop_test_a_LOD0.abc.glb', bytes: 1000, triangles: 12 }],
  validation: { status: 'pass', errors: 0, warnings: 1 },
  art_review: { status: 'pending' },
  ...over,
});
const catalogOf = (...assets: unknown[]) => ({ schema: 'vyracto.asset-catalog/0.1', assets });

describe('parseCatalog with a real factory catalog excerpt', () => {
  const c = parseCatalog(fixture(), CATALOG_URL);

  it('reads every entry without issues', () => {
    expect(c.issues).toEqual([]);
    expect(c.assets.map((a) => a.id)).toEqual(['bld.d02.coastal_a', 'prop.d02.bench_a']);
    expect(c.schema).toBe('vyracto.asset-catalog/0.1');
  });

  it('copies metadata from the catalog', () => {
    const bench = c.assets.find((a) => a.id === 'prop.d02.bench_a')!;
    expect(bench.name).toBe('Cedar and precast bench');
    expect(bench.categoryGroup).toBe('street_prop');
    expect(bench.dimensions).toEqual({ widthX: 2, heightY: 0.9, depthZ: 0.577 });
    expect(bench.triangles).toBe(168);
    expect(bench.lods.map((l) => l.lod)).toEqual([0, 1]);
    expect(bench.glbUrl).toBe('http://localhost:5180/runtime/assets/prop.d02.bench_a/prop_d02_bench_a_LOD0.c68cefcdb9.glb');
    expect(bench.textures.length).toBeGreaterThan(0);
    expect(bench.engineSuggestedId).toBe('prop.bench');
  });

  it('does not invent fields the factory does not provide', () => {
    const bench = c.assets.find((a) => a.id === 'prop.d02.bench_a')!;
    expect(bench.description).toBeUndefined();
    expect(bench.thumbnailUrl).toBeUndefined(); // no previews for props in M1
    expect(bench.animations).toBeUndefined(); // M1 catalogs predate the animations field
    const bld = c.assets.find((a) => a.id === 'bld.d02.coastal_a')!;
    expect(bld.thumbnailUrl).toBe('http://localhost:5180/runtime/assets/bld.d02.coastal_a/preview/hero.jpg');
  });
});

describe('empty and malformed catalogs', () => {
  it('accepts an empty catalog', () => {
    const c = parseCatalog(catalogOf(), CATALOG_URL);
    expect(c.assets).toEqual([]);
    expect(c.issues).toEqual([]);
  });

  it('throws when the document is not a catalog', () => {
    expect(() => parseCatalog([], CATALOG_URL)).toThrow(/not a JSON object/);
    expect(() => parseCatalog({ assets: 'x' }, CATALOG_URL)).toThrow(/no "assets" array/);
  });

  it('warns about unknown or missing schema versions', () => {
    expect(parseCatalog({ assets: [] }, CATALOG_URL).issues[0]?.message).toMatch(/schema/);
    expect(parseCatalog({ schema: 'other/2', assets: [] }, CATALOG_URL).issues[0]?.message).toMatch(/Unknown catalog schema/);
  });

  it('skips entries without id or LOD0 and reports them', () => {
    const c = parseCatalog(catalogOf({ name: 'no id' }, entry({ id: 'x.nolod', lods: [] }), 42, entry()), CATALOG_URL);
    expect(c.assets.map((a) => a.id)).toEqual(['prop.test_a']);
    expect(c.issues.filter((i) => i.level === 'error')).toHaveLength(3);
  });

  it('skips duplicate ids', () => {
    const c = parseCatalog(catalogOf(entry(), entry()), CATALOG_URL);
    expect(c.assets).toHaveLength(1);
    expect(c.issues[0]?.message).toMatch(/duplicate/);
  });

  it('falls back to the id when there is no name and says so', () => {
    const c = parseCatalog(catalogOf(entry({ name: undefined })), CATALOG_URL);
    expect(c.assets[0]?.name).toBe('prop.test_a');
    expect(c.assets[0]?.nameRecorded).toBe(false);
    expect(c.issues[0]?.level).toBe('warning');
  });
});

describe('asset paths', () => {
  it.each([
    ['', /missing/],
    [undefined, /missing/],
    ['https://evil.example/x.glb', /absolute URL/],
    ['//cdn.example/x.glb', /absolute URL/],
    ['/etc/x.glb', /root-relative/],
    ['assets/../../secret.glb', /"\.\."/],
    ['assets/%2e%2e/%2e%2e/secret.glb', /"\.\."/],
    ['assets/%2E%2E/x.glb', /"\.\."/],
    ['assets/./x.glb', /"\.\."/],
    ['assets/%E0%A4%A/x.glb', /percent-encoding/],
    ['assets\\x.glb', /backslash/],
    ['assets/x.gltf', /expected \.glb/],
  ])('rejects %s', (path, msg) => {
    expect(checkPackagePath(path, ['.glb'])).toMatch(msg);
  });

  // Encoded separators, NUL and nested encodings must not survive inside a decoded segment.
  it.each([
    ['assets/%2e%2e%2fsecret.glb', /separator or NUL/],
    ['assets/%2e%2e%5csecret.glb', /separator or NUL/],
    ['assets/%2Fsecret.glb', /separator or NUL/],
    ['assets/%2fsecret.glb', /separator or NUL/],
    ['assets/%5Csecret.glb', /separator or NUL/],
    ['assets/%5csecret.glb', /separator or NUL/],
    ['assets/a%00.glb', /separator or NUL/],
    ['assets/%2E%2e%2F%2e%2E%2Fsecret.glb', /separator or NUL/],
    ['assets/%252e%252e/secret.glb', /nested percent-encoding/],
    ['assets/%252F/secret.glb', /nested percent-encoding/],
    ['assets/%255c..%255csecret.glb', /nested percent-encoding/],
    ['assets/%25%32%65%25%32%65/secret.glb', /nested percent-encoding/],
    ['assets/%2E/x.glb', /"\.\."/],
    ['assets/%e/x.glb', /percent-encoding/],
    ['assets/%zz/x.glb', /percent-encoding/],
    ['assets/x.glb%', /percent-encoding/],
  ])('rejects encoded traversal %s', (path, msg) => {
    expect(checkPackagePath(path, ['.glb'])).toMatch(msg);
    // and the parser never turns it into an asset
    expect(parseCatalog(catalogOf(entry({ lods: [{ lod: 0, url: path }] })), CATALOG_URL).assets).toEqual([]);
  });

  // URL parsing strips tabs/newlines and trims edge spaces, so these would be requested as "..".
  it.each([
    ['..\t/secret.glb', /control characters/],
    ['..\n/secret.glb', /control characters/],
    ['..\r/secret.glb', /control characters/],
    ['assets/..\t/..\t/secret.glb', /control characters/],
    ['assets/%09../secret.glb', /control characters/],
    ['assets/..%0a/secret.glb', /control characters/],
    ['assets/..%7f/secret.glb', /control characters/],
    ['\tassets/x.glb', /control characters/],
    [' ../secret.glb', /whitespace/],
    ['assets/.. /secret.glb', /whitespace/],
    ['assets/..%20/secret.glb', /whitespace/],
    ['assets/%20../secret.glb', /whitespace/],
    ['assets/x.glb ', /whitespace/],
  ])('rejects control character / edge whitespace %j', (path, msg) => {
    expect(checkPackagePath(path, ['.glb'])).toMatch(msg);
    expect(parseCatalog(catalogOf(entry({ lods: [{ lod: 0, url: path }] })), CATALOG_URL).assets).toEqual([]);
  });

  it('keeps legitimate percent-encoded file names (spaces, Unicode, a literal percent sign)', () => {
    for (const path of ['assets/tree%20a/leaf%20atlas.glb', 'assets/%C3%A1rbol/%E6%9C%A8_LOD0.glb', 'assets/a/100%25_LOD0.glb', 'assets/a/%7Etilde.glb']) {
      expect(checkPackagePath(path, ['.glb'])).toBeNull();
    }
    expect(resolvePackageUrl('assets/tree%20a/leaf%20atlas.glb', CATALOG_URL)).toBe('http://localhost:5180/runtime/assets/tree%20a/leaf%20atlas.glb');
    expect(resolvePackageUrl('assets/%C3%A1rbol/%E6%9C%A8_LOD0.glb', CATALOG_URL)).toBe('http://localhost:5180/runtime/assets/%C3%A1rbol/%E6%9C%A8_LOD0.glb');
    const c = parseCatalog(catalogOf(entry({ lods: [{ lod: 0, url: 'assets/%C3%A1rbol/%E6%9C%A8_LOD0.glb' }] })), CATALOG_URL);
    expect(c.assets[0]?.glbUrl).toBe('http://localhost:5180/runtime/assets/%C3%A1rbol/%E6%9C%A8_LOD0.glb');
  });

  it('accepts package-relative GLB paths', () => {
    expect(checkPackagePath('assets/a.b/a_LOD0.0123456789.glb', ['.glb'])).toBeNull();
  });

  it('an asset whose only GLB path is invalid is skipped, not shown', () => {
    const c = parseCatalog(catalogOf(entry({ lods: [{ lod: 0, url: '../outside.glb' }] })), CATALOG_URL);
    expect(c.assets).toEqual([]);
    expect(c.issues.map((i) => i.message).join(' ')).toMatch(/LOD0/);
  });

  it('never resolves a URL outside the catalog directory', () => {
    expect(() => resolvePackageUrl('assets/%2e%2e/%2e%2e/x.glb', CATALOG_URL)).toThrow(/outside/);
    expect(resolvePackageUrl('assets/a/b.glb', CATALOG_URL)).toBe('http://localhost:5180/runtime/assets/a/b.glb');
  });

  it('skips an asset whose LOD0 path escapes through percent-encoded dots', () => {
    const c = parseCatalog(catalogOf(entry({ lods: [{ lod: 0, url: 'assets/%2e%2e/%2e%2e/secret.glb' }] })), CATALOG_URL);
    expect(c.assets).toEqual([]);
  });

  it('keeps the asset but drops an invalid preview path', () => {
    const c = parseCatalog(catalogOf(entry({ previews: ['http://x/y.jpg'] })), CATALOG_URL);
    expect(c.assets[0]?.thumbnailUrl).toBeUndefined();
    expect(c.issues[0]?.message).toMatch(/preview/);
  });
});

describe('technical validation and art review stay separate', () => {
  it('maps factory validation states', () => {
    expect(normalizeValidationStatus('pass')).toBe('passed');
    expect(normalizeValidationStatus('fail')).toBe('failed');
    expect(normalizeValidationStatus('pending')).toBe('pending');
    expect(normalizeValidationStatus(undefined)).toBe('not_recorded');
    expect(normalizeValidationStatus('weird')).toBe('not_recorded');
  });

  it('maps art review states', () => {
    expect(normalizeArtReviewStatus('approved')).toBe('approved');
    expect(normalizeArtReviewStatus('pending')).toBe('pending');
    expect(normalizeArtReviewStatus('rejected')).toBe('rejected');
    expect(normalizeArtReviewStatus(undefined)).toBe('not_recorded');
    // A validation word in the art field is not an approval.
    expect(normalizeArtReviewStatus('pass')).toBe('not_recorded');
  });

  it('passed validation never implies art approval', () => {
    const c = parseCatalog(catalogOf(entry({ art_review: undefined })), CATALOG_URL);
    expect(c.assets[0]?.validation.status).toBe('passed');
    expect(c.assets[0]?.artReview.status).toBe('not_recorded');
  });

  it('art approval and failed validation are reported as they are', () => {
    const c = parseCatalog(catalogOf(entry({ validation: { status: 'fail', errors: 3 }, art_review: { status: 'approved', reviewer: 'Val' } })), CATALOG_URL);
    expect(c.assets[0]?.validation).toMatchObject({ status: 'failed', errors: 3 });
    expect(c.assets[0]?.artReview).toMatchObject({ status: 'approved', reviewer: 'Val' });
  });
});

describe('animations metadata', () => {
  it('reads clip records written by tools/package.mjs', () => {
    const c = parseCatalog(catalogOf(entry({ animations: [{ name: 'idle', duration_s: 5.042, channels: 159 }, { name: 'walk', duration_s: 1.375 }] })), CATALOG_URL);
    expect(c.assets[0]?.animations).toEqual([{ name: 'idle', durationS: 5.042 }, { name: 'walk', durationS: 1.375 }]);
  });

  it('distinguishes "no clips" from "not recorded"', () => {
    expect(parseCatalog(catalogOf(entry({ animations: [] })), CATALOG_URL).assets[0]?.animations).toEqual([]);
    expect(parseCatalog(catalogOf(entry()), CATALOG_URL).assets[0]?.animations).toBeUndefined();
  });
});
