// Vite plugin that connects the showroom to the factory's runtime package without copying or
// re-describing any asset:
//
//   /runtime/*  -> files of the runtime package (default <repo>/dist/runtime, written by
//                  tools/package.mjs). Missing files answer 404, never the SPA index.html, so a
//                  missing GLB or catalog is reported as missing.
//   /basis/*    -> the Basis Universal transcoder shipped with three.js (needed by KTX2Loader).
//
// `vite build` copies the transcoder into the output. The runtime package is copied only when
// SHOWROOM_BUNDLE_RUNTIME=1, so a production build does not freeze a snapshot of the catalog
// unless asked to.
import { createReadStream } from 'node:fs';
import { cp, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, join, normalize, resolve, sep } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';

const TYPES: Record<string, string> = {
  '.json': 'application/json',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.ktx2': 'image/ktx2',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.js': 'text/javascript',
  '.wasm': 'application/wasm',
};

export interface RuntimePluginOptions {
  /** Absolute path of the runtime package directory (contains catalog.json). */
  runtimeDir: string;
  /** Directory of three/examples/jsm/libs/basis. */
  basisDir: string;
  /** Copy the runtime package into the build output. */
  bundleRuntime: boolean;
}

/** Resolves a URL path below `root`; returns null for anything that escapes it. */
export function resolveInside(root: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0] ?? '');
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const target = normalize(join(root, decoded));
  const base = normalize(root.endsWith(sep) ? root : root + sep);
  return target.startsWith(base) ? target : null;
}

/**
 * resolveInside plus a symlink check: the real path of an existing file must stay below the real
 * path of `root`. Returns 'bad' for a lexical escape, 'outside' when a symlink leads out of the
 * package, 'missing' when there is no such file, otherwise the real path to read.
 */
export async function resolveServedFile(root: string, urlPath: string): Promise<{ file: string } | { error: 'bad' | 'outside' | 'missing' }> {
  const lexical = resolveInside(root, urlPath);
  if (!lexical) return { error: 'bad' };
  let realFile: string, realRoot: string;
  try {
    [realFile, realRoot] = await Promise.all([realpath(lexical), realpath(root)]);
  } catch {
    return { error: 'missing' };
  }
  const base = realRoot.endsWith(sep) ? realRoot : realRoot + sep;
  if (!realFile.startsWith(base)) return { error: 'outside' };
  return { file: realFile };
}

function serveDir(prefix: string, dir: () => string) {
  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = req.url ?? '';
    if (!url.startsWith(prefix)) return next();
    const r = await resolveServedFile(dir(), url.slice(prefix.length));
    if ('error' in r && r.error !== 'missing') {
      res.statusCode = r.error === 'bad' ? 400 : 403;
      res.end(r.error === 'bad' ? 'Bad path' : 'Path leaves the package');
      return;
    }
    try {
      if ('error' in r) throw new Error('missing');
      const file = r.file;
      const s = await stat(file);
      if (!s.isFile()) throw new Error('not a file');
      res.setHeader('Content-Type', TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream');
      res.setHeader('Content-Length', String(s.size));
      res.setHeader('Cache-Control', 'no-cache');
      createReadStream(file).pipe(res);
    } catch {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain');
      res.end(`Not found: ${prefix}${url.slice(prefix.length)}`);
    }
  };
}

export function runtimePlugin(opts: RuntimePluginOptions): Plugin {
  let outDir = 'dist';
  const install = (server: { middlewares: { use: (fn: ReturnType<typeof serveDir>) => void } }) => {
    server.middlewares.use(serveDir('/runtime/', () => opts.runtimeDir));
    server.middlewares.use(serveDir('/basis/', () => opts.basisDir));
  };
  return {
    name: 'vyracto-runtime-package',
    configResolved(config) {
      outDir = isAbsolute(config.build.outDir) ? config.build.outDir : resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.config.logger.info(`  showroom runtime package: ${opts.runtimeDir}`);
      install(server);
    },
    configurePreviewServer(server) {
      install(server);
    },
    async closeBundle() {
      await cp(opts.basisDir, join(outDir, 'basis'), { recursive: true });
      if (opts.bundleRuntime) {
        try {
          await cp(opts.runtimeDir, join(outDir, 'runtime'), { recursive: true });
          console.log(`showroom: bundled runtime package from ${opts.runtimeDir}`);
        } catch (e) {
          console.warn(`showroom: SHOWROOM_BUNDLE_RUNTIME=1 but ${opts.runtimeDir} could not be copied: ${(e as Error).message}`);
        }
      }
    },
  };
}
