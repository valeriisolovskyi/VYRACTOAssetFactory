import type { ShowroomAsset } from './types';

export interface AssetFilter {
  query: string;
  /** Category group (first category segment) or "all". */
  group: string;
}

export function categoryGroups(assets: readonly ShowroomAsset[]): string[] {
  return [...new Set(assets.map((a) => a.categoryGroup))].sort();
}

export function filterAssets(assets: readonly ShowroomAsset[], f: AssetFilter): ShowroomAsset[] {
  const terms = f.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return assets.filter((a) => {
    if (f.group !== 'all' && a.categoryGroup !== f.group) return false;
    if (terms.length === 0) return true;
    const hay = [a.id, a.name, a.category ?? '', a.district ?? '', a.description ?? ''].join(' ').toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}

export function formatBytes(n: number | undefined): string {
  if (n === undefined) return 'not recorded';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatCategory(c: string | undefined): string {
  return c ? c.split('/').map((s) => s.replace(/[_-]+/g, ' ')).join(' · ') : 'Uncategorised';
}
