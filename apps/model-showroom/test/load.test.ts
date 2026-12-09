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
  it('defaults to runtime/catalog.json next to the app', () => {
    expect(catalogUrlFrom(loc())).toBe('http://host/showroom/runtime/catalog.json');
  });
  it('uses the build-time setting', () => {
    expect(catalogUrlFrom(loc(), '/pkg/catalog.json')).toBe('http://host/pkg/catalog.json');
  });
  it('lets ?catalog= override everything', () => {
    expect(catalogUrlFrom(loc('?catalog=/other/catalog.json'), '/pkg/catalog.json')).toBe('http://host/other/catalog.json');
  });
});
