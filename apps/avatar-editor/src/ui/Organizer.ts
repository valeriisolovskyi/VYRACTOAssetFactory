// The organizer panel: opens for one slot (from a click on the avatar or a tab) and offers type,
// colour and size. It only edits the config through callbacks; the app applies it to the avatar.
import { Color } from 'three';
import {
  ACCESSORY_SLOTS,
  OPTIONAL_SLOTS,
  PALETTES,
  SIZES,
  PANEL_LABELS,
  type Panel,
  fitsNatively,
  optionsFor,
  type AvatarConfig,
  type Size,
  type Slot,
  type WardrobeIndex,
} from '../core/wardrobe';

export interface OrganizerCallbacks {
  onItem(slot: Slot, logical: string | null): void;
  onColor(slot: Slot, hex: string | null): void;
  onSize(slot: Slot, size: Size): void;
  onTab(slot: Panel): void;
  onSkin(hex: string | null): void;
  onClose(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export class Organizer {
  readonly root = el('aside', 'organizer');
  private tabs = el('nav', 'org-tabs');
  private body = el('div', 'org-body');
  slot: Panel | null = null;

  constructor(private readonly cb: OrganizerCallbacks) {
    const head = el('header', 'org-head');
    const title = el('h2', '', 'Органайзер');
    const close = el('button', 'org-close', '×');
    close.title = 'Закрыть (Esc)';
    close.addEventListener('click', () => cb.onClose());
    head.append(title, close);
    this.root.append(head, this.tabs, this.body);
    this.root.dataset.open = 'false';
  }

  /** Re-renders for the given slot (null closes). `hairBuiltIn`: v0 bodies carry hair; only colour applies. */
  render(index: WardrobeIndex, cfg: AvatarConfig, slots: Panel[], slot: Panel | null, hairBuiltIn: boolean) {
    this.slot = slot;
    this.root.dataset.open = slot ? 'true' : 'false';
    this.tabs.replaceChildren(
      ...slots.map((s) => {
        const b = el('button', 'org-tab', PANEL_LABELS[s]);
        b.dataset.slot = s;
        b.setAttribute('aria-pressed', String(s === slot));
        b.addEventListener('click', () => this.cb.onTab(s));
        return b;
      }),
    );
    this.body.replaceChildren();
    if (!slot) return;
    if (slot === 'skin') return this.renderSkin(cfg);
    const choice = cfg.outfit[slot];

    // Type
    const opts = optionsFor(index, cfg.body, slot);
    const typeSec = this.section('Тип');
    const grid = el('div', 'org-grid');
    if (OPTIONAL_SLOTS.has(slot) && !(slot === 'hair' && hairBuiltIn)) {
      grid.append(this.option(slot === 'hair' ? 'Без волос' : 'Нет', !choice, () => this.cb.onItem(slot, null)));
    }
    for (const o of opts) {
      const b = this.option(o.label, choice?.item === o.logical, () => this.cb.onItem(slot, o.logical), o.logical);
      if (!fitsNatively(index, o.logical, cfg.body)) {
        b.classList.add('refit');
        b.title = 'Сшито для другого тела, подогнано по скелету';
      }
      grid.append(b);
    }
    if (slot === 'hair' && hairBuiltIn && !opts.length) grid.append(el('p', 'org-note', 'Причёски этого тела встроены в модель; отдельные причёски появятся с wardrobe v1. Цвет можно менять.'));
    typeSec.append(grid);

    // Colour
    const colSec = this.section('Цвет');
    const sw = el('div', 'org-swatches');
    const current = slot === 'hair' && hairBuiltIn && !choice ? (cfg.hairColor ?? null) : (choice?.color ?? null);
    const orig = el('button', 'org-swatch org-swatch-orig', 'Исходный');
    orig.setAttribute('aria-pressed', String(current === null));
    orig.addEventListener('click', () => this.cb.onColor(slot, null));
    sw.append(orig);
    const item = choice ? opts.find((o) => o.logical === choice.item) : undefined;
    const factory = (item?.palette ?? []).slice(1).map((c) => '#' + new Color().setRGB(c[0], c[1], c[2]).getHexString());
    const all = [...factory, ...PALETTES[slot === 'hair' || slot === 'beard' || slot === 'brows' ? 'hair' : 'cloth'].filter((h) => !factory.includes(h))];
    for (const hex of all) {
      const b = el('button', 'org-swatch');
      b.style.background = hex;
      b.title = hex;
      b.dataset.color = hex;
      b.setAttribute('aria-pressed', String(current === hex));
      b.addEventListener('click', () => this.cb.onColor(slot, hex));
      sw.append(b);
    }
    const picker = el('input', 'org-picker');
    picker.type = 'color';
    picker.value = current ?? '#888888';
    picker.title = 'Любой цвет';
    picker.addEventListener('input', () => this.cb.onColor(slot, picker.value));
    sw.append(picker);
    colSec.append(sw);
    const disabled = !choice && !(slot === 'hair' && hairBuiltIn);
    colSec.toggleAttribute('data-disabled', disabled);

    // Size (garments only)
    if (slot !== 'hair' && !ACCESSORY_SLOTS.has(slot)) {
      const sizeSec = this.section('Размер');
      const row = el('div', 'org-sizes');
      for (const s of SIZES) {
        const b = el('button', 'org-size', s);
        b.dataset.size = s;
        b.setAttribute('aria-pressed', String((choice?.size ?? 'M') === s));
        b.addEventListener('click', () => this.cb.onSize(slot, s));
        row.append(b);
      }
      sizeSec.append(row);
      sizeSec.toggleAttribute('data-disabled', !choice);
    }
  }

  private renderSkin(cfg: AvatarConfig) {
    const sec = this.section('Тон кожи');
    const sw = el('div', 'org-swatches');
    const current = cfg.skin ?? null;
    const orig = el('button', 'org-swatch org-swatch-orig', 'Исходный');
    orig.setAttribute('aria-pressed', String(current === null));
    orig.addEventListener('click', () => this.cb.onSkin(null));
    sw.append(orig);
    for (const hex of PALETTES.skin) {
      const b = el('button', 'org-swatch');
      b.style.background = hex;
      b.dataset.color = hex;
      b.setAttribute('aria-pressed', String(current === hex));
      b.addEventListener('click', () => this.cb.onSkin(hex));
      sw.append(b);
    }
    const picker = el('input', 'org-picker');
    picker.type = 'color';
    picker.value = current ?? '#c98e66';
    picker.addEventListener('input', () => this.cb.onSkin(picker.value));
    sw.append(picker);
    sec.append(sw);
    const note = this.section('Лицо');
    note.append(
      el('p', 'org-note', 'Брови и щетина берут цвет волос. Форма лица, борода и брови разных форм появятся, когда фабрика сделает их отдельными вещами (тело и рост меняются сверху).'),
    );
  }

  private section(title: string): HTMLElement {
    const s = el('section', 'org-sec');
    s.append(el('h3', '', title));
    this.body.append(s);
    return s;
  }

  private option(label: string, on: boolean, click: () => void, id?: string): HTMLButtonElement {
    const b = el('button', 'org-opt', label);
    b.setAttribute('aria-pressed', String(on));
    if (id) b.dataset.item = id;
    b.addEventListener('click', click);
    return b;
  }
}
