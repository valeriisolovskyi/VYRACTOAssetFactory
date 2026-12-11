// node --experimental-strip-types tools/test-lod-select.ts   (InstanceField LOD + culling telemetry)
import assert from 'node:assert/strict';
import { selectLevels, tallyFrame } from '../src/lod-select.ts';

const cam = { x: 0, y: 1.7, z: 0 };
const limits: [number, number, number] = [10, 30, 100];
const ahead = (x: number, _y: number, z: number, r: number) => z + r > 0 && Math.abs(x) < z + r + 5; // crude frustum: looking +z
const P = (z: number, x = 0) => ({ x, y: 0, z, scale: 1 });
// trees at 5 m (LOD0), 20 m (LOD1), 50 m (LOD2), 150 m (beyond cull), one behind the camera near the
// player (shadow-only), one far behind (culled)
const trees = [P(5), P(20), P(50), P(150), P(-3), P(-60)];
const st = selectLevels(trees, 0, 2, cam, limits, 3, ahead, true, { x: 0, y: 0, z: 0 }, 10);
assert.deepEqual([...st.level], [0, 1, 2, -1, 0, -1]);
assert.deepEqual([...st.shadowOnly], [0, 0, 0, 0, 1, 0]);

// props: no shadow-only rule, and an asset with only 2 levels clamps far ones to level 1
const props = [P(5), P(50), P(-3)];
const sp = selectLevels(props, 0, 0.5, cam, limits, 2, ahead, false, { x: 0, y: 0, z: 0 }, 10);
assert.deepEqual([...sp.level], [0, 1, -1]);

const t = tallyFrame([
  { category: 'tree', sel: st, levelTris: [20000, 6000, 800], levelParts: [2, 2, 1] },
  { category: 'prop', sel: sp, levelTris: [1500, 300], levelParts: [1, 1] },
]);
assert.deepEqual(t.byCategory.tree, { visible: [1, 1, 1], shadowOnly: [1, 0, 0], culled: 2, triangles: 2 * 20000 + 6000 + 800 });
assert.deepEqual(t.byCategory.prop, { visible: [1, 1], shadowOnly: [0, 0], culled: 1, triangles: 1500 + 300 });
assert.deepEqual([t.total, t.visible, t.shadowOnly, t.culled], [9, 5, 1, 3]);
assert.equal(t.triangles, 2 * 20000 + 6000 + 800 + 1800, 'triangles from the active LOD geometries, not LOD0 x placements');
assert.equal(t.estimatedDrawCalls, 2 + 2 + 1 + 1 + 1, 'one per non-empty (asset, level, part)');

// everything culled: zero triangles and draw calls, nothing visible
const none = selectLevels(trees, 0, 2, { x: 0, y: 1.7, z: 1000 }, limits, 3, () => false, true, { x: 0, y: 0, z: 1000 }, 10);
const tn = tallyFrame([{ category: 'tree', sel: none, levelTris: [1, 1, 1], levelParts: [1, 1, 1] }]);
assert.deepEqual([tn.visible, tn.culled, tn.triangles, tn.estimatedDrawCalls], [0, 6, 0, 0]);
// multiple materials: a building split into 3 parts (3 InstancedMeshes per level) with instances
// spread over all three LOD levels; triangles = sum of the parts of the active level, calls = parts
const blds = [P(5), P(6), P(20), P(50), P(55), P(56)];
const sb = selectLevels(blds, 0, 5, cam, limits, 3, ahead, true, { x: 0, y: 0, z: 0 }, 10);
assert.deepEqual([...sb.level], [0, 0, 1, 2, 2, 2]);
const partsTris = [[9000, 3000, 500], [1800, 600, 100], [200, 80, 20]]; // rows = LOD levels, columns = material parts [facade, glass, trim]
const tb = tallyFrame([{ category: 'building', sel: sb, levelTris: partsTris.map((l) => l.reduce((a, b) => a + b, 0)), levelParts: [3, 3, 3] }]);
assert.deepEqual(tb.byCategory.building!.visible, [2, 1, 3]);
assert.equal(tb.triangles, 2 * 12500 + 1 * 2500 + 3 * 300);
assert.equal(tb.estimatedDrawCalls, 9, '3 non-empty levels x 3 material parts');
console.log('lod-select: all assertions passed');
