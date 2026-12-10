import { describe, expect, it } from 'vitest';
import {
  changeBody,
  defaultConfig,
  figureBody,
  fitsNatively,
  hiddenZoneKeys,
  optionsFor,
  parseConfig,
  parseIndex,
  slotForBone,
  variantFor,
  zoneMask,
} from '../src/core/wardrobe';

const raw = {
  bodies: [
    { id: 'body.man.a', label: 'A', url: 'glb/body_man_a.glb' },
    { id: 'body.woman.a', label: 'W', url: 'glb/body_woman_a.glb' },
  ],
  items: [
    { id: 'item.top.tee.man_a', logical: 'item.top.tee', slot: 'top', body: 'body.man.a', url: 'glb/t1.glb', tint: [0.9, 0.9, 0.9] },
    { id: 'item.top.tee.woman_a', logical: 'item.top.tee', slot: 'top', body: 'body.woman.a', url: 'glb/t2.glb' },
    { id: 'item.top.blouse.woman_a', logical: 'item.top.blouse', slot: 'top', body: 'body.woman.a', url: 'glb/b.glb' },
    { id: 'item.bottom.jeans.man_a', logical: 'item.bottom.jeans', slot: 'bottom', body: 'body.man.a', url: 'glb/j.glb' },
    { id: 'hair.bob.woman_a', logical: 'hair.bob', slot: 'hair', body: 'body.woman.a', url: 'glb/h.glb' },
  ],
};

describe('index', () => {
  const idx = parseIndex(raw);
  it('rejects unsafe urls', () => {
    for (const url of ['../x.glb', '/abs.glb', 'https://e.com/a.glb', 'glb/../../x.glb', 'a.gltf'])
      expect(() => parseIndex({ bodies: [{ id: 'body.man.a', url }] })).toThrow();
  });
  it('rejects items for unknown bodies and bad slots', () => {
    expect(() => parseIndex({ ...raw, items: [{ ...raw.items[0], body: 'body.x.y' }] })).toThrow();
    expect(() => parseIndex({ ...raw, items: [{ ...raw.items[0], slot: 'cape' }] })).toThrow();
  });
  it('offers every item on every body (no gender filter), preferring the native variant', () => {
    const opts = optionsFor(idx, 'body.man.a', 'top').map((o) => o.id);
    expect(opts).toEqual(['item.top.tee.man_a', 'item.top.blouse.woman_a']);
    expect(optionsFor(idx, 'body.woman.a', 'top').map((o) => o.id)).toEqual(['item.top.tee.woman_a', 'item.top.blouse.woman_a']);
    expect(optionsFor(idx, 'body.man.a', 'hair').map((o) => o.id)).toEqual(['hair.bob.woman_a']);
    expect(fitsNatively(idx, 'item.top.blouse', 'body.man.a')).toBe(false);
    expect(variantFor(idx, 'item.top.blouse', 'body.man.a')?.id).toBe('item.top.blouse.woman_a');
    expect(variantFor(idx, 'nope', 'body.man.a')).toBeNull();
  });
});

describe('config', () => {
  const idx = parseIndex(raw);
  it('defaults fill mandatory slots and hair', () => {
    const c = defaultConfig(idx);
    expect(c.body).toBe('body.man.a');
    expect(c.outfit.top?.item).toBe('item.top.tee');
    expect(c.outfit.bottom?.item).toBe('item.bottom.jeans');
    expect(c.outfit.hair?.item).toBe('hair.bob');
  });
  it('keeps the whole outfit when the body changes', () => {
    const c = defaultConfig(idx);
    c.outfit.top = { item: 'item.top.blouse', color: '#ff0000', size: 'XL' };
    const { config, dropped } = changeBody(idx, c, 'body.woman.a');
    expect(dropped).toEqual([]);
    expect(config.body).toBe('body.woman.a');
    expect(config.outfit.top).toEqual({ item: 'item.top.blouse', color: '#ff0000', size: 'XL' });
  });
  it('parses hostile configs into safe defaults', () => {
    const c = parseConfig(idx, {
      schema: 'vyracto.avatar-config',
      schemaVersion: 1,
      body: 'body.zzz',
      outfit: { top: { item: 'item.top.blouse', color: 'red;}', size: 'XXXL' }, cape: { item: 'x' }, bottom: { item: '../evil' } },
      hairColor: '#ABCDEF',
    });
    expect(c.body).toBe('body.man.a');
    expect(c.outfit.top).toEqual({ item: 'item.top.blouse', color: null, size: 'M' });
    expect(c.outfit.bottom?.item).toBe('item.bottom.jeans');
    expect(c.hairColor).toBe('#abcdef');
    expect(parseConfig(idx, { schema: 'vyracto.avatar-config', schemaVersion: 1, body: 'body.man.a', height: 9 }).height).toBe(1.12);
    expect(parseConfig(idx, { schema: 'vyracto.avatar-config', schemaVersion: 1, body: 'body.man.a', height: 'x' }).height).toBe(1);
    expect(() => parseConfig(idx, { schema: 'x' })).toThrow();
  });
  it('removes optional slots set to null only', () => {
    const c = parseConfig(idx, { schema: 'vyracto.avatar-config', schemaVersion: 1, body: 'body.man.a', outfit: { hair: null, top: null } });
    expect(c.outfit.hair).toBeUndefined();
    expect(c.outfit.top).toBeDefined();
  });
});

describe('zones', () => {
  it('builds a hide mask from item hide lists', () => {
    const hidden = hiddenZoneKeys([{ spine_02: [0, 1] }, undefined, { thigh_l: [5] }]);
    const m = zoneMask([['spine_02', 0], ['spine_02', 2], ['thigh_l', 5], ['head', 0]], hidden);
    expect(Array.from(m.slice(0, 4))).toEqual([1, 0, 1, 0]);
    expect(m.length).toBe(512);
  });
  it('maps body bones to slots', () => {
    expect(slotForBone('head')).toBe('hair');
    expect(slotForBone('neck_01')).toBe('hair');
    expect(slotForBone('foot_l')).toBe('feet');
    expect(slotForBone('calf_r')).toBe('bottom');
    expect(slotForBone('spine_02')).toBe('top');
    expect(slotForBone('hand_l')).toBe('top');
  });
});

describe('figure bodies', () => {
  const idx = parseIndex({
    items: [
      { id: 'body.man.a', role: 'body', file: 'a.glb' },
      { id: 'body.man.a.heavy', role: 'body', file: 'ah.glb', figure: 'heavy', base_body: 'body.man.a' },
      { id: 'body.man.b', role: 'body', file: 'b.glb' },
      { id: 'item.top.tee.man_a', role: 'item', logical: 'item.top.tee', slot: 'top', body: 'body.man.a', file: 't.glb' },
      { id: 'item.top.tee.man_a_heavy', role: 'item', logical: 'item.top.tee', slot: 'top', body: 'body.man.a.heavy', file: 'th.glb' },
      { id: 'hair.fade.man_b', role: 'item', logical: 'hair.fade', slot: 'hair', body: 'body.man.b', file: 'hb.glb' },
      { id: 'hair.fade.man_a', role: 'item', logical: 'hair.fade', slot: 'hair', body: 'body.man.a', file: 'ha.glb' },
    ],
  });
  it('reads the factory index format with figure/base_body', () => {
    expect(idx.bodies.map((b) => [b.id, b.base, b.figure])).toEqual([
      ['body.man.a', 'body.man.a', 'base'],
      ['body.man.a.heavy', 'body.man.a', 'heavy'],
      ['body.man.b', 'body.man.b', 'base'],
    ]);
    expect(figureBody(idx, 'body.man.a', 'heavy')).toBe('body.man.a.heavy');
    expect(figureBody(idx, 'body.man.b', 'heavy')).toBe('body.man.b');
  });
  it('uses the figure variant, else the base body variant, else any', () => {
    expect(variantFor(idx, 'item.top.tee', 'body.man.a.heavy')?.id).toBe('item.top.tee.man_a_heavy');
    expect(variantFor(idx, 'hair.fade', 'body.man.a.heavy')?.id).toBe('hair.fade.man_a');
    expect(fitsNatively(idx, 'hair.fade', 'body.man.a.heavy')).toBe(true);
    expect(variantFor(idx, 'item.top.tee', 'body.man.b')?.id).toBe('item.top.tee.man_a');
  });
});
