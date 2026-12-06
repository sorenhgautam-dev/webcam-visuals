import { config } from '../app/config';
import { clamp } from '../interaction/coords';
import { BS, FACE, FACE_LANDMARK_COUNT } from '../vision/landmarks';
import { OneEuroFilter } from './OneEuroFilter';

// Webcam gaze is approximate. We regress a screen point from iris position
// within each eye (relative to the eye corners), head yaw/pitch and the
// eye-look blendshapes. Expect a few centimeters of error at laptop distance
// after calibration; uncalibrated it is a coarse left/right/up/down signal.

export interface GazeFeatures {
  /** Iris position along the eye axis, 0..1 (0.5 = centered), image space. */
  gx: number;
  /** Iris offset perpendicular to the eye axis, in eye widths (+ = down in the image). */
  gy: number;
  yaw: number;
  pitch: number;
  /** Eye-look blendshapes: + = looking toward the subject's left. */
  lookH: number;
  /** + = looking up. */
  lookV: number;
  /** 0 closed .. 1 open, from eye aspect ratio. */
  eyeOpen: number;
}

export const FEATURE_COUNT = 7;

export function featureVector(f: GazeFeatures): number[] {
  return [1, f.gx - 0.5, f.gy, f.yaw, f.pitch, f.lookH, f.lookV];
}

interface Eye {
  a: number;
  b: number;
  top: number;
  bottom: number;
  iris: number;
}

/** Corners ordered left-to-right in the image, so both eyes share one axis direction. */
const EYES: readonly Eye[] = [
  { a: FACE.RIGHT_EYE.outer, b: FACE.RIGHT_EYE.inner, top: FACE.RIGHT_EYE.top, bottom: FACE.RIGHT_EYE.bottom, iris: FACE.RIGHT_EYE.iris },
  { a: FACE.LEFT_EYE.inner, b: FACE.LEFT_EYE.outer, top: FACE.LEFT_EYE.top, bottom: FACE.LEFT_EYE.bottom, iris: FACE.LEFT_EYE.iris },
];

export function extractGazeFeatures(
  lm: Float32Array,
  bs: Float32Array,
  yaw: number,
  pitch: number,
  aspect: number,
): GazeFeatures | null {
  if (lm.length < FACE_LANDMARK_COUNT * 3) return null;
  const px = (i: number): number => (lm[i * 3] ?? 0) * aspect;
  const py = (i: number): number => lm[i * 3 + 1] ?? 0;
  let gx = 0;
  let gy = 0;
  let open = 0;
  for (const e of EYES) {
    const ax = px(e.a);
    const ay = py(e.a);
    const vx = px(e.b) - ax;
    const vy = py(e.b) - ay;
    const len2 = vx * vx + vy * vy;
    if (len2 < 1e-8) return null;
    const len = Math.sqrt(len2);
    const ix = px(e.iris) - ax;
    const iy = py(e.iris) - ay;
    gx += (ix * vx + iy * vy) / len2;
    // Perpendicular (rotated +90 deg, pointing down in the image), measured from the eye midpoint.
    const mx = ix - vx / 2;
    const my = iy - vy / 2;
    gy += (mx * -vy + my * vx) / len2;
    open += Math.hypot(px(e.top) - px(e.bottom), py(e.top) - py(e.bottom)) / len;
  }
  gx /= EYES.length;
  gy /= EYES.length;
  const ear = open / EYES.length;
  const b = (name: keyof typeof BS): number => bs[BS[name]] ?? 0;
  const lookLeft = (b('eyeLookOutLeft') + b('eyeLookInRight')) / 2;
  const lookRight = (b('eyeLookInLeft') + b('eyeLookOutRight')) / 2;
  const lookUp = (b('eyeLookUpLeft') + b('eyeLookUpRight')) / 2;
  const lookDown = (b('eyeLookDownLeft') + b('eyeLookDownRight')) / 2;
  return {
    gx,
    gy,
    yaw,
    pitch,
    lookH: lookLeft - lookRight,
    lookV: lookUp - lookDown,
    eyeOpen: clamp((ear - 0.12) / 0.15, 0, 1),
  };
}

/** Gaussian elimination with partial pivoting. Returns null for singular systems. */
export function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i] ?? 0]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r]![col]!) > Math.abs(M[pivot]![col]!)) pivot = r;
    }
    if (Math.abs(M[pivot]![col]!) < 1e-12) return null;
    [M[col], M[pivot]] = [M[pivot]!, M[col]!];
    const pr = M[col]!;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const row = M[r]!;
      const f = row[col]! / pr[col]!;
      if (f === 0) continue;
      for (let c = col; c <= n; c++) row[c]! -= f * pr[c]!;
    }
  }
  return M.map((row, i) => row[n]! / row[i]!);
}

export interface CalibrationSample {
  features: number[];
  u: number;
  v: number;
}

export interface GazeModel {
  version: 1;
  wu: number[];
  wv: number[];
  /** Root-mean-square error on the calibration samples, in screen fractions. */
  rms: number;
  samples: number;
}

const dot = (w: readonly number[], f: readonly number[]): number => w.reduce((s, wi, i) => s + wi * (f[i] ?? 0), 0);

/** Ridge regression (the bias term is not regularized). */
export function fitGazeModel(samples: readonly CalibrationSample[], lambda = config.gaze.ridgeLambda): GazeModel | null {
  const n = FEATURE_COUNT;
  if (samples.length < n * 2) return null;
  const A = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const bu = new Array<number>(n).fill(0);
  const bv = new Array<number>(n).fill(0);
  for (const s of samples) {
    for (let i = 0; i < n; i++) {
      const fi = s.features[i] ?? 0;
      bu[i]! += fi * s.u;
      bv[i]! += fi * s.v;
      for (let j = 0; j < n; j++) A[i]![j]! += fi * (s.features[j] ?? 0);
    }
  }
  for (let i = 1; i < n; i++) A[i]![i]! += lambda * samples.length;
  const wu = solveLinear(A, bu);
  const wv = solveLinear(A, bv);
  if (!wu || !wv || ![...wu, ...wv].every(Number.isFinite)) return null;
  let err = 0;
  for (const s of samples) {
    err += (dot(wu, s.features) - s.u) ** 2 + (dot(wv, s.features) - s.v) ** 2;
  }
  return { version: 1, wu, wv, rms: Math.sqrt(err / (samples.length * 2)), samples: samples.length };
}

export function predictGaze(model: Pick<GazeModel, 'wu' | 'wv'>, f: readonly number[]): { u: number; v: number } {
  return { u: dot(model.wu, f), v: dot(model.wv, f) };
}

/** Rough mapping used before calibration; signs follow the coordinate conventions in coords.ts. */
export const DEFAULT_GAZE_MODEL: Pick<GazeModel, 'wu' | 'wv'> = {
  wu: [0.5, -3.0, 0, 0.8, 0, 0, 0],
  wv: [0.5, 0, 6.0, 0, -0.8, 0, -0.5],
};

export interface GazeState {
  valid: boolean;
  u: number;
  v: number;
  confidence: number;
  calibrated: boolean;
  /** 0..1, grows while the gaze is held still. */
  holdness: number;
  speed: number;
}

const STORAGE_KEY = 'chromegod.gaze.v1';

export class GazeEstimator {
  model: GazeModel | null = null;
  readonly state: GazeState = { valid: false, u: 0.5, v: 0.5, confidence: 0, calibrated: false, holdness: 0, speed: 0 };
  private readonly fu = new OneEuroFilter(config.filters.gaze);
  private readonly fv = new OneEuroFilter(config.filters.gaze);
  private holdTime = 0;
  private lastT = -Infinity;

  update(features: GazeFeatures | null, faceConfidence: number, blinking: boolean, t: number): void {
    const s = this.state;
    const dt = Number.isFinite(this.lastT) ? clamp((t - this.lastT) / 1000, 0, 0.25) : 0;
    this.lastT = t;
    if (!features || faceConfidence <= 0) {
      s.valid = false;
      s.confidence = Math.max(0, s.confidence - dt * 2);
      this.holdTime = Math.max(0, this.holdTime - dt * 2);
      s.holdness = clamp(this.holdTime / config.gaze.holdSeconds, 0, 1);
      return;
    }
    const quality = this.model ? clamp(1 - this.model.rms / 0.25, 0.2, 1) : config.gaze.uncalibratedConfidence;
    s.calibrated = this.model !== null;
    // During a blink the iris landmarks are garbage: hold the last estimate.
    if (!blinking) {
      const p = predictGaze(this.model ?? DEFAULT_GAZE_MODEL, featureVector(features));
      const tSec = t / 1000;
      s.u = this.fu.filter(clamp(p.u, -0.1, 1.1), tSec);
      s.v = this.fv.filter(clamp(p.v, -0.1, 1.1), tSec);
      s.speed = Math.hypot(this.fu.velocity, this.fv.velocity);
    }
    s.valid = true;
    s.confidence = faceConfidence * quality * clamp(features.eyeOpen * 1.5, 0, 1) * (blinking ? 0.3 : 1);
    const held = s.speed < config.gaze.holdSpeed && s.confidence > config.gaze.minConfidence;
    this.holdTime = held ? this.holdTime + dt : Math.max(0, this.holdTime - dt * 2);
    s.holdness = clamp(this.holdTime / config.gaze.holdSeconds, 0, 1);
  }

  setModel(model: GazeModel | null): void {
    this.model = model;
    this.state.calibrated = model !== null;
    this.fu.reset();
    this.fv.reset();
  }

  /** Calibration stays in this browser's localStorage; it is never sent anywhere. */
  save(): void {
    try {
      if (this.model) localStorage.setItem(STORAGE_KEY, JSON.stringify(this.model));
      else localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* storage unavailable: calibration lasts for this session only */
    }
  }

  load(): void {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const m = JSON.parse(raw) as Partial<GazeModel>;
      if (m.version === 1 && Array.isArray(m.wu) && Array.isArray(m.wv) && m.wu.length === FEATURE_COUNT && m.wv.length === FEATURE_COUNT && typeof m.rms === 'number') {
        this.setModel(m as GazeModel);
      }
    } catch {
      /* ignore corrupt or unavailable storage */
    }
  }
}
