import { defineConfig } from 'vitest/config';

// Wardrobe data (index.json + GLBs) is read from public/wardrobe/ (git-ignored; filled by
// `npm run index -- <glb dir>`). base './' keeps the build relocatable (e.g. served under /editor/).
export default defineConfig({
  base: './',
  server: { port: 5190 },
  preview: { port: 5191 },
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
  test: { include: ['test/**/*.test.ts'], environment: 'node' },
});
