import { describe, expect, it } from 'vitest';
import { categoryGroups, filterAssets, formatBytes, formatCategory } from '../src/catalog/filter';
import { parseCatalog } from '../src/catalog/parse';

const mk = (id: string, name: string, category?: string) => ({ id, name, category, lods: [{ lod: 0, url: `assets/${id}/a.glb` }] });
const { assets } = parseCatalog({ schema: 'vyracto.asset-catalog/0.1', assets: [
  mk('prop.d02.bench_a', 'Cedar and precast bench', 'street_prop/bench'),
  mk('prop.d02.lamp_a', 'Street lamp', 'street_prop/lamp'),
  mk('bld.d02.coastal_a', 'Coastal mixed-use building A', 'building/mixed-use'),
  mk('npc.x', 'Someone'),
] }, 'http://h/runtime/catalog.json');

describe('filtering', () => {
  it('lists category groups', () => {
    expect(categoryGroups(assets)).toEqual(['building', 'street_prop', 'uncategorised']);
  });
  it('filters by group', () => {
    expect(filterAssets(assets, { query: '', group: 'street_prop' }).map((a) => a.id)).toEqual(['prop.d02.bench_a', 'prop.d02.lamp_a']);
  });
  it('searches name, id and category with all terms', () => {
    expect(filterAssets(assets, { query: 'BENCH', group: 'all' }).map((a) => a.id)).toEqual(['prop.d02.bench_a']);
    expect(filterAssets(assets, { query: 'd02 coastal', group: 'all' }).map((a) => a.id)).toEqual(['bld.d02.coastal_a']);
    expect(filterAssets(assets, { query: 'lamp', group: 'building' })).toEqual([]);
  });
  it('formats values', () => {
    expect(formatBytes(undefined)).toBe('not recorded');
    expect(formatBytes(3002744)).toBe('2.86 MB');
    expect(formatCategory('street_prop/bench')).toBe('street prop · bench');
  });
});
