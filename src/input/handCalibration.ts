import { config } from '../app/config';
import { clamp } from '../interaction/coords';
import { HAND } from '../vision/landmarks';
import type { RawHand } from '../vision/types';

// Personal hand calibration, run from the tracking view. Four short steps:
//  1. right hand only  → which MediaPipe label means your right hand on this camera
//  2. open hand        → your relaxed thumb-index distance
//  3. pinch            → your closed thumb-index distance; the pinch thresholds sit between the two
//  4. sweep            → the area you can comfortably reach, mapped to the whole screen
// Every value is measured from raw landmarks; nothing is assumed.

export interface ReachBox {
  u0: number;
  u1: number;
  v0: number;
  v1: number;
}

export interface HandCalibration {
  version: 2;
  /** True when MediaPipe's "Left" label is the user's right hand (mirroring assumption). */
  swapLabels: boolean;
  pinchEnter: number;
  pinchExit: number;
  /** Comfortable reach in mirrored image coordinates; stretched to fill the screen. Null = whole frame. */
  reach: ReachBox | null;
  openRatio: number;
  closedRatio: number;
  /** False when the pinch thresholds are the defaults (pinch step skipped, or migrated from v1). */
  pinchMeasured: boolean;
  createdAt: number;
}

const STORAGE_KEY = 'chrome-god.hand-calibration.v2';
/** v1 measured pinch in flat 2D image distances; its label mapping and reach box still apply. */
const LEGACY_KEY = 'chrome-god.hand-calibration.v1';

// ---- pure measurements on raw landmarks -------------------------------------

const px = (L: Float32Array, i: number, aspect: number): number => (1 - (L[i * 3] ?? 0)) * aspect;
const py = (L: Float32Array, i: number): number => L[i * 3 + 1] ?? 0;
const dist = (L: Float32Array, a: number, b: number, aspect: number): number => Math.hypot(px(L, a, aspect) - px(L, b, aspect), py(L, a) - py(L, b));

/** Wrist to middle-finger knuckle: the hand-size unit every ratio uses. */
export const handScale = (L: Float32Array, aspect: number): number => Math.max(dist(L, HAND.WRIST, HAND.MIDDLE_MCP, aspect), 1e-4);

/**
 * 3D distance between two landmarks, for shape measurements (pinch, openness).
 * With MediaPipe's world landmarks (metres) this is the hand's true shape:
 * turning the hand or pointing it at the camera doesn't change it, where 2D
 * image distances shrink. Without them, image landmarks with their depth, in
 * units of image height (x and z are normalized by width).
 */
export function dist3(L: Float32Array, W: Float32Array | undefined, a: number, b: number, aspect: number): number {
  if (W) return Math.hypot((W[a * 3] ?? 0) - (W[b * 3] ?? 0), (W[a * 3 + 1] ?? 0) - (W[b * 3 + 1] ?? 0), (W[a * 3 + 2] ?? 0) - (W[b * 3 + 2] ?? 0));
  return Math.hypot(((L[a * 3] ?? 0) - (L[b * 3] ?? 0)) * aspect, (L[a * 3 + 1] ?? 0) - (L[b * 3 + 1] ?? 0), ((L[a * 3 + 2] ?? 0) - (L[b * 3 + 2] ?? 0)) * aspect);
}

/** Wrist to middle-finger knuckle in 3D: the unit for shape ratios. */
const shapeScale = (L: Float32Array, W: Float32Array | undefined, aspect: number): number => Math.max(dist3(L, W, HAND.WRIST, HAND.MIDDLE_MCP, aspect), 1e-6);

/** Thumb tip to index tip divided by hand size (3D): the same quantity the pinch detector uses. */
export const pinchRatio = (L: Float32Array, aspect: number, W?: Float32Array): number => dist3(L, W, HAND.THUMB_TIP, HAND.INDEX_TIP, aspect) / shapeScale(L, W, aspect);

/** Index fingertip to wrist in hand sizes (3D): about 0.7 curled into a fist, 1.4-2.0 pinching or open. */
export const indexReach = (L: Float32Array, aspect: number, W?: Float32Array): number =>
  dist3(L, W, HAND.INDEX_TIP, HAND.WRIST, aspect) / shapeScale(L, W, aspect);

/** 0 = fist, 1 = open palm, from fingertip reach relative to hand size (3D). */
export function openness(L: Float32Array, aspect: number, W?: Float32Array): number {
  const s = shapeScale(L, W, aspect);
  const tips = [HAND.INDEX_TIP, HAND.MIDDLE_TIP, HAND.RING_TIP, HAND.PINKY_TIP];
  let reach = 0;
  for (const tip of tips) reach += dist3(L, W, tip, HAND.WRIST, aspect) / s;
  return clamp((reach / tips.length - 1.2) / 0.8, 0, 1);
}

/** Palm centre (wrist + four knuckles) in mirrored image coordinates. */
export function palmCenter(L: Float32Array): { u: number; v: number } {
  const idx = [HAND.WRIST, HAND.INDEX_MCP, HAND.MIDDLE_MCP, HAND.RING_MCP, HAND.PINKY_MCP];
  let u = 0;
  let v = 0;
  for (const i of idx) {
    u += 1 - (L[i * 3] ?? 0);
    v += L[i * 3 + 1] ?? 0;
  }
  return { u: u / idx.length, v: v / idx.length };
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

function percentile(sorted: readonly number[], p: number): number {
  return sorted[clamp(Math.round((sorted.length - 1) * p), 0, sorted.length - 1)]!;
}

/** Pinch thresholds between a measured open and closed ratio, or null if they are too close to tell apart. */
export function pinchThresholds(open: number, closed: number): { enter: number; exit: number } | null {
  const span = open - closed;
  if (!Number.isFinite(span) || span < 0.25) return null;
  return { enter: closed + span * 0.22, exit: closed + span * 0.4 };
}

/** Reach box from swept palm positions: 5th–95th percentile plus a margin. Null if the sweep was too small. */
export function reachBox(samples: readonly { u: number; v: number }[], minSpan = 0.2): ReachBox | null {
  if (samples.length < 10) return null;
  const us = samples.map((s) => s.u).sort((a, b) => a - b);
  const vs = samples.map((s) => s.v).sort((a, b) => a - b);
  let u0 = percentile(us, 0.05);
  let u1 = percentile(us, 0.95);
  let v0 = percentile(vs, 0.05);
  let v1 = percentile(vs, 0.95);
  if (u1 - u0 < minSpan || v1 - v0 < minSpan) return null;
  const mu = (u1 - u0) * 0.08;
  const mv = (v1 - v0) * 0.08;
  u0 = clamp(u0 - mu, 0, 1);
  u1 = clamp(u1 + mu, 0, 1);
  v0 = clamp(v0 - mv, 0, 1);
  v1 = clamp(v1 + mv, 0, 1);
  return { u0, u1, v0, v1 };
}

/** Map a mirrored image position through the reach box to screen space (slightly overshooting allowed). */
export function applyReach(u: number, v: number, box: ReachBox | null): { u: number; v: number } {
  if (!box) return { u, v };
  return {
    u: clamp((u - box.u0) / Math.max(box.u1 - box.u0, 1e-3), -0.1, 1.1),
    v: clamp((v - box.v0) / Math.max(box.v1 - box.v0, 1e-3), -0.1, 1.1),
  };
}

// ---- storage ---------------------------------------------------------------------

export function loadHandCalibration(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): HandCalibration | null {
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    if (raw) {
      const c = JSON.parse(raw) as Partial<HandCalibration>;
      if (c.version !== 2 || typeof c.swapLabels !== 'boolean' || !Number.isFinite(c.pinchEnter) || !Number.isFinite(c.pinchExit)) return null;
      return c as HandCalibration;
    }
    // v1: keep which label is your right hand and your reach; its pinch numbers
    // were flat 2D distances, so pinch goes back to the defaults until re-run.
    const old = storage?.getItem(LEGACY_KEY);
    if (!old) return null;
    const v1 = JSON.parse(old) as { version?: number; swapLabels?: unknown; reach?: ReachBox | null; createdAt?: number };
    if (v1.version !== 1 || typeof v1.swapLabels !== 'boolean') return null;
    return {
      version: 2,
      swapLabels: v1.swapLabels,
      pinchEnter: config.hands.pinchEnter,
      pinchExit: config.hands.pinchExit,
      reach: v1.reach ?? null,
      openRatio: 0,
      closedRatio: 0,
      pinchMeasured: false,
      createdAt: v1.createdAt ?? 0,
    };
  } catch {
    return null;
  }
}

export function saveHandCalibration(c: HandCalibration | null, storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined = globalThis.localStorage): void {
  try {
    if (c) storage?.setItem(STORAGE_KEY, JSON.stringify(c));
    else storage?.removeItem(STORAGE_KEY);
    storage?.removeItem(LEGACY_KEY);
  } catch {
    /* storage unavailable (private mode): calibration still applies for this session */
  }
}

// ---- the guided flow ---------------------------------------------------------------

export type CalibrationStep = 'right-hand' | 'open' | 'pinch' | 'reach' | 'done';

export const CALIBRATION_STEPS: readonly CalibrationStep[] = ['right-hand', 'open', 'pinch', 'reach'];

const HOLD_MS = { 'right-hand': 1000, open: 1200, pinch: 1000, reach: 5000 } as const;

export interface CalibrationPrompt {
  step: CalibrationStep;
  index: number;
  title: string;
  detail: string;
  /** 0..1 within the current step. */
  progress: number;
  /** True when the user is doing the right thing and the step is advancing. */
  holding: boolean;
}

export class HandCalibrator {
  step: CalibrationStep = 'right-hand';
  progress = 0;
  holding = false;
  hint = '';
  result: HandCalibration | null = null;
  /** Palm positions swept during the reach step, for drawing the trail. */
  readonly trail: { u: number; v: number }[] = [];
  private holdStart: number | null = null;
  private labels: string[] = [];
  private samples: number[] = [];
  private swapLabels: boolean;
  private openRatio = NaN;
  private closedRatio = NaN;
  private thresholds: { enter: number; exit: number } | null = null;
  private reach: ReachBox | null = null;
  private reachTime = 0;
  private lastT: number | null = null;

  constructor(private readonly defaults: { swapLabels: boolean; pinchEnter: number; pinchExit: number }) {
    this.swapLabels = defaults.swapLabels;
  }

  get prompt(): CalibrationPrompt {
    const index = Math.max(0, CALIBRATION_STEPS.indexOf(this.step));
    const text: Record<CalibrationStep, [string, string]> = {
      'right-hand': ['Raise your right hand', 'Only your right hand, palm toward the camera. Hold it still.'],
      open: ['Open your hand wide', 'Spread your fingers, palm facing the camera, and hold.'],
      pinch: ['Pinch thumb and index together', 'Touch the fingertips together and hold.'],
      reach: ['Sweep your hand around', 'Move your hand to the edges you can comfortably reach: left, right, up and down.'],
      done: ['Hands calibrated', ''],
    };
    const [title, detail] = text[this.step];
    return { step: this.step, index, title, detail: this.hint || detail, progress: this.progress, holding: this.holding };
  }

  /** Feed one vision result: raw detections and their capture time (ms). */
  update(raws: readonly RawHand[], t: number, aspect: number): void {
    const dt = this.lastT === null ? 0 : Math.max(0, Math.min(t - this.lastT, 200));
    this.lastT = t;
    switch (this.step) {
      case 'right-hand':
        return this.stepRightHand(raws, t);
      case 'open':
        return this.stepOpen(raws, t, aspect);
      case 'pinch':
        return this.stepPinch(raws, t, aspect);
      case 'reach':
        return this.stepReach(raws, dt);
      case 'done':
        return;
    }
  }

  /** Skip the current step, keeping the previous value for it. */
  skip(): void {
    if (this.step === 'done') return;
    // Without the open-hand measurement the pinch step has nothing to compare against.
    const next = this.step === 'open' ? 'reach' : this.next(this.step);
    if (this.step === 'open' || this.step === 'pinch') this.thresholds = null;
    this.advance(next);
  }

  private next(step: CalibrationStep): CalibrationStep {
    const i = CALIBRATION_STEPS.indexOf(step);
    return CALIBRATION_STEPS[i + 1] ?? 'done';
  }

  private advance(step: CalibrationStep): void {
    this.step = step;
    this.progress = 0;
    this.holding = false;
    this.hint = '';
    this.holdStart = null;
    this.samples = [];
    this.labels = [];
    if (step === 'done') this.finish();
  }

  private hold(ok: boolean, t: number, ms: number): boolean {
    if (!ok) {
      this.holdStart = null;
      this.samples = [];
      this.labels = [];
      this.holding = false;
      this.progress = 0;
      return false;
    }
    this.holdStart ??= t;
    this.holding = true;
    this.progress = clamp((t - this.holdStart) / ms, 0, 1);
    return this.progress >= 1;
  }

  /** The hand to read in steps 2–3: the right hand by the label just learned, else the most confident one. */
  private pick(raws: readonly RawHand[]): RawHand | undefined {
    const rightLabel = this.swapLabels ? 'Left' : 'Right';
    return raws.find((r) => r.label === rightLabel) ?? [...raws].sort((a, b) => b.score - a.score)[0];
  }

  private stepRightHand(raws: readonly RawHand[], t: number): void {
    this.hint = raws.length > 1 ? 'Only one hand, please: your right.' : '';
    const one = raws.length === 1 ? raws[0]! : null;
    if (one) this.labels.push(one.label);
    if (this.hold(one !== null, t, HOLD_MS['right-hand'])) {
      const lefts = this.labels.filter((l) => l === 'Left').length;
      // MediaPipe calls this hand "Left" → its labels are mirrored relative to the user.
      this.swapLabels = lefts > this.labels.length / 2;
      this.advance('open');
    }
  }

  private stepOpen(raws: readonly RawHand[], t: number, aspect: number): void {
    const hand = this.pick(raws);
    const open = hand ? openness(hand.landmarks, aspect, hand.world) > 0.6 : false;
    this.hint = hand && !open ? 'Spread your fingers wider.' : '';
    if (hand && open) this.samples.push(pinchRatio(hand.landmarks, aspect, hand.world));
    if (this.hold(open, t, HOLD_MS.open)) {
      this.openRatio = median(this.samples);
      this.advance('pinch');
    }
  }

  private stepPinch(raws: readonly RawHand[], t: number, aspect: number): void {
    const hand = this.pick(raws);
    const ratio = hand ? pinchRatio(hand.landmarks, aspect, hand.world) : NaN;
    const closing = hand !== undefined && ratio < this.openRatio * 0.5;
    if (closing) this.samples.push(ratio);
    if (this.hold(closing, t, HOLD_MS.pinch)) {
      const closed = median(this.samples);
      const th = pinchThresholds(this.openRatio, closed);
      if (!th) {
        this.hold(false, t, 1);
        this.hint = 'Pinch tighter: the fingertips should touch.';
        return;
      }
      this.closedRatio = closed;
      this.thresholds = th;
      this.advance('reach');
    }
  }

  private stepReach(raws: readonly RawHand[], dt: number): void {
    if (raws.length === 0) {
      this.holding = false;
      return;
    }
    this.holding = true;
    for (const r of raws) this.trail.push(palmCenter(r.landmarks));
    this.reachTime += dt;
    this.progress = clamp(this.reachTime / HOLD_MS.reach, 0, 1);
    if (this.progress < 1) return;
    const box = reachBox(this.trail);
    if (!box) {
      this.trail.length = 0;
      this.reachTime = 0;
      this.progress = 0;
      this.hint = 'Reach a little further toward the edges.';
      return;
    }
    this.reach = box;
    this.advance('done');
  }

  private finish(): void {
    this.result = {
      version: 2,
      swapLabels: this.swapLabels,
      pinchEnter: this.thresholds?.enter ?? this.defaults.pinchEnter,
      pinchExit: this.thresholds?.exit ?? this.defaults.pinchExit,
      reach: this.reach,
      openRatio: this.openRatio,
      closedRatio: this.closedRatio,
      pinchMeasured: this.thresholds !== null,
      createdAt: Date.now(),
    };
  }
}
