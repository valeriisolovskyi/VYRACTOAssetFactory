// Recipe lookup shared by the Node stages. Hand-written recipes live in assets/<id>/asset.json;
// generated ones (vegetation variants) are resolved by the Blender stage into work/<id>/recipe.json.
import { readFile, access } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export async function recipePath(id) {
  const gen = join(ROOT, 'work', id, 'recipe.json');
  try { await access(gen); return gen; } catch { return join(ROOT, 'assets', id, 'asset.json'); }
}

export async function loadRecipe(id) {
  return JSON.parse(await readFile(await recipePath(id), 'utf8'));
}
