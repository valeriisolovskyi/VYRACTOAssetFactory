// Unit tests for tools/lib/glb-info.mjs (animation clips recorded in the catalog by package.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Document, NodeIO } from '@gltf-transform/core';
import { readGlbJson, glbAnimations } from '../lib/glb-info.mjs';

async function glbWithClips(clips) {
  const doc = new Document();
  const buf = doc.createBuffer();
  const node = doc.createNode('root');
  doc.createScene().addChild(node);
  for (const [name, end] of clips) {
    const input = doc.createAccessor().setType('SCALAR').setArray(new Float32Array([0, end / 2, end])).setBuffer(buf);
    const output = doc.createAccessor().setType('VEC3').setArray(new Float32Array(9)).setBuffer(buf);
    const sampler = doc.createAnimationSampler().setInput(input).setOutput(output);
    const channel = doc.createAnimationChannel().setTargetNode(node).setTargetPath('translation').setSampler(sampler);
    doc.createAnimation(name).addSampler(sampler).addChannel(channel);
  }
  return new NodeIO().writeBinary(doc);
}

test('lists clip names and durations from the GLB JSON', async () => {
  const glb = await glbWithClips([['idle', 4], ['walk', 1.1]]);
  const clips = glbAnimations(readGlbJson(glb));
  assert.deepEqual(clips, [
    { name: 'idle', duration_s: 4, channels: 1 },
    { name: 'walk', duration_s: 1.1, channels: 1 },
  ]);
});

test('static asset has no clips', async () => {
  const glb = await glbWithClips([]);
  assert.deepEqual(glbAnimations(readGlbJson(glb)), []);
});

test('rejects data that is not a GLB', () => {
  assert.throws(() => readGlbJson(new TextEncoder().encode('{"asset":{"version":"2.0"}}')), /not a GLB/);
});
