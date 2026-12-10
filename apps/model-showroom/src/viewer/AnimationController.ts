// One AnimationMixer per displayed model. Created only when the loaded file has clips, and
// disposed (actions stopped, clips and root uncached) when the model is removed.
import { AnimationMixer, LoopRepeat, type AnimationAction, type AnimationClip, type Object3D } from 'three';

const PREFERRED = ['idle', 'walk', 'run'];

/** Orders clips idle, walk, run first (when present), then the rest alphabetically. */
export function orderClips<T extends { name: string }>(clips: readonly T[]): T[] {
  const rank = (n: string) => {
    const i = PREFERRED.indexOf(n.toLowerCase());
    return i === -1 ? PREFERRED.length : i;
  };
  return [...clips].sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
}

export class AnimationController {
  private readonly mixer: AnimationMixer;
  private action: AnimationAction | null = null;
  readonly clips: AnimationClip[];
  playing = false;
  speed = 1;

  constructor(private readonly root: Object3D, clips: AnimationClip[]) {
    this.mixer = new AnimationMixer(root);
    this.clips = orderClips(clips);
  }

  get current(): AnimationClip | null {
    return this.action?.getClip() ?? null;
  }

  select(name: string, autoplay = true) {
    const clip = this.clips.find((c) => c.name === name);
    if (!clip) return;
    const next = this.mixer.clipAction(clip);
    if (this.action && this.action !== next) {
      next.reset();
      next.setLoop(LoopRepeat, Infinity);
      next.play();
      this.action.crossFadeTo(next, 0.25, false);
    } else {
      next.reset().setLoop(LoopRepeat, Infinity).play();
    }
    this.action = next;
    this.setPlaying(autoplay);
  }

  setPlaying(p: boolean) {
    this.playing = p;
    this.mixer.timeScale = p ? this.speed : 0;
  }

  setSpeed(s: number) {
    this.speed = s;
    if (this.playing) this.mixer.timeScale = s;
  }

  update(dt: number) {
    this.mixer.update(dt);
  }

  dispose() {
    this.mixer.stopAllAction();
    for (const c of this.clips) this.mixer.uncacheClip(c);
    this.mixer.uncacheRoot(this.root);
    this.action = null;
  }
}
