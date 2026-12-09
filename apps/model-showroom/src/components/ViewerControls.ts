// Viewport chrome: camera/presentation toolbar, studio lighting panel, animation bar, comparison
// options and the loading / error / empty overlay.
import { BACKGROUNDS, LIGHTING, type BackgroundKey, type LightingKey, type StudioSettings } from '../viewer/Studio';
import type { AnimationController } from '../viewer/AnimationController';
import { clear, h } from './dom';

export interface ControlsCallbacks {
  onReset(): void;
  onSettings(patch: Partial<StudioSettings>): void;
  onCompareScale(mode: 'true' | 'normalised'): void;
}

function toggle(label: string, on: boolean, onChange: (v: boolean) => void): HTMLButtonElement {
  const b = h('button', { class: `tool${on ? ' is-on' : ''}`, type: 'button', 'aria-pressed': String(on) }, label);
  b.addEventListener('click', () => {
    const v = b.getAttribute('aria-pressed') !== 'true';
    b.setAttribute('aria-pressed', String(v));
    b.classList.toggle('is-on', v);
    onChange(v);
  });
  return b;
}

function slider(label: string, min: number, max: number, step: number, value: number, onInput: (v: number) => void, fmt = (v: number) => v.toFixed(2)) {
  const input = h('input', { type: 'range', min, max, step, value, 'aria-label': label });
  const out = h('output', {}, fmt(value));
  input.addEventListener('input', () => {
    const v = Number(input.value);
    out.textContent = fmt(v);
    onInput(v);
  });
  return h('label', { class: 'field' }, h('span', {}, label), input, out);
}

function select<T extends string>(label: string, options: Record<T, { label: string }>, value: T, onChange: (v: T) => void) {
  const s = h('select', { class: 'input', 'aria-label': label }, ...Object.entries<{ label: string }>(options).map(([k, o]) => h('option', { value: k, selected: k === value }, o.label)));
  s.addEventListener('change', () => onChange(s.value as T));
  return h('label', { class: 'field' }, h('span', {}, label), s);
}

export class ViewerControls {
  readonly toolbar: HTMLElement;
  readonly lightPanel: HTMLElement;
  readonly animationBar = h('div', { class: 'anim-bar', hidden: true });
  readonly compareBar = h('div', { class: 'compare-bar', hidden: true });
  readonly overlay = h('div', { class: 'overlay', hidden: true });
  readonly gpuReadout = h('div', { class: 'gpu-readout', title: 'renderer.info.memory: GPU geometries and textures currently allocated' });

  constructor(settings: StudioSettings, cb: ControlsCallbacks) {
    const lightBtn = h('button', { class: 'tool', type: 'button', 'aria-expanded': 'false' }, 'Studio');
    this.lightPanel = h('div', { class: 'light-panel', hidden: true },
      select<BackgroundKey>('Background', BACKGROUNDS, settings.background, (v) => cb.onSettings({ background: v })),
      select<LightingKey>('Lighting', LIGHTING, settings.lighting, (v) => cb.onSettings({ lighting: v })),
      slider('Key light', 0, 6, 0.1, settings.keyIntensity, (v) => cb.onSettings({ keyIntensity: v })),
      slider('Environment', 0, 2, 0.05, settings.environmentIntensity, (v) => cb.onSettings({ environmentIntensity: v })),
      slider('Exposure', 0.3, 2.5, 0.05, settings.exposure, (v) => cb.onSettings({ exposure: v })),
      h('div', { class: 'field-row' },
        toggle('Shadows', settings.shadows, (v) => cb.onSettings({ shadows: v })),
        toggle('Contact shadow', settings.contactShadows, (v) => cb.onSettings({ contactShadows: v })),
        toggle('AO (street)', settings.ambientOcclusion, (v) => cb.onSettings({ ambientOcclusion: v }))));
    lightBtn.addEventListener('click', () => {
      const open = this.lightPanel.hidden === true;
      this.lightPanel.hidden = !open;
      lightBtn.setAttribute('aria-expanded', String(open));
      lightBtn.classList.toggle('is-on', open);
    });
    const reset = h('button', { class: 'tool', type: 'button', title: 'Frame the model again (F)' }, 'Reset camera');
    reset.addEventListener('click', () => cb.onReset());
    this.toolbar = h('div', { class: 'toolbar' },
      reset,
      toggle('Turntable', settings.turntable, (v) => cb.onSettings({ turntable: v })),
      toggle('Bounds', settings.bounds, (v) => cb.onSettings({ bounds: v })),
      lightBtn);

    const scaleSel = h('select', { class: 'input', 'aria-label': 'Comparison scale' },
      h('option', { value: 'true' }, 'True scale (metres)'),
      h('option', { value: 'normalised' }, 'Normalised height'));
    scaleSel.addEventListener('change', () => cb.onCompareScale(scaleSel.value as 'true' | 'normalised'));
    this.compareBar.append(h('span', { class: 'muted' }, 'Scale'), scaleSel);
  }

  setAnimation(ctrl: AnimationController | null) {
    clear(this.animationBar);
    this.animationBar.hidden = !ctrl;
    if (!ctrl) return;
    const clipSel = h('select', { class: 'input', 'aria-label': 'Animation clip' },
      ...ctrl.clips.map((c) => h('option', { value: c.name, selected: c === ctrl.current }, `${c.name} · ${c.duration.toFixed(2)} s`)));
    const play = h('button', { class: 'tool is-primary', type: 'button' }, ctrl.playing ? 'Pause' : 'Play');
    const syncPlay = () => {
      play.textContent = ctrl.playing ? 'Pause' : 'Play';
      play.setAttribute('aria-pressed', String(ctrl.playing));
    };
    play.addEventListener('click', () => {
      ctrl.setPlaying(!ctrl.playing);
      syncPlay();
    });
    clipSel.addEventListener('change', () => {
      ctrl.select(clipSel.value, ctrl.playing);
      syncPlay();
    });
    const speed = slider('Speed', 0.1, 2, 0.05, ctrl.speed, (v) => ctrl.setSpeed(v), (v) => `${v.toFixed(2)}×`);
    this.animationBar.append(h('span', { class: 'anim-label' }, 'Animation'), clipSel, play, speed);
    syncPlay();
  }

  setCompareBar(visible: boolean) {
    this.compareBar.hidden = !visible;
  }

  showLoading(name: string) {
    clear(this.overlay);
    this.overlay.hidden = false;
    this.overlay.className = 'overlay is-loading';
    this.overlay.append(h('div', { class: 'overlay-box' }, h('div', { class: 'spinner' }), h('div', {}, `Loading ${name}…`)));
  }

  showError(title: string, message: string, url: string | undefined, details: string[], onRetry?: () => void) {
    clear(this.overlay);
    this.overlay.hidden = false;
    this.overlay.className = 'overlay is-error';
    const retry = onRetry ? h('button', { class: 'tool', type: 'button' }, 'Retry') : null;
    retry?.addEventListener('click', () => onRetry?.());
    this.overlay.append(h('div', { class: 'overlay-box', role: 'alert' },
      h('strong', {}, title), h('p', {}, message),
      details.length ? h('ul', {}, ...details.map((d) => h('li', {}, d))) : null,
      url ? h('code', { class: 'path' }, url) : null,
      retry));
  }

  showEmpty(text: string) {
    clear(this.overlay);
    this.overlay.hidden = false;
    this.overlay.className = 'overlay is-empty';
    this.overlay.append(h('div', { class: 'overlay-box' }, h('p', {}, text)));
  }

  hideOverlay() {
    this.overlay.hidden = true;
    clear(this.overlay);
  }

  setGpu(text: string) {
    this.gpuReadout.textContent = text;
  }
}
