import { defineConfig } from 'vite';

// The avatar runtime is imported from ../avatar-editor/src: dedupe three so both use one copy.
// base './' keeps the build relocatable (served under /district/ next to /editor/).
export default defineConfig({
  base: './',
  resolve: { dedupe: ['three'] },
  server: { port: 5192, fs: { allow: ['..'] } },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
});
