// node --experimental-strip-types tools/test-bench.ts   (pure bench helpers, no browser)
import assert from 'node:assert/strict';
import { isSoftwareRenderer, percentile, route, summarize, makeReport, BENCH_SCHEMA } from '../src/bench.ts';

// software renderers are recognised; real GPUs are not
for (const n of ['SwiftShader Device (Subzero)', 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)', 'llvmpipe (LLVM 15.0.7, 256 bits)', 'Microsoft Basic Render Driver'])
  assert.equal(isSoftwareRenderer(n), true, n);
for (const n of ['Intel(R) Iris(R) Xe Graphics', 'NVIDIA GeForce RTX 3060 Laptop GPU', 'AMD Radeon(TM) Graphics', 'Apple M2'])
  assert.equal(isSoftwareRenderer(n), false, n);

// percentiles (nearest-rank)
const s = Array.from({ length: 100 }, (_, i) => i + 1);
assert.equal(percentile(s, 50), 50);
assert.equal(percentile(s, 99), 99);
assert.equal(percentile(s, 100), 100);
assert.ok(Number.isNaN(percentile([], 50)));

// 1 % low = fps at the 99th-percentile frame time; avg fps from the mean interval
const frames = [...Array(99).fill(16), 100].map((interval) => ({ interval, cpu: 4, gpu: interval === 100 ? null : 8, calls: 300, triangles: 1e6 }));
const sum = summarize(frames);
assert.equal(sum.frames, 100);
assert.equal(sum.frame_ms.p99, 16);
assert.equal(sum.frame_ms.max, 100);
assert.equal(sum.avg_fps, Math.round((1000 / 16.84) * 100) / 100);
assert.equal(sum.low_1pct_fps, 62.5);
assert.deepEqual(sum.gpu_ms, { avg: 8, p95: 8, p99: 8, samples: 99 });
assert.equal(summarize(frames.map((f) => ({ ...f, gpu: null }))).gpu_ms, null, 'no GPU timer -> null, never 0');

// route is deterministic and covers street level and the rooftop orbit
assert.deepEqual(route(0), route(0));
assert.equal(route(0.25).eye[1], 1.7);
assert.equal(route(0.75).eye[1], 28);

// report labels software evidence
const env = { gpu: 'SwiftShader', software_renderer: true, user_agent: 'x', viewport: [960, 540] as [number, number], device_pixel_ratio: 1, tier: 'low', district: 'ne', gpu_timer: false };
const rep = makeReport(env, sum, {});
assert.equal(rep.schema, BENCH_SCHEMA);
assert.match(rep.evidence, /NOT GPU performance/);
assert.equal(makeReport({ ...env, software_renderer: false }, sum, {}).evidence, 'hardware-gpu');
console.log('bench helpers: all assertions passed');
