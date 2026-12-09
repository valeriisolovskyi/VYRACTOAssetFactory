// Fetches the catalog. A missing catalog (404) is the normal "nothing packaged yet" case and
// yields an empty catalog; any other failure is an error the UI shows.
import { parseCatalog } from './parse';
import type { Catalog } from './types';

export const DEFAULT_CATALOG_PATH = 'runtime/catalog.json';

export type CatalogResult =
  | { kind: 'ok'; catalog: Catalog }
  | { kind: 'missing'; url: string }
  | { kind: 'error'; url: string; message: string };

/** Catalog location: ?catalog=<url> wins, then VITE_SHOWROOM_CATALOG, then runtime/catalog.json. */
export function catalogUrlFrom(location: { href: string; search: string }, envValue?: string): string {
  const fromQuery = new URLSearchParams(location.search).get('catalog');
  const path = fromQuery || envValue || DEFAULT_CATALOG_PATH;
  return new URL(path, location.href).href;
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
