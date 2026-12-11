// District kits: which factory assets dress each district. Ids are asset ids; the packed demo
// serves each LOD0 GLB at models/<id>.glb (tools/pack.sh). Missing files are skipped at load.

import { LOCALES, type Locale } from './sun';

export type DistrictId = 'ne' | 'coastal';

export interface BuildingDef {
  id: string;
  /** Distance from the GLB origin to the main facade plane along local +Z (canopies may overhang). */
  facade: number;
  /** Frontage width along local X. */
  width: number;
  /** Depth behind the facade (collision + corner spacing). */
  depth: number;
}

export interface Kit {
  id: DistrictId;
  label: string;
  biome: string;
  buildings: BuildingDef[];
  /** Street trees in sidewalk pits. */
  trees: string[];
  /** Low plants for tree pits and planter beds. */
  pitPlants: string[];
  bedPlants: string[];
  /** Large accent plants (palms, dracaena) in beds. */
  accents: string[];
  sidewalk: 'sidewalk' | 'paving';
  treeSpacing: number;
  /** Real place whose sun and weather drive this district. */
  locale: Locale;
  /** NWS observation station for live weather (US districts). */
  station: string;
  /** Clear-day fog colour. */
  fogColor: number;
  fog: number;
}

const NE_TREES = [
  'veg.tree.platanus_x_acerifolia.v01',
  'veg.tree.platanus_x_acerifolia.v02',
  'veg.tree.gleditsia_triacanthos.v01',
  'veg.tree.gleditsia_triacanthos.v02',
  'veg.tree.acer_rubrum.v01',
  'veg.tree.acer_rubrum.v02',
  'veg.tree.acer_platanoides.v01',
  'veg.tree.acer_platanoides.v02',
  'veg.tree.tilia_cordata.v01',
  'veg.tree.tilia_cordata.v02',
  'veg.tree.quercus_palustris.v01',
  'veg.tree.quercus_palustris.v02',
];

export const KITS: Record<DistrictId, Kit> = {
  ne: {
    id: 'ne',
    label: 'Бостон / Нью-Йорк',
    biome: 'temperate_northeast',
    buildings: [
      { id: 'bld.ne.midrise_a_ms', facade: 9.62, width: 24.9, depth: 19.3 },
      { id: 'bld.ne.midrise_b_ms', facade: 8.62, width: 20.9, depth: 17.3 },
    ],
    trees: NE_TREES,
    pitPlants: ['veg.plant.ms_ribbon_grass_a', 'veg.plant.ms_ribbon_grass_vara', 'veg.plant.ms_ribbon_grass_varb', 'veg.plant.ms_boxwood_a'],
    bedPlants: [
      'veg.plant.ms_boxwood_a',
      'veg.plant.ms_hydrangea_a',
      'veg.plant.ms_hydrangea_varc',
      'veg.plant.ms_hydrangea_vard',
      'veg.plant.ms_hydrangea_vare',
      'veg.plant.ms_ribbon_grass_vard',
      'veg.plant.ms_ribbon_grass_vare',
    ],
    accents: [],
    sidewalk: 'sidewalk',
    treeSpacing: 9,
    locale: LOCALES.boston,
    station: 'KBOS',
    fogColor: 0xc4c9cc,
    fog: 0.0042,
  },
  coastal: {
    id: 'coastal',
    label: 'Побережье (District 02)',
    biome: 'coastal_subtropical',
    buildings: [
      { id: 'bld.d02.coastal_a_ms', facade: 7.0, width: 20.0, depth: 14.0 },
      { id: 'bld.d02.coastal_b_ms', facade: 6.5, width: 16.0, depth: 13.0 },
    ],
    trees: ['veg.tree.fab_palm_realistic_a', 'veg.tree.fab_palm_upward_a'],
    pitPlants: ['veg.plant.ms_fountain_grass_a', 'veg.plant.ms_fountain_grass_varb', 'veg.plant.ms_sea_thrift_a', 'veg.plant.ms_aloe_a'],
    bedPlants: [
      'veg.plant.ms_rosemary_a',
      'veg.plant.ms_rosemary_vard',
      'veg.plant.ms_bird_of_paradise_a',
      'veg.plant.ms_bird_of_paradise_varb',
      'veg.plant.ms_yucca_a',
      'veg.plant.ms_yucca_varb',
      'veg.plant.ms_aloe_varc',
      'veg.plant.ms_sea_thrift_varc',
      'veg.plant.ms_fountain_grass_varc',
      'veg.plant.ms_leather_fern_a',
    ],
    accents: [
      'veg.plant.ms_fan_palm_a',
      'veg.plant.ms_lady_palm_a',
      'veg.plant.ms_lady_palm_varc',
      'veg.plant.ms_dracaena_a',
      'veg.plant.ms_dragon_tree_a',
      'veg.plant.ms_tropical_palm_a',
      'veg.plant.fab_livistona_a',
    ],
    sidewalk: 'paving',
    treeSpacing: 8,
    locale: LOCALES.miami,
    station: 'KMIA',
    fogColor: 0xd2dde6,
    fog: 0.0035,
  },
};

/** Street furniture shared by all districts (M1 / art-pass props). */
export const PROPS = {
  lamp: 'prop.d02.lamp_a',
  bench: 'prop.d02.bench_a',
  bin: 'prop.d02.bin_a',
  bollard: 'prop.d02.bollard_a',
} as const;
