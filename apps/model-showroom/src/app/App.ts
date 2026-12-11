// Application controller: owns the state (catalog, mode, selection) and connects the catalog,
// the loader, the studio and the UI components. Only one set of models is in GPU memory at a
// time: switching assets disposes the previous model before the next one is loaded.
import { catalogUrlFrom, loadCatalog, type CatalogResult } from '../catalog/load';
import type { Catalog, ShowroomAsset } from '../catalog/types';
import { DetailsPanel } from '../components/DetailsPanel';
import { h } from '../components/dom';
import { Gallery, MAX_COMPARE } from '../components/Gallery';
import { artBadge, validationBadge } from '../components/status';
import { ViewerControls } from '../components/ViewerControls';
import { AssetLoadError, AssetLoader, type LoadedAsset } from '../loaders/AssetLoader';
import { disposeObject } from '../viewer/dispose';
import { Exhibit } from '../viewer/Exhibit';
import { AnimationMixer, Box3, Group, Vector3 } from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { computePresentation, layoutRow, normalisedScale, podiumFor } from '../viewer/framing';
import { Studio, type StudioSettings } from '../viewer/Studio';
import { log } from './log';

type Mode = 'single' | 'compare';
/** Review composition entry: world position in metres, rotation in degrees; clip/t pose a character (frozen frame). */
interface ComposeItem { id: string; x: number; z: number; y?: number; rotY?: number; clip?: string; t?: number }
const COMPARE_TARGET_HEIGHT = 2;

export class App {
  private readonly studio: Studio;
  private readonly loader: AssetLoader;
  private readonly gallery: Gallery;
  private readonly details = new DetailsPanel();
  private readonly controls: ViewerControls;
  private readonly modeButtons: Record<Mode, HTMLButtonElement>;
  private readonly catalogInfo = h('div', { class: 'catalog-info' });
  private catalog: Catalog | null = null;
  private mode: Mode = 'single';
  private selectedId: string | null = null;
  private exhibits: Exhibit[] = [];
  private compareIds: string[] = [];
  private composition: Group | null = null;
  private compareLoaded = new Map<string, LoadedAsset>();
  private compareScale: 'true' | 'normalised' = 'true';
  private generation = 0;
  private abort: AbortController | null = null;
  private gpuTimer = 0;

  constructor(root: HTMLElement) {
    const viewport = h('main', { class: 'viewport' });
    const stageEl = h('div', { class: 'stage' });
    viewport.append(stageEl);
    this.studio = new Studio(stageEl);
    this.loader = new AssetLoader(this.studio.renderer, new URL('basis/', document.baseURI).href);
    this.gallery = new Gallery({ onSelect: (id) => this.select(id), onToggleCompare: (id, on) => this.toggleCompare(id, on) });
    this.controls = new ViewerControls(this.studio.settings, {
      onReset: () => this.studio.frameAll(),
      onSettings: (p) => this.studio.update(p),
      onCompareScale: (m) => {
        this.compareScale = m;
        void this.refreshCompare();
      },
    });
    viewport.append(
      h('div', { class: 'viewport-top' }, this.controls.toolbar, this.controls.compareBar),
      this.controls.lightPanel,
      this.controls.animationBar,
      this.controls.overlay,
      this.controls.gpuReadout,
    );

    const fileInput = h('input', { type: 'file', accept: '.glb,model/gltf-binary', hidden: true });
    fileInput.addEventListener('change', () => {
      const f = fileInput.files?.[0];
      if (f) void this.openLocal(f);
      fileInput.value = '';
    });
    const openBtn = h('button', { class: 'tool', type: 'button', title: 'Inspect a .glb that is not in the catalog' }, 'Open local GLB');
    openBtn.addEventListener('click', () => fileInput.click());
    this.modeButtons = {
      single: h('button', { class: 'seg is-on', type: 'button' }, 'Single'),
      compare: h('button', { class: 'seg', type: 'button' }, 'Compare'),
    };
    this.modeButtons.single.addEventListener('click', () => this.setMode('single'));
    this.modeButtons.compare.addEventListener('click', () => this.setMode('compare'));

    root.append(
      h('header', { class: 'topbar' },
        h('div', { class: 'brand' }, h('span', { class: 'brand-mark' }, 'VYRACTO'), h('span', { class: 'brand-sub' }, 'Model Showroom')),
        this.catalogInfo,
        h('div', { class: 'topbar-actions' }, h('div', { class: 'segmented', role: 'group', 'aria-label': 'Presentation mode' }, this.modeButtons.single, this.modeButtons.compare), openBtn, fileInput)),
      h('div', { class: 'layout' }, this.gallery.el, viewport, this.details.el),
    );

    this.gpuTimer = window.setInterval(() => {
      const g = this.studio.gpuStats();
      this.controls.setGpu(`GPU ${g.geometries} geometries · ${g.textures} textures · ${g.calls} draw calls`);
    }, 500);
    window.addEventListener('keydown', (e) => {
      if (e.key === 'f' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)) this.studio.frameAll();
    });
    window.addEventListener('pagehide', () => this.dispose());
    this.exposeDebugHandle();
  }

  async start() {
    const target = catalogUrlFrom(window.location, import.meta.env.VITE_SHOWROOM_CATALOG as string | undefined);
    const url = target.url;
    this.gallery.setSource({ kind: 'loading', url });
    this.controls.showEmpty('Reading catalog…');
    const result: CatalogResult = target.ok ? await loadCatalog(url) : { kind: 'error', url, message: target.message };
    if (result.kind === 'ok') {
      this.catalog = result.catalog;
      const c = result.catalog;
      this.catalogInfo.textContent = `${c.assets.length} asset${c.assets.length === 1 ? '' : 's'}${c.generatedAt ? ` · packaged ${new Date(c.generatedAt).toLocaleString()}` : ''}`;
      this.gallery.setSource(result);
      for (const i of c.issues) (i.level === 'error' ? log.error : log.warn)(`catalog: ${i.entry ? `${i.entry}: ` : ''}${i.message}`);
    } else {
      this.gallery.setSource(result);
      this.catalogInfo.textContent = result.kind === 'missing' ? 'No runtime package' : 'Catalog error';
      if (result.kind === 'error') log.error(`catalog ${result.url}: ${result.message}`);
      else log.warn(`no catalog at ${result.url}`);
    }
    const initial = new URLSearchParams(window.location.hash.slice(1));
    const compare = initial.get('compare');
    const asset = initial.get('asset');
    if (compare && this.catalog) {
      this.compareIds = compare.split(',').filter((id) => this.find(id)).slice(0, MAX_COMPARE);
      this.setMode('compare');
    } else if (asset && this.find(asset)) {
      this.select(asset);
    } else if (this.catalog && this.catalog.assets.length > 0) {
      this.controls.showEmpty('Select an asset from the list.');
    } else {
      this.controls.showEmpty(result.kind === 'error' ? 'The catalog could not be read. See the list on the left.' : 'No assets to show yet.');
    }
  }

  private find(id: string): ShowroomAsset | undefined {
    return this.catalog?.assets.find((a) => a.id === id);
  }

  /** Cancels in-flight loads and disposes every displayed model. */
  private clearStage() {
    this.generation++;
    this.abort?.abort();
    this.abort = new AbortController();
    const cached = new Set(this.compareLoaded.values());
    for (const e of this.exhibits) {
      const loaded = e.release();
      if (!cached.has(loaded)) disposeObject(loaded.scene);
    }
    this.exhibits = [];
    this.studio.setExhibits([]);
    this.controls.setAnimation(null);
    this.clearComposition();
  }

  private clearCompareCache() {
    for (const l of this.compareLoaded.values()) disposeObject(l.scene);
    this.compareLoaded.clear();
  }

  private setMode(mode: Mode) {
    if (mode === this.mode && mode === 'single') return;
    this.mode = mode;
    this.modeButtons.single.classList.toggle('is-on', mode === 'single');
    this.modeButtons.compare.classList.toggle('is-on', mode === 'compare');
    this.controls.setCompareBar(mode === 'compare');
    if (mode === 'compare') {
      if (this.compareIds.length === 0 && this.selectedId) this.compareIds = [this.selectedId];
      this.clearStage();
      this.gallery.setCompare(true, this.compareIds);
      void this.refreshCompare();
    } else {
      this.clearStage();
      this.clearCompareCache();
      this.gallery.setCompare(false, this.compareIds);
      const id = this.selectedId ?? this.compareIds[0] ?? null;
      if (id) this.select(id);
      else {
        this.details.showNothing();
        this.controls.showEmpty('Select an asset from the list.');
      }
    }
  }

  select(id: string) {
    const asset = this.find(id);
    if (!asset) return;
    if (this.mode === 'compare') this.setMode('single');
    this.selectedId = id;
    this.gallery.setSelected(id);
    history.replaceState(null, '', `#asset=${encodeURIComponent(id)}`);
    void this.showSingle(asset, asset.glbUrl, asset.name);
  }

  private async openLocal(file: File) {
    if (this.mode === 'compare') {
      this.mode = 'single';
      this.modeButtons.single.classList.add('is-on');
      this.modeButtons.compare.classList.remove('is-on');
      this.controls.setCompareBar(false);
      this.clearCompareCache();
      this.gallery.setCompare(false, this.compareIds);
    }
    this.selectedId = null;
    this.gallery.setSelected(null);
    history.replaceState(null, '', '#');
    await this.showSingle(null, file, file.name);
  }

  private async showSingle(asset: ShowroomAsset | null, source: string | File, name: string) {
    this.clearStage();
    const gen = this.generation;
    const signal = this.abort!.signal;
    this.controls.showLoading(name);
    if (asset) this.details.show(asset, null);
    else this.details.show(null, null, name);
    let loaded: LoadedAsset;
    try {
      loaded = await this.loader.load(source, signal);
    } catch (e) {
      if (gen !== this.generation) return;
      this.reportLoadError(name, e, () => void this.showSingle(asset, source, name));
      return;
    }
    if (gen !== this.generation) {
      disposeObject(loaded.scene);
      return;
    }
    const exhibit = new Exhibit(loaded, this.studio.podiumMaterials, name);
    this.exhibits = [exhibit];
    this.studio.setFraming('three-quarter');
    this.studio.setExhibits([exhibit]);
    this.studio.frameAll();
    if (exhibit.animation) exhibit.animation.select(exhibit.animation.clips[0]!.name, true);
    this.controls.setAnimation(exhibit.animation);
    this.controls.hideOverlay();
    const runtime = { loaded, stats: exhibit.stats };
    if (asset) this.details.show(asset, runtime);
    else this.details.show(null, runtime, name);
    if (asset && !asset.thumbnailUrl) {
      // Real render of the loaded model, kept for this session only and labelled as a viewer capture.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (gen === this.generation) this.gallery.setCapture(asset.id, this.studio.capture());
      }));
    }
  }

  private reportLoadError(name: string, e: unknown, retry: () => void) {
    if (e instanceof AssetLoadError) {
      if (e.kind === 'aborted') return;
      log.error(`load failed (${e.kind}) ${e.url}: ${e.message}`, e.details);
      this.controls.showError(`Could not load ${name}`, e.message, e.url.startsWith('local:') ? undefined : e.url, e.details, retry);
    } else {
      log.error('unexpected load error', e);
      this.controls.showError(`Could not load ${name}`, (e as Error)?.message ?? String(e), undefined, [], retry);
    }
  }

  private toggleCompare(id: string, on: boolean) {
    const has = this.compareIds.includes(id);
    if (on && !has && this.compareIds.length < MAX_COMPARE) this.compareIds = [...this.compareIds, id];
    else if (!on && has) this.compareIds = this.compareIds.filter((x) => x !== id);
    this.gallery.setCompare(true, this.compareIds);
    history.replaceState(null, '', `#compare=${this.compareIds.map(encodeURIComponent).join(',')}`);
    void this.refreshCompare();
  }

  /** Loads the comparison set (sequentially, reusing models already loaded) and lays it out. */
  private async refreshCompare() {
    // Detach current exhibits but keep their models for reuse.
    this.generation++;
    this.abort?.abort();
    this.abort = new AbortController();
    const gen = this.generation;
    const signal = this.abort.signal;
    for (const e of this.exhibits) e.release();
    this.exhibits = [];
    this.studio.setExhibits([]);
    for (const [id, l] of this.compareLoaded) {
      if (!this.compareIds.includes(id)) {
        disposeObject(l.scene);
        this.compareLoaded.delete(id);
      }
    }
    const assets = this.compareIds.map((id) => this.find(id)).filter((a): a is ShowroomAsset => !!a);
    this.details.showComparison(assets);
    if (assets.length === 0) {
      this.controls.showEmpty('Tick up to four assets in the list to compare them on separate podiums.');
      return;
    }
    const failures: string[] = [];
    for (const a of assets) {
      if (this.compareLoaded.has(a.id)) continue;
      this.controls.showLoading(a.name);
      try {
        const l = await this.loader.load(a.glbUrl, signal);
        if (gen !== this.generation) {
          disposeObject(l.scene);
          return;
        }
        this.compareLoaded.set(a.id, l);
      } catch (e) {
        if (gen !== this.generation) return;
        failures.push(`${a.name}: ${(e as Error).message}`);
        log.error(`compare load failed ${a.glbUrl}`, e);
      }
    }
    if (gen !== this.generation) return;
    const shown = assets.filter((a) => this.compareLoaded.has(a.id));
    // Measure each model once, then give every exhibit the same podium so the row reads as one set.
    const prepared = shown.map((a) => {
      const l = this.compareLoaded.get(a.id)!;
      const size = computePresentation(new Box3().setFromObject(l.scene, true)).size;
      const scale = this.compareScale === 'normalised' ? normalisedScale(size, COMPARE_TARGET_HEIGHT) : 1;
      return { a, l, scale, scaled: size.clone().multiplyScalar(scale) };
    });
    const maxSize = prepared.reduce((m, p) => m.max(p.scaled), new Vector3());
    const podium = podiumFor(new Vector3(Math.max(maxSize.x, maxSize.z), maxSize.y, Math.max(maxSize.x, maxSize.z)));
    const exhibits = prepared.map(({ a, l, scale }) => {
      const ex = new Exhibit(l, this.studio.podiumMaterials, a.name, scale, podium);
      if (ex.animation) ex.animation.select(ex.animation.clips[0]!.name, true);
      return ex;
    });
    const gap = podium.width * 0.35;
    this.exhibits = exhibits;
    this.studio.setFraming('front');
    this.studio.setExhibits(exhibits, layoutRow(exhibits.map((e) => e.width), gap));
    exhibits.forEach((ex, i) => {
      const a = prepared[i]!.a;
      const scaleNote = ex.wrapper.scale.x !== 1 ? ` · shown ${ex.wrapper.scale.x.toFixed(2)}×` : '';
      this.studio.addLabel(ex, h('div', { class: 'label' },
        h('div', { class: 'label-name' }, a.name),
        h('div', { class: 'label-meta' }, `${ex.stats.size.y.toFixed(2)} m tall${scaleNote}`),
        h('div', { class: 'label-badges' }, validationBadge(a.validation.status), artBadge(a.artReview.status))));
    });
    this.studio.frameAll();
    if (failures.length) this.controls.showError('Some assets could not be loaded', 'They are left out of the comparison.', undefined, failures);
    else this.controls.hideOverlay();
  }

  /**
   * Review-only: replaces the stage with catalogue assets placed at true scale at the given world
   * positions (metres, y up, rotY in degrees), without podiums, e.g. props on the street section in
   * front of a building. Models are not modified; repeated ids are cloned. Resolves to the ids shown.
   */
  private async compose(items: ComposeItem[]): Promise<string[]> {
    this.generation++;
    this.abort?.abort();
    this.clearStage();
    const group = new Group();
    group.name = 'composition';
    const cache = new Map<string, LoadedAsset>();
    const shown: string[] = [];
    for (const it of items) {
      const a = this.find(it.id);
      if (!a) continue;
      let l = cache.get(it.id);
      if (!l) {
        l = await this.loader.load(a.glbUrl);
        cache.set(it.id, l);
      }
      const first = !group.children.some((c) => c.userData.assetId === it.id);
      const obj = first ? l.scene : (cloneSkinned(l.scene) as Group);
      obj.userData.assetId = it.id;
      obj.position.set(it.x, it.y ?? 0, it.z);
      obj.rotation.set(0, ((it.rotY ?? 0) * Math.PI) / 180, 0);
      obj.traverse((o) => {
        const m = o as { isMesh?: boolean; castShadow: boolean; receiveShadow: boolean };
        if (m.isMesh) m.castShadow = m.receiveShadow = true;
      });
      const clip = it.clip ? l.animations.find((c) => c.name === it.clip) : undefined;
      if (clip) {
        // Freeze one frame of the clip: the mixer poses the skeleton once and is then dropped.
        const mixer = new AnimationMixer(obj);
        mixer.clipAction(clip).play();
        mixer.update(it.t ?? 0);
      }
      group.add(obj);
      shown.push(it.id);
    }
    this.composition = group;
    this.studio.setComposition(group);
    this.controls.hideOverlay();
    return shown;
  }

  private clearComposition() {
    if (!this.composition) return;
    this.studio.setComposition(null);
    disposeObject(this.composition);
    this.composition = null;
  }

  /** Read-only handle for automated browser checks (see README). */
  private exposeDebugHandle() {
    (window as unknown as { __showroom: unknown }).__showroom = {
      gpu: () => this.studio.gpuStats(),
      frames: () => this.studio.frameCount,
      state: () => ({ mode: this.mode, selected: this.selectedId, compare: [...this.compareIds], exhibits: this.exhibits.map((e) => e.label) }),
      select: (id: string) => this.select(id),
      camera: () => ({ position: this.studio.camera.position.toArray(), target: this.studio.controls.target.toArray() }),
      lookAt: (position: [number, number, number], target: [number, number, number]) => this.studio.lookAt(position, target),
      frame: () => this.studio.frameAll(),
      compose: (items: ComposeItem[]) => this.compose(items),
      /** Review-only: change studio settings (e.g. { lighting: 'street' }) for screenshots. */
      studio: (patch: Partial<StudioSettings>) => this.studio.update(patch),
    };
  }

  dispose() {
    window.clearInterval(this.gpuTimer);
    this.clearStage();
    this.clearCompareCache();
    this.loader.dispose();
    this.studio.dispose();
  }
}
