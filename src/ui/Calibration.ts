import { featureVector, fitGazeModel, type CalibrationSample, type GazeFeatures, type GazeModel } from '../input/gaze';
import { h } from './dom';

// Nine-point gaze calibration. Each target is shown, the eyes get a moment to
// settle on it, then real feature samples are collected (skipping blinks).
// The fitted model stays in this browser's localStorage.

export interface CalibrationSource {
  features(): GazeFeatures | null;
  blinking(): boolean;
}

const POINTS: [number, number][] = [
  [0.5, 0.5],
  [0.1, 0.12],
  [0.9, 0.12],
  [0.9, 0.88],
  [0.1, 0.88],
  [0.5, 0.12],
  [0.9, 0.5],
  [0.5, 0.88],
  [0.1, 0.5],
];
const SETTLE_MS = 750;
const COLLECT_MS = 900;
const TIMEOUT_MS = 4500;
const MIN_PER_POINT = 6;

type Phase = 'intro' | 'settle' | 'collect' | 'result';

export class Calibration {
  readonly el: HTMLElement;
  private readonly target: HTMLElement;
  private readonly message: HTMLElement;
  private readonly actions: HTMLElement;
  private phase: Phase = 'intro';
  private index = 0;
  private phaseStart = 0;
  private collected = 0;
  private samples: CalibrationSample[] = [];
  private lastFeatures: GazeFeatures | null = null;
  private source: CalibrationSource | null = null;
  private onDone: ((model: GazeModel | null) => void) | null = null;
  private onClear: (() => void) | null = null;

  constructor() {
    this.target = h('div', { class: 'calib__target', 'aria-hidden': 'true' });
    this.message = h('p', { class: 'calib__message', role: 'status', 'aria-live': 'polite' });
    this.actions = h('div', { class: 'calib__actions' });
    this.el = h('section', { class: 'calib', hidden: true, 'aria-label': 'Gaze calibration' }, this.target, h('div', { class: 'calib__panel' }, this.message, this.actions));
  }

  get active(): boolean {
    return !this.el.hidden;
  }

  open(source: CalibrationSource, onDone: (model: GazeModel | null) => void, onClear: () => void): void {
    this.source = source;
    this.onDone = onDone;
    this.onClear = onClear;
    this.el.hidden = false;
    this.phase = 'intro';
    this.samples = [];
    this.target.hidden = true;
    this.message.textContent = 'Look at each dot as it appears. Keep your head roughly still. Nine dots, about fifteen seconds.';
    this.setActions(
      h('button', { class: 'btn btn--primary', type: 'button', onclick: () => this.begin() }, 'Start'),
      h('button', { class: 'btn', type: 'button', onclick: () => this.close() }, 'Cancel'),
    );
  }

  private begin(): void {
    this.index = 0;
    this.samples = [];
    this.setActions(h('button', { class: 'btn', type: 'button', onclick: () => this.close() }, 'Cancel'));
    this.showPoint(performance.now());
  }

  private showPoint(t: number): void {
    const p = POINTS[this.index]!;
    this.phase = 'settle';
    this.phaseStart = t;
    this.collected = 0;
    this.target.hidden = false;
    this.target.style.left = `${p[0] * 100}%`;
    this.target.style.top = `${p[1] * 100}%`;
    this.target.classList.remove('is-collecting');
    this.message.textContent = `Dot ${this.index + 1} of ${POINTS.length}`;
  }

  update(t: number): void {
    if (!this.active || !this.source || (this.phase !== 'settle' && this.phase !== 'collect')) return;
    const f = this.source.features();
    if (this.phase === 'settle') {
      if (t - this.phaseStart >= SETTLE_MS) {
        this.phase = 'collect';
        this.phaseStart = t;
        this.target.classList.add('is-collecting');
      }
      return;
    }
    if (!f) {
      this.message.textContent = 'Face not detected: look at the camera, then back at the dot.';
    } else if (f !== this.lastFeatures && !this.source.blinking() && f.eyeOpen > 0.35) {
      const p = POINTS[this.index]!;
      this.samples.push({ features: featureVector(f), u: p[0], v: p[1] });
      this.collected += 1;
      this.message.textContent = `Dot ${this.index + 1} of ${POINTS.length}`;
    }
    this.lastFeatures = f;
    const elapsed = t - this.phaseStart;
    if ((elapsed >= COLLECT_MS && this.collected >= MIN_PER_POINT) || elapsed >= TIMEOUT_MS) {
      this.index += 1;
      if (this.index < POINTS.length) this.showPoint(t);
      else this.finish();
    }
  }

  private finish(): void {
    this.phase = 'result';
    this.target.hidden = true;
    const model = fitGazeModel(this.samples);
    if (!model) {
      this.message.textContent = `Calibration failed: only ${this.samples.length} usable samples. Make sure your face is lit and visible, then try again.`;
    } else {
      const err = Math.round(model.rms * 100);
      this.message.textContent = `Done. Average error about ${err}% of the screen (${model.samples} samples). Saved in this browser only.`;
    }
    this.setActions(
      h('button', { class: 'btn btn--primary', type: 'button', onclick: () => this.close(model) }, model ? 'Use it' : 'Close'),
      h('button', { class: 'btn', type: 'button', onclick: () => this.begin() }, 'Redo'),
      h('button', { class: 'btn', type: 'button', onclick: () => { this.onClear?.(); this.close(); } }, 'Clear saved calibration'),
    );
  }

  close(model: GazeModel | null = null): void {
    this.el.hidden = true;
    this.phase = 'intro';
    if (model) this.onDone?.(model);
  }

  private setActions(...buttons: HTMLElement[]): void {
    this.actions.replaceChildren(...buttons);
    (buttons[0] as HTMLButtonElement | undefined)?.focus();
  }
}
