import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { runtimePlugin } from './tools/runtime-plugin.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

// Where the factory's runtime package lives. Default: the output of `node tools/package.mjs`.
const runtimeDir = resolve(process.cwd(), process.env.SHOWROOM_RUNTIME_DIR ?? resolve(repoRoot, 'dist', 'runtime'));

export default defineConfig({
  base: './',
  plugins: [
    runtimePlugin({
      runtimeDir,
      basisDir: resolve(here, 'node_modules', 'three', 'examples', 'jsm', 'libs', 'basis'),
      bundleRuntime: process.env.SHOWROOM_BUNDLE_RUNTIME === '1',
    }),
  ],
  server: { port: 5180 },
  preview: { port: 5181 },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1200,
    // vegetation.html: vegetation quality spike page (docs/vegetation-quality-spike.md)
    rollupOptions: { input: { main: resolve(here, 'index.html'), vegetation: resolve(here, 'vegetation.html') } },
  },
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
  },
});
