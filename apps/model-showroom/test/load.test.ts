import { describe, expect, it } from 'vitest';
import { catalogUrlFrom, loadCatalog } from '../src/catalog/load';

const URL_ = 'http://localhost/runtime/catalog.json';
const fakeFetch = (status: number, body: string): typeof fetch =>
  (async () => new Response(body, { status })) as unknown as typeof fetch;

describe('loadCatalog', () => {
  it('treats a missing catalog (404) as an empty showroom, not an error', async () => {
    expect(await loadCatalog(URL_, fakeFetch(404, 'nope'))).toEqual({ kind: 'missing', url: URL_ });
  });

  it('reports server errors', async () => {
    const r = await loadCatalog(URL_, fakeFetch(500, ''));
    expect(r).toMatchObject({ kind: 'error', message: expect.stringMatching(/HTTP 500/) });
  });

  it('reports invalid JSON', async () => {
    const r = await loadCatalog(URL_, fakeFetch(200, '<!doctype html>'));
    expect(r).toMatchObject({ kind: 'error', message: 'Catalog is not valid JSON' });
  });

  it('reports a JSON document that is not a catalog', async () => {
    const r = await loadCatalog(URL_, fakeFetch(200, '{"foo":1}'));
    expect(r).toMatchObject({ kind: 'error', message: expect.stringMatching(/assets/) });
  });

  it('reports network failures', async () => {
    const r = await loadCatalog(URL_, (async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch);
    expect(r).toMatchObject({ kind: 'error', message: expect.stringMatching(/Failed to fetch/) });
  });

  it('parses an empty catalog', async () => {
    const r = await loadCatalog(URL_, fakeFetch(200, '{"schema":"vyracto.asset-catalog/0.1","assets":[]}'));
    expect(r.kind).toBe('ok');
    if (r.kind === 'ok') expect(r.catalog.assets).toEqual([]);
  });
});

describe('catalogUrlFrom', () => {
  const loc = (search = '') => ({ href: `http://host/showroom/index.html${search}`, search });
  const ok = (url: string) => ({ ok: true, url });
  it('defaults to runtime/catalog.json next to the app', () => {
    expect(catalogUrlFrom(loc())).toEqual(ok('http://host/showroom/runtime/catalog.json'));
  });
  it('uses the build-time setting', () => {
    expect(catalogUrlFrom(loc(), '/pkg/catalog.json')).toEqual(ok('http://host/pkg/catalog.json'));
  });
  it('trusts a build-time setting on another origin', () => {
    expect(catalogUrlFrom(loc(), 'https://cdn.example/c.json')).toEqual(ok('https://cdn.example/c.json'));
  });
  it('lets a same-origin ?catalog= override everything', () => {
    expect(catalogUrlFrom(loc('?catalog=/other/catalog.json'), '/pkg/catalog.json')).toEqual(ok('http://host/other/catalog.json'));
    expect(catalogUrlFrom(loc('?catalog=runtime2/catalog.json'))).toEqual(ok('http://host/showroom/runtime2/catalog.json'));
    expect(catalogUrlFrom(loc('?catalog=http://host/x/catalog.json'))).toEqual(ok('http://host/x/catalog.json'));
  });
  it.each([
    'https://evil.example/catalog.json',
    '//evil.example/catalog.json',
    '/\\evil.example/catalog.json',
    'https://host/catalog.json',
    'http://host:8080/catalog.json',
    'http://host.evil.example/catalog.json',
    'http://user@evil.example/catalog.json',
    'data:application/json,{"assets":[]}',
    'javascript:alert(1)',
    'blob:http://host/123',
    'file:///etc/passwd',
  ])('refuses ?catalog=%s and does not fall back to another source', (q) => {
    const r = catalogUrlFrom(loc(`?catalog=${encodeURIComponent(q)}`), '/pkg/catalog.json');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/origin/);
  });
  it('refuses an unparsable ?catalog=', () => {
    const r = catalogUrlFrom({ href: 'about:blank', search: '?catalog=x' });
    expect(r.ok).toBe(false);
  });
});
