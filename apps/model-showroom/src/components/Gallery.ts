// Sidebar: search, category filter, asset cards, catalog issues and the empty state.
import { categoryGroups, filterAssets, formatCategory, type AssetFilter } from '../catalog/filter';
import type { Catalog, ShowroomAsset } from '../catalog/types';
import { clear, h } from './dom';
import { artBadge, validationBadge } from './status';

export interface GalleryCallbacks {
  onSelect(id: string): void;
  onToggleCompare(id: string, on: boolean): void;
}

export type GallerySource =
  | { kind: 'loading'; url: string }
  | { kind: 'ok'; catalog: Catalog }
  | { kind: 'missing'; url: string }
  | { kind: 'error'; url: string; message: string };

export const MAX_COMPARE = 4;

export class Gallery {
  readonly el: HTMLElement;
  private readonly list: HTMLElement;
  private readonly search: HTMLInputElement;
  private readonly category: HTMLSelectElement;
  private readonly meta: HTMLElement;
  private readonly issues: HTMLElement;
  private source: GallerySource = { kind: 'loading', url: '' };
  private filter: AssetFilter = { query: '', group: 'all' };
  private selectedId: string | null = null;
  private compareMode = false;
  private compareIds: string[] = [];
  /** Viewer captures for assets that have no catalog preview (session only). */
  private captures = new Map<string, string>();

  constructor(private readonly cb: GalleryCallbacks) {
    this.search = h('input', { type: 'search', class: 'input', placeholder: 'Search assets', 'aria-label': 'Search assets' });
    this.category = h('select', { class: 'input', 'aria-label': 'Category' });
    this.meta = h('div', { class: 'gallery-meta' });
    this.issues = h('div', { class: 'gallery-issues' });
    this.list = h('div', { class: 'gallery-list', role: 'listbox', 'aria-label': 'Assets' });
    this.el = h('aside', { class: 'gallery' },
      h('div', { class: 'gallery-filters' }, this.search, this.category),
      this.meta, this.issues, this.list);
    this.search.addEventListener('input', () => {
      this.filter = { ...this.filter, query: this.search.value };
      this.renderList();
    });
    this.category.addEventListener('change', () => {
      this.filter = { ...this.filter, group: this.category.value };
      this.renderList();
    });
  }

  setSource(source: GallerySource) {
    this.source = source;
    clear(this.category);
    this.category.append(h('option', { value: 'all' }, 'All categories'));
    if (source.kind === 'ok') {
      for (const g of categoryGroups(source.catalog.assets)) this.category.append(h('option', { value: g }, formatCategory(g)));
    }
    this.category.value = 'all';
    this.filter = { query: this.search.value, group: 'all' };
    this.renderIssues();
    this.renderList();
  }

  setSelected(id: string | null) {
    this.selectedId = id;
    for (const card of this.list.querySelectorAll<HTMLElement>('.card')) {
      const on = card.dataset.id === id;
      card.classList.toggle('is-selected', on && !this.compareMode);
      card.setAttribute('aria-selected', String(on));
    }
  }

  setCompare(mode: boolean, ids: string[]) {
    this.compareMode = mode;
    this.compareIds = ids;
    this.el.classList.toggle('is-compare', mode);
    this.renderList();
  }

  setCapture(id: string, dataUrl: string) {
    this.captures.set(id, dataUrl);
    const img = this.list.querySelector<HTMLElement>(`.card[data-id="${CSS.escape(id)}"] .thumb`);
    if (img) this.renderThumb(img, id, undefined);
  }

  private renderIssues() {
    clear(this.issues);
    if (this.source.kind !== 'ok') return;
    const { issues } = this.source.catalog;
    if (issues.length === 0) return;
    const errors = issues.filter((i) => i.level === 'error').length;
    const details = h('details', { class: `issues ${errors ? 'has-errors' : ''}` },
      h('summary', {}, `${issues.length} catalog note${issues.length > 1 ? 's' : ''}${errors ? ` (${errors} entr${errors > 1 ? 'ies' : 'y'} skipped)` : ''}`),
      h('ul', {}, ...issues.map((i) => h('li', { class: `is-${i.level}` }, i.entry ? `${i.entry}: ${i.message}` : i.message))));
    this.issues.append(details);
  }

  private renderThumb(el: HTMLElement, id: string, catalogUrl: string | undefined) {
    clear(el);
    const capture = this.captures.get(id);
    if (catalogUrl) {
      const img = h('img', { src: catalogUrl, alt: '', loading: 'lazy' });
      img.addEventListener('error', () => {
        clear(el);
        el.append(h('span', { class: 'thumb-note is-error' }, 'Preview missing'));
      });
      el.append(img, h('span', { class: 'thumb-tag' }, 'Factory render'));
    } else if (capture) {
      el.append(h('img', { src: capture, alt: '' }), h('span', { class: 'thumb-tag' }, 'Viewer capture'));
    } else {
      el.append(h('span', { class: 'thumb-note' }, 'No preview in package'));
    }
  }

  private card(a: ShowroomAsset): HTMLElement {
    const thumb = h('div', { class: 'thumb' });
    this.renderThumb(thumb, a.id, a.thumbnailUrl);
    const inCompare = this.compareIds.includes(a.id);
    const check = h('input', { type: 'checkbox', class: 'compare-check', 'aria-label': `Compare ${a.name}`, checked: inCompare,
      disabled: !inCompare && this.compareIds.length >= MAX_COMPARE });
    check.addEventListener('click', (e) => e.stopPropagation());
    check.addEventListener('change', () => this.cb.onToggleCompare(a.id, check.checked));
    const card = h('div', { class: `card${inCompare && this.compareMode ? ' is-compared' : ''}`, role: 'option', tabindex: 0, 'data-id': a.id, title: a.id },
      thumb,
      h('div', { class: 'card-body' },
        h('div', { class: 'card-title' }, a.name),
        h('div', { class: 'card-category' }, formatCategory(a.category)),
        h('div', { class: 'card-badges' }, validationBadge(a.validation.status), artBadge(a.artReview.status))),
      this.compareMode ? check : null);
    const activate = () => (this.compareMode ? this.cb.onToggleCompare(a.id, !this.compareIds.includes(a.id)) : this.cb.onSelect(a.id));
    card.addEventListener('click', activate);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        activate();
      }
    });
    return card;
  }

  private renderList() {
    clear(this.list);
    clear(this.meta);
    const s = this.source;
    if (s.kind === 'loading') {
      this.list.append(h('div', { class: 'gallery-state' }, h('div', { class: 'spinner' }), 'Reading catalog…'));
      return;
    }
    if (s.kind === 'error') {
      this.list.append(h('div', { class: 'gallery-state is-error' }, h('strong', {}, 'Catalog could not be read'), h('p', {}, s.message), h('code', {}, s.url)));
      return;
    }
    if (s.kind === 'missing' || s.catalog.assets.length === 0) {
      this.list.append(h('div', { class: 'gallery-state' },
        h('strong', {}, s.kind === 'missing' ? 'No runtime package found' : 'The catalog is empty'),
        h('p', {}, 'Build and package assets with the factory, then reload:'),
        h('code', {}, 'node tools/package.mjs <asset-id>'),
        h('p', { class: 'muted' }, s.kind === 'missing' ? `Looked for ${s.url}` : `Catalog: ${s.catalog.sourceUrl}`),
        h('p', { class: 'muted' }, 'You can still open a local .glb from the header.')));
      return;
    }
    const assets = filterAssets(s.catalog.assets, this.filter);
    this.meta.append(`${assets.length} of ${s.catalog.assets.length} assets`,
      this.compareMode ? h('span', { class: 'muted' }, ` · ${this.compareIds.length}/${MAX_COMPARE} in comparison`) : '');
    if (assets.length === 0) {
      this.list.append(h('div', { class: 'gallery-state' }, 'No assets match the filter.'));
      return;
    }
    for (const a of assets) this.list.append(this.card(a));
    this.setSelected(this.selectedId);
  }
}
