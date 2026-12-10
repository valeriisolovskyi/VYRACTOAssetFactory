// Fetches the catalog. A missing catalog (404) is the normal "nothing packaged yet" case and
// yields an empty catalog; any other failure is an error the UI shows.
import { parseCatalog } from './parse';
import type { Catalog } from './types';

export const DEFAULT_CATALOG_PATH = 'runtime/catalog.json';

export type CatalogResult =
  | { kind: 'ok'; catalog: Catalog }
  | { kind: 'missing'; url: string }
  | { kind: 'error'; url: string; message: string };

export type CatalogUrl = { ok: true; url: string } | { ok: false; url: string; message: string };

/**
 * Catalog location: ?catalog=<url> wins, then VITE_SHOWROOM_CATALOG, then runtime/catalog.json.
 * Anyone can craft a link, so ?catalog= must stay on the page's own origin (http/https only);
 * a cross-origin or non-http value is refused instead of fetched. The build-time setting is
 * trusted and may point anywhere.
 */
export function catalogUrlFrom(location: { href: string; search: string }, envValue?: string): CatalogUrl {
  const fromQuery = new URLSearchParams(location.search).get('catalog');
  if (fromQuery) {
    let resolved: URL;
    try {
      resolved = new URL(fromQuery, location.href);
    } catch {
      return { ok: false, url: fromQuery, message: '?catalog= is not a valid URL' };
    }
    const page = new URL(location.href);
    if (!/^https?:$/.test(resolved.protocol) || resolved.origin !== page.origin) {
      return {
        ok: false,
        url: resolved.href,
        message: `?catalog= must be on this page's origin (${page.origin}); refusing ${resolved.origin === 'null' ? resolved.protocol : resolved.origin}`,
      };
    }
    return { ok: true, url: resolved.href };
  }
  return { ok: true, url: new URL(envValue || DEFAULT_CATALOG_PATH, location.href).href };
}

export async function loadCatalog(url: string, fetchImpl: typeof fetch = fetch): Promise<CatalogResult> {
  let res: Response;
  try {
    res = await fetchImpl(url, { cache: 'no-cache' });
  } catch (e) {
    return { kind: 'error', url, message: `Could not reach the catalog: ${(e as Error).message}` };
  }
  if (res.status === 404) return { kind: 'missing', url };
  if (!res.ok) return { kind: 'error', url, message: `Catalog request failed: HTTP ${res.status}` };
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    return { kind: 'error', url, message: 'Catalog is not valid JSON' };
  }
  try {
    return { kind: 'ok', catalog: parseCatalog(json, url) };
  } catch (e) {
    return { kind: 'error', url, message: (e as Error).message };
  }
}
