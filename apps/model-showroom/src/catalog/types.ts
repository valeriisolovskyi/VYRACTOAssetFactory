// Showroom view of the factory catalog (dist/runtime/catalog.json, schema vyracto.asset-catalog/0.x,
// written by tools/package.mjs). Every field is copied from the catalog; anything the factory did
// not record stays undefined/empty and is shown as "not recorded". Nothing here is inferred.

export type ValidationStatus = 'passed' | 'failed' | 'pending' | 'not_recorded';
export type ArtReviewStatus = 'approved' | 'pending' | 'rejected' | 'not_recorded';

export interface TextureInfo {
  name: string;
  kind?: string;
  mode?: string;
  px?: [number, number];
  bytes?: number;
}

export interface LodInfo {
  lod: number;
  /** URL resolved against the catalog location. */
  url: string;
  /** URL as written in the catalog (relative to the runtime package). */
  path: string;
  bytes?: number;
  triangles?: number;
  drawCalls?: number;
  textures: TextureInfo[];
}

export interface AnimationInfo {
  name: string;
  durationS?: number;
}

export interface Dimensions {
  widthX: number;
  heightY: number;
  depthZ: number;
}

export interface ShowroomAsset {
  id: string;
  /** Display name; falls back to the id when the catalog has no name (flagged by nameRecorded). */
  name: string;
  nameRecorded: boolean;
  /** Full category path, e.g. "street_prop/bench". */
  category?: string;
  /** First segment of the category, used for filtering. */
  categoryGroup: string;
  description?: string;
  district?: string;
  version?: string;
  /** LOD0 GLB (resolved URL). */
  glbUrl: string;
  glbPath: string;
  lods: LodInfo[];
  thumbnailUrl?: string;
  triangles?: number;
  drawCalls?: number;
  fileBytes?: number;
  dimensions?: Dimensions;
  materials: string[];
  textures: TextureInfo[];
  validation: {
    status: ValidationStatus;
    /** Raw status string from the catalog, kept for display. */
    raw?: string;
    errors?: number;
    warnings?: number;
    validatedAt?: string;
    report?: string;
  };
  artReview: {
    status: ArtReviewStatus;
    raw?: string;
    note?: string;
    reviewer?: string;
    reviewedAt?: string;
  };
  /** undefined: the catalog does not record animations for this asset (older packages). */
  animations?: AnimationInfo[];
  license?: { spdx?: string; attribution?: string | null };
  source?: { type?: string; origin?: string };
  pivot?: string;
  front?: string;
  units?: string;
  engineSuggestedId?: string;
}

export type CatalogIssueLevel = 'error' | 'warning';

export interface CatalogIssue {
  level: CatalogIssueLevel;
  /** Asset id or entry index the issue belongs to; undefined for catalog-level issues. */
  entry?: string;
  message: string;
}

export interface Catalog {
  schema?: string;
  generatedAt?: string;
  sourceUrl: string;
  assets: ShowroomAsset[];
  /** Entries skipped or fields ignored while reading the catalog. */
  issues: CatalogIssue[];
}
