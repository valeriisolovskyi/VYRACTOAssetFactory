// Right-hand panel: catalog metadata of the selected asset plus facts measured from the loaded
// file. The two sources are labelled separately; missing catalog fields read "not recorded".
import { formatBytes, formatCategory } from '../catalog/filter';
import type { ShowroomAsset } from '../catalog/types';
import type { LoadedAsset } from '../loaders/AssetLoader';
import type { ExhibitStats } from '../viewer/Exhibit';
import { clear, h } from './dom';
import { ART_LABEL, VALIDATION_LABEL, artBadge, validationBadge } from './status';

const NR = 'not recorded';
const fmtNum = (n: number | undefined) => (n === undefined ? NR : n.toLocaleString('en-US'));
const fmtM = (n: number) => `${n.toFixed(n < 10 ? 2 : 1)} m`;

function row(label: string, value: string | Node): HTMLElement {
  return h('div', { class: 'kv' }, h('span', { class: 'kv-k' }, label), h('span', { class: `kv-v${value === NR ? ' muted' : ''}` }, value));
}

function section(title: string, ...children: (Node | null | false)[]): HTMLElement {
  return h('section', { class: 'panel-section' }, h('h3', {}, title), ...children);
}

export interface RuntimeInfo {
  loaded: LoadedAsset;
  stats: ExhibitStats;
}

export class DetailsPanel {
  readonly el = h('aside', { class: 'details', 'aria-label': 'Asset details' });

  constructor() {
    this.showNothing();
  }

  showNothing() {
    clear(this.el);
    this.el.append(h('div', { class: 'details-empty' }, 'Select an asset to see its details.'));
  }

  showComparison(assets: (ShowroomAsset | null)[]) {
    clear(this.el);
    this.el.append(h('header', { class: 'details-head' }, h('div', { class: 'eyebrow' }, 'Comparison'), h('h2', {}, `${assets.length} asset${assets.length === 1 ? '' : 's'}`)));
    if (assets.length === 0) {
      this.el.append(h('div', { class: 'details-empty' }, 'Tick up to four assets in the list to place them side by side.'));
      return;
    }
    const table = h('table', { class: 'compare-table' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Asset'), h('th', {}, 'W × H × D'), h('th', {}, 'Tris'))),
      h('tbody', {}, ...assets.map((a) => a
        ? h('tr', {}, h('td', {}, a.name), h('td', {}, a.dimensions ? `${a.dimensions.widthX.toFixed(2)} × ${a.dimensions.heightY.toFixed(2)} × ${a.dimensions.depthZ.toFixed(2)}` : NR), h('td', {}, fmtNum(a.triangles)))
        : h('tr', {}, h('td', { colspan: 3 }, 'Local file')))));
    this.el.append(section('Catalog dimensions (m)', table));
  }

  show(asset: ShowroomAsset | null, runtime: RuntimeInfo | null, localName?: string) {
    clear(this.el);
    if (!asset) {
      this.el.append(h('header', { class: 'details-head' }, h('div', { class: 'eyebrow' }, 'Local file'), h('h2', {}, localName ?? 'GLB')),
        h('p', { class: 'note' }, 'This file is not part of the factory catalog. It has no validation or art review record.'));
      if (runtime) this.el.append(this.runtimeSection(runtime, undefined));
      return;
    }
    const a = asset;
    this.el.append(
      h('header', { class: 'details-head' },
        h('div', { class: 'eyebrow' }, formatCategory(a.category)),
        h('h2', {}, a.name),
        h('div', { class: 'details-id' }, a.id, a.version ? ` · v${a.version}` : '', a.district ? ` · ${a.district}` : '')),
      a.description ? h('p', { class: 'description' }, a.description) : '',
      this.statusSection(a),
      section('Dimensions',
        a.dimensions
          ? h('div', { class: 'dims' },
            h('div', {}, h('b', {}, fmtM(a.dimensions.widthX)), h('span', {}, 'Width X')),
            h('div', {}, h('b', {}, fmtM(a.dimensions.heightY)), h('span', {}, 'Height Y')),
            h('div', {}, h('b', {}, fmtM(a.dimensions.depthZ)), h('span', {}, 'Depth Z')))
          : row('Size', NR),
        row('Units', a.units ?? NR), row('Pivot', a.pivot ?? NR), row('Front', a.front ?? NR)),
      section('Geometry',
        row('Triangles (LOD0)', fmtNum(a.triangles)),
        row('Draw calls (LOD0)', fmtNum(a.drawCalls)),
        row('Materials', a.materials.length ? String(a.materials.length) : NR),
        a.lods.length > 1
          ? h('div', { class: 'lods' }, ...a.lods.map((l) => h('div', { class: 'lod' }, h('b', {}, `LOD${l.lod}`), h('span', {}, `${fmtNum(l.triangles)} tris`), h('span', {}, formatBytes(l.bytes)))))
          : null),
      section('Textures',
        a.textures.length === 0
          ? h('p', { class: 'muted' }, 'No texture records in the catalog.')
          : h('ul', { class: 'tex-list' }, ...a.textures.map((t) => h('li', {},
            h('span', { class: 'tex-name' }, t.name),
            h('span', { class: 'tex-meta' }, [t.kind, t.mode, t.px ? `${t.px[0]}×${t.px[1]}` : null, t.bytes !== undefined ? formatBytes(t.bytes) : null].filter(Boolean).join(' · ')))))),
      section('File',
        row('LOD0 size', formatBytes(a.fileBytes)),
        row('Path', h('code', { class: 'path' }, a.glbPath))),
      this.animationSection(a, runtime),
      runtime ? this.runtimeSection(runtime, a) : '',
      section('Source and licence',
        row('Source', a.source?.type ?? NR),
        row('Origin', a.source?.origin ?? NR),
        row('Licence', a.license?.spdx ?? NR),
        a.license?.attribution ? row('Attribution', a.license.attribution) : null,
        row('Engine id', a.engineSuggestedId ?? NR)),
    );
  }

  private statusSection(a: ShowroomAsset): HTMLElement {
    const v = a.validation, r = a.artReview;
    return section('Status',
      h('div', { class: 'status-grid' },
        h('div', { class: `status-card is-${v.status}` },
          h('div', { class: 'status-title' }, 'Technical validation'),
          validationBadge(v.status),
          h('div', { class: 'status-detail' }, VALIDATION_LABEL[v.status]),
          v.errors !== undefined || v.warnings !== undefined ? h('div', { class: 'status-detail' }, `${fmtNum(v.errors)} errors · ${fmtNum(v.warnings)} warnings`) : null,
          v.validatedAt ? h('div', { class: 'status-detail muted' }, new Date(v.validatedAt).toLocaleString()) : null,
          v.report ? h('div', { class: 'status-detail muted' }, h('code', {}, v.report)) : null),
        h('div', { class: `status-card is-${r.status}` },
          h('div', { class: 'status-title' }, 'Artistic approval'),
          artBadge(r.status),
          h('div', { class: 'status-detail' }, ART_LABEL[r.status]),
          r.reviewer ? h('div', { class: 'status-detail' }, `Reviewer: ${r.reviewer}`) : null,
          r.note ? h('div', { class: 'status-detail muted' }, r.note) : null)),
      h('p', { class: 'note' }, 'Technical validation and artistic approval are separate records. Passing validation does not approve an asset artistically.'));
  }

  private animationSection(a: ShowroomAsset, runtime: RuntimeInfo | null): HTMLElement {
    const fileClips = runtime?.loaded.animations.map((c) => c.name);
    let body: Node;
    if (a.animations === undefined) body = h('p', { class: 'muted' }, 'Not recorded in the catalog.');
    else if (a.animations.length === 0) body = h('p', { class: 'muted' }, 'None (catalog).');
    else body = h('ul', { class: 'clip-list' }, ...a.animations.map((c) => h('li', {}, c.name, c.durationS !== undefined ? h('span', { class: 'muted' }, ` ${c.durationS.toFixed(2)} s`) : '')));
    const mismatch = runtime && a.animations !== undefined && fileClips
      ? a.animations.map((c) => c.name).filter((n) => !fileClips.includes(n))
      : [];
    return section('Animations', body,
      fileClips ? row('In loaded file', fileClips.length ? fileClips.join(', ') : 'none') : null,
      mismatch.length ? h('p', { class: 'note is-error' }, `Listed in the catalog but missing from the file: ${mismatch.join(', ')}`) : null);
  }

  private runtimeSection(r: RuntimeInfo, a: ShowroomAsset | undefined): HTMLElement {
    const s = r.stats.size;
    const dimsDiffer = a?.dimensions && (Math.abs(a.dimensions.widthX - s.x) > 0.05 || Math.abs(a.dimensions.heightY - s.y) > 0.05 || Math.abs(a.dimensions.depthZ - s.z) > 0.05);
    return section('Measured in viewer',
      row('Bounds', `${s.x.toFixed(2)} × ${s.y.toFixed(2)} × ${s.z.toFixed(2)} m`),
      dimsDiffer ? h('p', { class: 'note' }, 'Viewer bounds differ from the catalog dimensions (bounds are measured from the loaded file).') : null,
      row('Meshes', String(r.stats.meshes)),
      row('Triangles', r.stats.triangles.toLocaleString('en-US')),
      row('Skinned', r.stats.skinned ? 'yes' : 'no'),
      row('Texture images', `${r.loaded.textureCount} in file · ${r.loaded.compressedTextures} GPU-compressed`),
      row('File size', formatBytes(r.loaded.bytes)),
      row('Load time', `${r.loaded.loadMs} ms`),
      row('Extensions', r.loaded.extensionsUsed.length ? r.loaded.extensionsUsed.join(', ') : 'none'));
  }
}
