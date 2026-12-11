// Wardrobe index + avatar config: pure data, no three.js (testable in node).
//
// index.json (written by tools/make-index.mjs from the factory GLBs):
//   { "schema": "vyracto.wardrobe-index", "version": 1,
//     "bodies": [ { "id": "body.man.a", "label": "...", "url": "glb/body_man_a.glb" } ],
//     "items":  [ { "id": "item.top.hoodie.man_a", "logical": "item.top.hoodie", "slot": "top",
//                   "body": "body.man.a", "url": "glb/...", "tint": [r,g,b] } ] }
// Items are built per body; the config names the logical id and the editor picks the variant
// that fits the current body (AVATAR_STUDIO_ARCHITECTURE.md §4.1).

export const SLOTS = ['hair', 'beard', 'brows', 'top', 'outer', 'bottom', 'feet', 'head', 'eyes', 'ears', 'neck', 'wrist', 'bag'] as const;
export type Slot = (typeof SLOTS)[number];

/** Slots shown in the organizer, in order. 'outer' and 'head' appear only when items exist. */
export const SLOT_LABELS: Record<Slot, string> = {
  hair: 'Волосы',
  top: 'Верх',
  outer: 'Куртка',
  bottom: 'Низ',
  feet: 'Обувь',
  head: 'Головной убор',
  beard: 'Борода',
  brows: 'Брови',
  eyes: 'Очки',
  ears: 'Серьги',
  neck: 'Цепочка',
  wrist: 'Часы',
  bag: 'Сумка',
};

/** Organizer panels that are not item slots. */
export type Panel = Slot | 'skin';
export const PANEL_LABELS: Record<Panel, string> = { ...SLOT_LABELS, skin: 'Кожа' };
export const ACCESSORY_SLOTS: ReadonlySet<Slot> = new Set(['head', 'eyes', 'ears', 'neck', 'wrist', 'bag', 'beard', 'brows']);

/** Slots that may be empty ("none" option). Hair may be bald, bottom/top may not. */
export const OPTIONAL_SLOTS: ReadonlySet<Slot> = new Set(['hair', 'beard', 'brows', 'outer', 'head', 'feet', 'eyes', 'ears', 'neck', 'wrist', 'bag']);

export const SIZES = ['S', 'M', 'L', 'XL'] as const;
export type Size = (typeof SIZES)[number];
/** Garment inflation along the vertex normal, metres. M = as authored. */
export const SIZE_OFFSET: Record<Size, number> = { S: -0.003, M: 0, L: 0.006, XL: 0.013 };

export interface BodyEntry {
  id: string;
  label: string;
  url: string;
  /** Figure variants (body.man.a.slim) point at their base body; base bodies point at themselves. */
  base: string;
  figure: 'slim' | 'base' | 'heavy';
}
export interface ItemEntry {
  id: string;
  logical: string;
  slot: Slot;
  body: string;
  url: string;
  tint: [number, number, number] | null;
  /** 'multiply': the texture is neutral and the material colour is the garment colour (factory v0). */
  tintMode: 'multiply' | 'luminance';
  /** Factory palette: final colours (default x multiplier), linear RGB. */
  palette: Array<[number, number, number]>;
  label: string;
}
export interface WardrobeIndex {
  bodies: BodyEntry[];
  items: ItemEntry[];
}

export interface SlotChoice {
  item: string; // logical id
  color: string | null; // '#rrggbb', null = authored colour
  size: Size;
}
export interface AvatarConfig {
  schema: 'vyracto.avatar-config';
  schemaVersion: 1;
  body: string;
  outfit: Partial<Record<Slot, SlotChoice>>;
  /** Colour of hair that is part of the body mesh (wardrobe v0 bodies); null = authored. */
  hairColor?: string | null;
  /** Skin tone ('#rrggbb'), null = as built. */
  skin?: string | null;
  /** Uniform height scale of the whole avatar (items keep fitting). 1 = as built. */
  height?: number;
  /** Build: -1 slim .. +1 heavy. */
  build?: number;
}

/** Build -1 (slim) .. 0 (as built) .. +1 (heavy). Body and garments move out along normals together. */
export const BUILD_RANGE = { min: -1, max: 1 } as const;
export const BUILD_OFFSET = { slim: 0.012, heavy: 0.055 } as const; // metres at weight 1
export const clampBuild = (b: unknown) =>
  typeof b === 'number' && Number.isFinite(b) ? Math.min(BUILD_RANGE.max, Math.max(BUILD_RANGE.min, b)) : 0;

/**
 * How much a body zone (bone, band 0 = bone head .. bands-1 = tail) follows the build slider.
 * Torso and thighs most, limbs less, head/hands/feet not at all; tapered toward the fixed parts
 * so there is no step at the neck, wrists or ankles.
 */
export function buildWeight(bone: string, band: number, bands = 6): number {
  const t = bands > 1 ? band / (bands - 1) : 0; // 0 at bone head, 1 at tail
  const b = bone.toLowerCase().replace(/_(l|r)$/, '');
  switch (b) {
    case 'pelvis':
      return 0.95;
    case 'spine_01':
      return 1;
    case 'spine_02':
      return 0.9;
    case 'spine_03':
      return 0.7 - 0.2 * t;
    case 'clavicle':
      return 0.45;
    case 'neck_01':
    case 'neck':
      return 0.35 * (1 - t) + 0.02;
    case 'thigh':
      return 0.85 - 0.25 * t;
    case 'calf':
      return 0.5 * (1 - t) + 0.05;
    case 'upperarm':
      return 0.6 - 0.15 * t;
    case 'lowerarm':
      return 0.4 * (1 - t) + 0.03;
    default:
      return 0; // head, hands, feet, fingers, toes
  }
}

/** Per-zone build weights for a zone table, packed 4 per vec4 (shader uniform vec4[128]). */
export function buildWeights(table: ReadonlyArray<readonly [string, number]>, bands = 6): Float32Array {
  const w = new Float32Array(512);
  table.forEach(([bone, band], i) => {
    if (i < 512) w[i] = buildWeight(bone, band, bands);
  });
  return w;
}

export const HEIGHT_RANGE = { min: 0.88, max: 1.12 } as const;
export const clampHeight = (h: unknown) =>
  typeof h === 'number' && Number.isFinite(h) ? Math.min(HEIGHT_RANGE.max, Math.max(HEIGHT_RANGE.min, h)) : 1;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const SAFE_URL = /^[A-Za-z0-9._\-/]+\.glb$/;
const ID = /^[a-z0-9_]+(\.[a-z0-9_]+)+$/;
const HEX = /^#[0-9a-f]{6}$/i;

export function isSlot(s: unknown): s is Slot {
  return typeof s === 'string' && (SLOTS as readonly string[]).includes(s);
}

/** "item.top.tee_basic" -> "Tee basic"; "hair.buzz_cut" -> "Buzz cut". */
export function prettyName(logical: string): string {
  const parts = logical.split('.');
  const last = parts[parts.length - 1] ?? logical;
  const s = last.replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Validates index.json. Relative URLs only (no '..', no scheme): the editor never fetches elsewhere. */
export function parseIndex(raw: unknown): WardrobeIndex {
  if (!isObj(raw)) throw new Error('index: not an object');
  // Factory format (wardrobe glb/index.json): one `items` list with role body|item and `file`.
  if (!Array.isArray(raw.bodies) && Array.isArray(raw.items)) {
    const all = raw.items.filter(isObj).map((x): Record<string, unknown> => ({ ...x, url: x.url ?? x.file }));
    raw = { bodies: all.filter((x) => x.role === 'body'), items: all.filter((x) => x.role !== 'body') };
    if (!isObj(raw)) throw new Error('index: not an object');
  }
  const bodies: BodyEntry[] = [];
  const items: ItemEntry[] = [];
  const url = (v: unknown, where: string) => {
    if (typeof v !== 'string' || !SAFE_URL.test(v) || v.split('/').includes('..') || v.startsWith('/'))
      throw new Error(`index: bad url in ${where}`);
    return v;
  };
  for (const b of Array.isArray(raw.bodies) ? raw.bodies : []) {
    if (!isObj(b) || typeof b.id !== 'string' || !ID.test(b.id)) throw new Error('index: bad body');
    const figure = b.figure === 'slim' || b.figure === 'heavy' ? b.figure : 'base';
    const base = typeof b.base_body === 'string' && ID.test(b.base_body) ? b.base_body : b.id;
    bodies.push({ id: b.id, label: typeof b.label === 'string' ? b.label : b.id, url: url(b.url, b.id), base, figure });
  }
  const bodyIds = new Set(bodies.map((b) => b.id));
  for (const it of Array.isArray(raw.items) ? raw.items : []) {
    if (!isObj(it) || typeof it.id !== 'string' || !ID.test(it.id)) throw new Error('index: bad item');
    if (!isSlot(it.slot)) throw new Error(`index: bad slot in ${it.id}`);
    if (typeof it.body !== 'string' || !bodyIds.has(it.body)) throw new Error(`index: ${it.id} fits unknown body`);
    const logical = typeof it.logical === 'string' && ID.test(it.logical) ? it.logical : it.id;
    const rawTint = isObj(it.tint) ? it.tint.default : it.tint;
    const tint =
      Array.isArray(rawTint) && rawTint.length === 3 && rawTint.every((n) => typeof n === 'number' && n >= 0 && n <= 1)
        ? (rawTint as [number, number, number])
        : null;
    const mode = isObj(it.tint) ? it.tint.mode : it.tintMode;
    const tintMode = mode === 'multiply' && tint ? 'multiply' : 'luminance';
    const palette: Array<[number, number, number]> = [];
    const rawPal = isObj(it.tint) && Array.isArray(it.tint.palette) ? it.tint.palette : [];
    for (const k of rawPal.slice(0, 16))
      if (tint && Array.isArray(k) && k.length === 3 && k.every((n) => typeof n === 'number' && n >= 0 && n <= 8))
        palette.push([0, 1, 2].map((i) => Math.min(tint[i]! * (k[i] as number), 1)) as [number, number, number]);
    items.push({
      id: it.id,
      logical,
      slot: it.slot,
      body: it.body,
      url: url(it.url, it.id),
      tint,
      tintMode,
      palette,
      label: typeof it.label === 'string' ? it.label : prettyName(logical),
    });
  }
  if (bodies.length === 0) throw new Error('index: no bodies');
  return { bodies, items };
}

/**
 * Every logical item of a slot, for any body (Val 2026-12-10: anyone can wear anything, any colour
 * or cut; no filtering by gender or body). The variant built for `body` is preferred; items with no
 * variant for it come from another body and are re-fitted to this skeleton at runtime.
 */
export function optionsFor(index: WardrobeIndex, body: string, slot: Slot): ItemEntry[] {
  const seen = new Set<string>();
  const out: ItemEntry[] = [];
  for (const it of index.items) {
    if (it.slot !== slot || seen.has(it.logical)) continue;
    seen.add(it.logical);
    out.push(variantFor(index, it.logical, body)!);
  }
  return out;
}

/** The variant built for this body, else the first variant of any body (null = unknown item). */
export function variantFor(index: WardrobeIndex, logical: string, body: string): ItemEntry | null {
  const base = index.bodies.find((b) => b.id === body)?.base;
  return (
    index.items.find((it) => it.logical === logical && it.body === body) ??
    (base ? index.items.find((it) => it.logical === logical && it.body === base) : undefined) ??
    index.items.find((it) => it.logical === logical) ??
    null
  );
}

/** True when the item has a variant made for this body or its base body (no runtime re-fit needed). */
export function fitsNatively(index: WardrobeIndex, logical: string, body: string): boolean {
  const base = index.bodies.find((b) => b.id === body)?.base;
  return index.items.some((it) => it.logical === logical && (it.body === body || it.body === base));
}

/** The figure variant of a base body (slim/heavy), or the base body itself when none exists. */
export function figureBody(index: WardrobeIndex, base: string, figure: 'slim' | 'base' | 'heavy'): string {
  return index.bodies.find((b) => b.base === base && b.figure === figure)?.id ?? base;
}

/** Slots that have at least one item for this body, in SLOTS order. */
export function slotsFor(index: WardrobeIndex, _body: string): Slot[] {
  return SLOTS.filter((s) => index.items.some((it) => it.slot === s));
}

/** Preferred default items when present (plain everyday look), else the first option per slot. */
export const DEFAULT_LOOK = ['hair.fade', 'item.top.tee_basic', 'item.bottom.jeans', 'item.feet.sneakers'];

/** Default look: first option for every mandatory slot, first hair if any. */
export function defaultConfig(index: WardrobeIndex, body?: string): AvatarConfig {
  const b = body && index.bodies.some((x) => x.id === body) ? body : index.bodies[0]!.id;
  const outfit: AvatarConfig['outfit'] = {};
  for (const slot of slotsFor(index, b)) {
    if (slot === 'outer' || ACCESSORY_SLOTS.has(slot)) continue;
    const opts = optionsFor(index, b, slot);
    const first = opts.find((o) => DEFAULT_LOOK.includes(o.logical)) ?? opts[0];
    if (first) outfit[slot] = { item: first.logical, color: null, size: 'M' };
  }
  return { schema: 'vyracto.avatar-config', schemaVersion: 1, body: b, outfit };
}

/**
 * Switching body keeps every choice whose logical item also fits the new body; slots whose item
 * does not fit fall back to the default for that slot (returned in `dropped`).
 */
export function changeBody(index: WardrobeIndex, cfg: AvatarConfig, body: string): { config: AvatarConfig; dropped: Slot[] } {
  const base = defaultConfig(index, body);
  const dropped: Slot[] = [];
  const outfit: AvatarConfig['outfit'] = {};
  for (const slot of SLOTS) {
    const cur = cfg.outfit[slot];
    if (cur && variantFor(index, cur.item, base.body)) outfit[slot] = { ...cur };
    else {
      if (cur) dropped.push(slot);
      const d = base.outfit[slot];
      if (d) outfit[slot] = { ...d };
    }
  }
  return { config: { ...base, outfit, hairColor: cfg.hairColor ?? null, skin: cfg.skin ?? null, height: cfg.height ?? 1, build: cfg.build ?? 0 }, dropped };
}

/** Parses an imported/saved config; anything unknown or not fitting falls back to defaults. */
export function parseConfig(index: WardrobeIndex, raw: unknown): AvatarConfig {
  if (!isObj(raw) || raw.schema !== 'vyracto.avatar-config' || raw.schemaVersion !== 1)
    throw new Error('config: not a vyracto.avatar-config v1');
  const body = typeof raw.body === 'string' ? raw.body : '';
  const cfg = defaultConfig(index, body);
  const outfit = isObj(raw.outfit) ? raw.outfit : {};
  for (const [slot, v] of Object.entries(outfit)) {
    if (!isSlot(slot)) continue;
    if (v === null) {
      if (OPTIONAL_SLOTS.has(slot)) delete cfg.outfit[slot];
      continue;
    }
    if (!isObj(v) || typeof v.item !== 'string' || !variantFor(index, v.item, cfg.body)) continue;
    const color = typeof v.color === 'string' && HEX.test(v.color) ? v.color.toLowerCase() : null;
    const size = (SIZES as readonly unknown[]).includes(v.size) ? (v.size as Size) : 'M';
    cfg.outfit[slot] = { item: v.item, color, size };
  }
  if (typeof raw.skin === 'string' && HEX.test(raw.skin)) cfg.skin = raw.skin.toLowerCase();
  if (raw.height !== undefined) cfg.height = clampHeight(raw.height);
  if (raw.build !== undefined) cfg.build = clampBuild(raw.build);
  if (typeof raw.hairColor === 'string' && HEX.test(raw.hairColor)) cfg.hairColor = raw.hairColor.toLowerCase();
  return cfg;
}

/** Hidden body zones: item hide lists are {bone: [band,...]}; returns "bone:band" keys. */
export function hiddenZoneKeys(hides: ReadonlyArray<Record<string, number[]> | undefined>): Set<string> {
  const out = new Set<string>();
  for (const h of hides) {
    if (!h) continue;
    for (const [bone, bands] of Object.entries(h)) for (const b of bands) out.add(`${bone}:${b}`);
  }
  return out;
}

/** Mask (1 = discard) over a zone table [[bone, band], ...]. */
export function zoneMask(table: ReadonlyArray<readonly [string, number]>, hidden: ReadonlySet<string>): Float32Array {
  const m = new Float32Array(512);
  table.forEach(([bone, band], i) => {
    if (i < 512 && hidden.has(`${bone}:${band}`)) m[i] = 1;
  });
  return m;
}

/** Which slot a click on bare body skin opens, from the bone the hit vertex belongs to. */
export function slotForBone(bone: string): Slot {
  const b = bone.toLowerCase();
  if (/head|neck|jaw|eye|brow|lip|teeth|tongue|ear|nose|cheek|hair/.test(b)) return 'hair';
  if (/foot|ball|toe/.test(b)) return 'feet';
  if (/thigh|calf|knee|pelvis|hip|leg/.test(b)) return 'bottom';
  return 'top';
}

export const PALETTES: Record<'hair' | 'cloth' | 'skin', string[]> = {
  skin: ['#f6dcc8', '#efc8a8', '#e0ac85', '#c98e66', '#a8704a', '#8a5636', '#6b3f26', '#4a2a19', '#36200f'],
  hair: ['#0d0b0a', '#2a1c14', '#4a2f1d', '#7a4e2c', '#a8743f', '#d8b47a', '#e8d6b0', '#9a9a98', '#e9e9e6', '#7a1f1f', '#c0442b', '#2b4a8a', '#5a2a7a', '#2f7a5a'],
  cloth: ['#f2f1ec', '#c9c6be', '#7d7b77', '#3a3a3c', '#141416', '#2b3a55', '#3f6ea6', '#9cc3e6', '#2f5a3a', '#7a8a4a', '#c8b48a', '#8a5a3a', '#7a1f2a', '#c0392b', '#e67e22', '#f1c40f', '#e8a0b4', '#6a3d8a'],
};
