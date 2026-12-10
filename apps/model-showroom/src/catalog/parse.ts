// Reads and checks the factory catalog. Invalid entries are skipped and reported as issues; they
// are never patched up with made-up values.
import type {
  AnimationInfo,
  ArtReviewStatus,
  Catalog,
  CatalogIssue,
  Dimensions,
  LodInfo,
  ShowroomAsset,
  TextureInfo,
  ValidationStatus,
} from './types';

export const SUPPORTED_SCHEMA_PREFIX = 'vyracto.asset-catalog/0.';

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** Maps the factory's validation status ("pass" / "fail" / ...) to the showroom's states. */
export function normalizeValidationStatus(raw: unknown): ValidationStatus {
  if (typeof raw !== 'string') return 'not_recorded';
  switch (raw.trim().toLowerCase()) {
    case 'pass':
    case 'passed':
      return 'passed';
    case 'fail':
    case 'failed':
    case 'error':
      return 'failed';
    case 'pending':
    case 'not_validated':
      return 'pending';
    default:
      return 'not_recorded';
  }
}

/**
 * Maps the art review record. Only an explicit art_review.status counts: the technical validation
 * result is never consulted here.
 */
export function normalizeArtReviewStatus(raw: unknown): ArtReviewStatus {
  if (typeof raw !== 'string') return 'not_recorded';
  switch (raw.trim().toLowerCase()) {
    case 'approved':
      return 'approved';
    case 'pending':
    case 'in_review':
      return 'pending';
    case 'rejected':
    case 'changes_requested':
      return 'rejected';
    default:
      return 'not_recorded';
  }
}

/**
 * Checks a package-relative path from the catalog. Returns an error message, or null when the
 * path is acceptable. Absolute URLs, root-relative paths, "." / ".." segments (also percent-encoded),
 * encoded separators or NUL inside a segment, nested (double) encodings, control characters and
 * edge whitespace in a segment are refused so that a catalog can only point inside its own
 * runtime package.
 */
export function checkPackagePath(path: unknown, extensions: readonly string[]): string | null {
  if (typeof path !== 'string' || path.trim() === '') return 'path is missing';
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith('//')) return `absolute URL not allowed: ${path}`;
  if (path.startsWith('/')) return `root-relative path not allowed: ${path}`;
  if (path.includes('\\')) return `backslash in path: ${path}`;
  // URL resolution treats percent-encoded dots (%2e%2e) as "..", so decode before checking.
  const segments = path.split('?')[0]!.split('/').map((seg) => {
    try {
      return decodeURIComponent(seg);
    } catch {
      return null;
    }
  });
  if (segments.includes(null)) return `invalid percent-encoding in path: ${path}`;
  if (segments.some((seg) => seg === '..' || seg === '.')) return `"." or ".." segment not allowed: ${path}`;
  // %2F / %5C / %00 decode to a separator or NUL inside one segment ("%2e%2e%2f" is "../").
  if (segments.some((seg) => /[/\\\0]/.test(seg!))) return `encoded path separator or NUL not allowed: ${path}`;
  // A segment that still holds an escape after decoding (%252e -> %2e) would turn into a
  // separator or dot segment for any server that decodes twice; package files never need one.
  if (segments.some((seg) => /%[0-9a-f]{2}/i.test(seg!))) return `nested percent-encoding not allowed: ${path}`;
  // Browsers drop tabs/newlines anywhere in a URL and trim edge spaces/control characters, so
  // "..<TAB>" or " .." would be checked as a plain name but requested as "..".
  if (/[\x00-\x1f\x7f]/.test(path) || segments.some((seg) => /[\x00-\x1f\x7f]/.test(seg!)))
    return `control characters (tab, newline, ...) not allowed: ${path}`;
  if (segments.some((seg) => seg !== seg!.trim())) return `leading or trailing whitespace in a path segment not allowed: ${path}`;
  const lower = path.toLowerCase().split('?')[0] ?? '';
  if (!extensions.some((e) => lower.endsWith(e))) return `expected ${extensions.join(' / ')} file: ${path}`;
  return null;
}

/** Resolves a checked package path; throws if the result is outside the catalog's directory. */
export function resolvePackageUrl(path: string, catalogUrl: string): string {
  const href = new URL(path, catalogUrl).href;
  const base = new URL('.', catalogUrl).href;
  if (!href.startsWith(base)) throw new Error(`path resolves outside the runtime package: ${path}`);
  return href;
}

function parseTextures(v: unknown): TextureInfo[] {
  if (!Array.isArray(v)) return [];
  const out: TextureInfo[] = [];
  for (const t of v) {
    if (!isObj(t) || !str(t.name)) continue;
    const px = Array.isArray(t.px) && t.px.length === 2 && t.px.every((n) => num(n) !== undefined) ? (t.px as [number, number]) : undefined;
    out.push({ name: t.name as string, kind: str(t.kind), mode: str(t.mode), px, bytes: num(t.bytes) });
  }
  return out;
}

function parseAnimations(v: unknown): AnimationInfo[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: AnimationInfo[] = [];
  for (const a of v) {
    if (isObj(a) && str(a.name)) out.push({ name: a.name as string, durationS: num(a.duration_s) });
    else if (str(a)) out.push({ name: a as string });
  }
  return out;
}

function parseDimensions(v: unknown): Dimensions | undefined {
  if (!isObj(v)) return undefined;
  const x = num(v.width_x), y = num(v.height_y), z = num(v.depth_z);
  return x !== undefined && y !== undefined && z !== undefined ? { widthX: x, heightY: y, depthZ: z } : undefined;
}

export function parseAsset(raw: unknown, index: number, catalogUrl: string, issues: CatalogIssue[]): ShowroomAsset | null {
  const label = isObj(raw) && str(raw.id) ? (raw.id as string) : `entry #${index}`;
  const err = (message: string) => {
    issues.push({ level: 'error', entry: label, message });
    return null;
  };
  const warn = (message: string) => issues.push({ level: 'warning', entry: label, message });
  /** Checks and resolves a package path; returns the problem text or the resolved URL. */
  const resolveChecked = (path: unknown, ext: readonly string[]): { url: string } | { problem: string } => {
    const problem = checkPackagePath(path, ext);
    if (problem) return { problem };
    try {
      return { url: resolvePackageUrl(path as string, catalogUrl) };
    } catch (e) {
      return { problem: (e as Error).message };
    }
  };

  if (!isObj(raw)) return err('entry is not an object');
  const id = str(raw.id);
  if (!id) return err('missing "id"');

  const lods: LodInfo[] = [];
  if (Array.isArray(raw.lods)) {
    for (const l of raw.lods) {
      if (!isObj(l)) continue;
      const lod = num(l.lod);
      if (lod === undefined) {
        warn('LOD entry without a "lod" number skipped');
        continue;
      }
      const r = resolveChecked(l.url, ['.glb']);
      if ('problem' in r) {
        warn(`LOD${lod}: ${r.problem}`);
        continue;
      }
      lods.push({
        lod,
        path: l.url as string,
        url: r.url,
        bytes: num(l.bytes),
        triangles: num(l.triangles),
        drawCalls: num(l.draw_calls),
        textures: parseTextures(l.textures),
      });
    }
  }
  lods.sort((a, b) => a.lod - b.lod);
  const lod0 = lods.find((l) => l.lod === 0);
  if (!lod0) return err('no valid LOD0 GLB path; the asset cannot be shown');

  let thumbnailUrl: string | undefined;
  if (Array.isArray(raw.previews) && raw.previews.length > 0) {
    const r = resolveChecked(raw.previews[0], ['.jpg', '.jpeg', '.png', '.webp']);
    if ('problem' in r) warn(`preview: ${r.problem}`);
    else thumbnailUrl = r.url;
  }

  const name = str(raw.name);
  if (!name) warn('no display name in the catalog; showing the id');
  const category = str(raw.category);
  const validation = isObj(raw.validation) ? raw.validation : {};
  const art = isObj(raw.art_review) ? raw.art_review : {};
  const license = isObj(raw.license) ? raw.license : undefined;
  const source = isObj(raw.source) ? raw.source : undefined;
  const engine = isObj(raw.engine) ? raw.engine : undefined;

  return {
    id,
    name: name ?? id,
    nameRecorded: name !== undefined,
    category,
    categoryGroup: category ? (category.split('/')[0] ?? category) : 'uncategorised',
    description: str(raw.description),
    district: str(raw.district),
    version: str(raw.version),
    glbUrl: lod0.url,
    glbPath: lod0.path,
    lods,
    thumbnailUrl,
    triangles: num(raw.triangles) ?? lod0.triangles,
    drawCalls: lod0.drawCalls,
    fileBytes: lod0.bytes,
    dimensions: parseDimensions(raw.dimensions_m),
    materials: Array.isArray(raw.materials) ? raw.materials.filter((m): m is string => typeof m === 'string') : [],
    textures: lod0.textures,
    validation: {
      status: normalizeValidationStatus(validation.status),
      raw: str(validation.status),
      errors: num(validation.errors),
      warnings: num(validation.warnings),
      validatedAt: str(validation.validated_at),
      report: str(validation.report),
    },
    artReview: {
      status: normalizeArtReviewStatus(art.status),
      raw: str(art.status),
      note: str(art.note),
      reviewer: str(art.reviewer),
      reviewedAt: str(art.reviewed_at),
    },
    animations: parseAnimations(raw.animations),
    license: license ? { spdx: str(license.spdx), attribution: str(license.attribution) ?? null } : undefined,
    source: source ? { type: str(source.type), origin: str(source.origin) } : undefined,
    pivot: str(raw.pivot),
    front: str(raw.front),
    units: str(raw.units),
    engineSuggestedId: engine ? str(engine.suggested_id) : undefined,
  };
}

/** Parses catalog JSON. Throws only when the document is not a catalog at all. */
export function parseCatalog(json: unknown, catalogUrl: string): Catalog {
  if (!isObj(json)) throw new Error('Catalog is not a JSON object');
  if (!Array.isArray(json.assets)) throw new Error('Catalog has no "assets" array');
  const issues: CatalogIssue[] = [];
  const schema = str(json.schema);
  if (!schema) issues.push({ level: 'warning', message: 'Catalog does not declare a schema version' });
  else if (!schema.startsWith(SUPPORTED_SCHEMA_PREFIX))
    issues.push({ level: 'warning', message: `Unknown catalog schema "${schema}"; reading it as ${SUPPORTED_SCHEMA_PREFIX}x` });

  const assets: ShowroomAsset[] = [];
  const seen = new Set<string>();
  json.assets.forEach((raw, i) => {
    const a = parseAsset(raw, i, catalogUrl, issues);
    if (!a) return;
    if (seen.has(a.id)) {
      issues.push({ level: 'error', entry: a.id, message: 'duplicate id; later entry skipped' });
      return;
    }
    seen.add(a.id);
    assets.push(a);
  });
  return { schema, generatedAt: str(json.generatedAt), sourceUrl: catalogUrl, assets, issues };
}
