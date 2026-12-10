// "Мои аватары" and "Мой гардероб": named saves kept in localStorage (prototype; no backend).
// Avatars store the full config; wardrobe entries store only the clothes (no hair, body, height),
// so a saved outfit can be put on any avatar.
import type { AvatarConfig, Slot, SlotChoice } from '../core/wardrobe';

export interface SavedAvatar {
  id: string;
  name: string;
  savedAt: number;
  thumb: string;
  config: unknown; // re-validated with parseConfig on load
}
export interface SavedOutfit {
  id: string;
  name: string;
  savedAt: number;
  thumb: string;
  outfit: unknown; // re-validated on load
}

const KEYS = { avatars: 'vyracto.avatar-editor.avatars.v1', outfits: 'vyracto.avatar-editor.outfits.v1' } as const;
const MAX = 60;
const CLOTHES: Slot[] = ['top', 'outer', 'bottom', 'feet', 'head'];

function read<T>(key: string): T[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}
function write(key: string, v: unknown[]): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(v));
    return true;
  } catch {
    return false; // quota
  }
}
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const safeThumb = (s: string) => (/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(s) ? s : '');

/** Clothes only (hair stays with the avatar). */
export function outfitOf(cfg: AvatarConfig): Partial<Record<Slot, SlotChoice | null>> {
  const o: Partial<Record<Slot, SlotChoice | null>> = {};
  for (const s of CLOTHES) o[s] = cfg.outfit[s] ? { ...cfg.outfit[s]! } : null;
  return o;
}

export interface LibraryCallbacks {
  current(): AvatarConfig;
  thumbnail(): string;
  loadAvatar(raw: unknown): void;
  wearOutfit(raw: unknown): void;
  message(text: string): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export class Library {
  readonly root = el('aside', 'library');
  private tab: 'avatars' | 'outfits' = 'avatars';
  private list = el('div', 'lib-list');
  private nameIn = el('input', 'lib-name');
  private tabs = el('nav', 'org-tabs');

  constructor(private readonly cb: LibraryCallbacks) {
    this.root.dataset.open = 'false';
    const head = el('header', 'org-head');
    const close = el('button', 'org-close', '×');
    close.addEventListener('click', () => this.toggle(false));
    head.append(el('h2', '', 'Сохранённое'), close);
    const row = el('div', 'lib-save');
    this.nameIn.maxLength = 40;
    const save = el('button', 'lib-save-btn', 'Сохранить');
    save.addEventListener('click', () => this.save());
    this.nameIn.addEventListener('keydown', (e) => e.key === 'Enter' && this.save());
    row.append(this.nameIn, save);
    this.root.append(head, this.tabs, row, this.list);
    this.render();
  }

  toggle(open?: boolean) {
    const next = open ?? this.root.dataset.open !== 'true';
    this.root.dataset.open = String(next);
    if (next) this.render();
  }

  private setTab(t: 'avatars' | 'outfits') {
    this.tab = t;
    this.render();
  }

  private save() {
    const name = this.nameIn.value.trim();
    const cfg = this.cb.current();
    const thumb = this.cb.thumbnail();
    if (this.tab === 'avatars') {
      const all = read<SavedAvatar>(KEYS.avatars);
      const entry: SavedAvatar = { id: uid(), name: name || `Аватар ${all.length + 1}`, savedAt: Date.now(), thumb, config: structuredClone(cfg) };
      if (!write(KEYS.avatars, [entry, ...all].slice(0, MAX))) return this.cb.message('Не хватило места в браузере');
      this.cb.message(`Аватар «${entry.name}» сохранён`);
    } else {
      const all = read<SavedOutfit>(KEYS.outfits);
      const entry: SavedOutfit = { id: uid(), name: name || `Образ ${all.length + 1}`, savedAt: Date.now(), thumb, outfit: outfitOf(cfg) };
      if (!write(KEYS.outfits, [entry, ...all].slice(0, MAX))) return this.cb.message('Не хватило места в браузере');
      this.cb.message(`Образ «${entry.name}» добавлен в гардероб`);
    }
    this.nameIn.value = '';
    this.render();
  }

  private remove(id: string) {
    const key = this.tab === 'avatars' ? KEYS.avatars : KEYS.outfits;
    write(key, read<{ id: string }>(key).filter((e) => e.id !== id));
    this.render();
  }

  render() {
    this.tabs.replaceChildren(
      ...(
        [
          ['avatars', 'Мои аватары'],
          ['outfits', 'Мой гардероб'],
        ] as const
      ).map(([t, label]) => {
        const b = el('button', 'org-tab', label);
        b.dataset.tab = t;
        b.setAttribute('aria-pressed', String(this.tab === t));
        b.addEventListener('click', () => this.setTab(t));
        return b;
      }),
    );
    this.nameIn.placeholder = this.tab === 'avatars' ? 'Имя аватара' : 'Название образа';
    const entries =
      this.tab === 'avatars' ? read<SavedAvatar>(KEYS.avatars) : read<SavedOutfit>(KEYS.outfits);
    this.list.replaceChildren();
    if (!entries.length) {
      this.list.append(
        el(
          'p',
          'org-note',
          this.tab === 'avatars'
            ? 'Пока пусто. Настрой аватара и нажми «Сохранить»: сохранятся тело, рост, фигура, причёска и одежда.'
            : 'Пока пусто. «Сохранить» кладёт текущую одежду (без причёски и тела) в гардероб; потом её можно надеть на любого аватара.',
        ),
      );
      return;
    }
    for (const e of entries) {
      if (!e || typeof e.id !== 'string') continue;
      const card = el('div', 'lib-card');
      card.dataset.id = e.id;
      const img = el('img');
      img.src = safeThumb(String(e.thumb ?? ''));
      img.alt = '';
      const name = el('span', 'lib-card-name', String(e.name ?? '').slice(0, 40));
      const use = el('button', 'lib-use', this.tab === 'avatars' ? 'Загрузить' : 'Надеть');
      use.addEventListener('click', () =>
        this.tab === 'avatars' ? this.cb.loadAvatar((e as SavedAvatar).config) : this.cb.wearOutfit((e as SavedOutfit).outfit),
      );
      const del = el('button', 'lib-del', '🗑');
      del.title = 'Удалить';
      del.addEventListener('click', () => this.remove(e.id));
      card.append(img, name, use, del);
      this.list.append(card);
    }
  }
}
