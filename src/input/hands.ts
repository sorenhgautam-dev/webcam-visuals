import { Vector2, Vector3 } from 'three';
import { config } from '../app/config';
import { clamp, screenToWorld, wrapAngle, type ViewExtent } from '../interaction/coords';
import { applyReach, indexReach, openness, pinchRatio, type HandCalibration, type ReachBox } from './handCalibration';
import { HAND, HAND_LANDMARK_COUNT } from '../vision/landmarks';
import type { RawHand } from '../vision/types';
import { OneEuroFilter } from './OneEuroFilter';

export type Side = 'left' | 'right';

/** Landmark ids of the five fingertips, thumb first. */
const TIP_IDS = [HAND.THUMB_TIP, HAND.INDEX_TIP, HAND.MIDDLE_TIP, HAND.RING_TIP, HAND.PINKY_TIP] as const;

export type HandEvent =
  | { type: 'pinch-start'; side: Side; fast: boolean; strength: number }
  | { type: 'pinch-end'; side: Side }
  | { type: 'push'; side: Side; strength: number }
  | { type: 'flick'; side: Side; strength: number }
  | { type: 'fist'; side: Side; strength: number }
  | { type: 'found'; side: Side }
  | { type: 'lost'; side: Side };

export interface HandState {
  side: Side;
  /** Seen within the hold window. */
  present: boolean;
  /** 0..1: detection score, ramped in on reacquisition and faded out on loss. */
  confidence: number;
  /** Palm center in mirrored screen space. */
  u: number;
  v: number;
  world: Vector3;
  /** Unfiltered palm position, for detecting fast events (claps) without filter lag. */
  rawWorld: Vector3;
  /** World units per second. */
  velocity: Vector3;
  speed: number;
  /** Hand size relative to its slow running baseline, minus 1 (positive = closer to the camera). */
  depth: number;
  depthVelocity: number;
  /** Thumb-index distance divided by hand size. */
  pinch: number;
  pinchVelocity: number;
  pinching: boolean;
  pinchWorld: Vector3;
  /** Wrist roll in radians, unwrapped (continuous across +/- pi). */
  roll: number;
  rollVelocity: number;
  /** 0 = fist, 1 = open palm. */
  openness: number;
  /** Index fingertip to wrist in hand sizes: about 0.7 curled into a fist, 1.4-2.0 otherwise. */
  indexReach: number;
  /** Fingertips (thumb, index, middle, ring, pinky) in world space, mapped like the palm and predicted with it. */
  tips: Vector3[];
  lastSeen: number;
  /** 21 mirrored (u, v) pairs, for the debug overlay. */
  screenLandmarks: Float32Array;
}

const cfg = config.hands;

/** Per-user values from hand calibration (defaults from config until calibrated). */
export interface HandTuning {
  pinchEnter: number;
  pinchExit: number;
  /** Comfortable reach box, stretched to the full screen. Null = the whole camera frame. */
  reach: ReachBox | null;
}

export const defaultTuning = (): HandTuning => ({ pinchEnter: cfg.pinchEnter, pinchExit: cfg.pinchExit, reach: null });

function createState(side: Side): HandState {
  return {
    side,
    present: false,
    confidence: 0,
    u: 0.5,
    v: 0.5,
    world: new Vector3(),
    rawWorld: new Vector3(),
    velocity: new Vector3(),
    speed: 0,
    depth: 0,
    depthVelocity: 0,
    pinch: 1,
    pinchVelocity: 0,
    pinching: false,
    pinchWorld: new Vector3(),
    roll: 0,
    rollVelocity: 0,
    openness: 1,
    indexReach: 2,
    tips: Array.from({ length: 5 }, () => new Vector3()),
    lastSeen: -Infinity,
    screenLandmarks: new Float32Array(HAND_LANDMARK_COUNT * 2),
  };
}

/** Per-hand filtering, feature extraction and event detection. */
export class HandSlot {
  readonly state: HandState;
  private readonly fu = new OneEuroFilter(config.filters.handPosition);
  private readonly fv = new OneEuroFilter(config.filters.handPosition);
  private readonly fScale = new OneEuroFilter(config.filters.handScalar);
  private readonly fPinch = new OneEuroFilter(config.filters.handScalar);
  private readonly fRoll = new OneEuroFilter(config.filters.handScalar);
  private baselineScale = 0;
  private foundAt = -Infinity;
  private peakConfidence = 0;
  private prevRawRoll: number | null = null;
  private unwrappedRoll = 0;
  private pushReadyAt = 0;
  private flickReadyAt = 0;
  private lastOpenAt = Number.NEGATIVE_INFINITY;
  private fistReadyAt = 0;
  private lastIngest = -Infinity;
  /** Filtered positions from the last result, before prediction. */
  private readonly baseWorld = new Vector3();
  private readonly basePinch = new Vector3();
  private readonly baseTips = Array.from({ length: 5 }, () => new Vector3());
  private readonly prevBase = new Vector3();
  /** Motion used for prediction, world units per second (x, y). */
  private readonly motion = new Vector2();
  private hasPrev = false;

  constructor(
    side: Side,
    private readonly tuning: HandTuning = defaultTuning(),
  ) {
    this.state = createState(side);
  }

  ingest(raw: RawHand, t: number, aspect: number, view: ViewExtent, out: HandEvent[]): void {
    const s = this.state;
    const L = raw.landmarks;
    const tSec = t / 1000;
    const dtSec = Number.isFinite(this.lastIngest) ? Math.max((t - this.lastIngest) / 1000, 1e-3) : 1 / 30;
    this.lastIngest = t;

    if (!s.present) {
      // Reacquired after a real loss: start the filters fresh so nothing slides
      // over from the stale pose. Influence ramps in from zero (see confidence).
      if (t - s.lastSeen > 600) this.resetFilters();
      s.present = true;
      this.foundAt = t;
      out.push({ type: 'found', side: s.side });
    }
    s.lastSeen = t;

    // Mirrored, aspect-corrected helpers. X is scaled by the aspect ratio so
    // distances are isotropic (in units of image height).
    const mx = (i: number): number => (1 - (L[i * 3] ?? 0)) * aspect;
    const my = (i: number): number => L[i * 3 + 1] ?? 0;
    const dist = (a: number, b: number): number => Math.hypot(mx(a) - mx(b), my(a) - my(b));

    for (let i = 0; i < HAND_LANDMARK_COUNT; i++) {
      s.screenLandmarks[i * 2] = 1 - (L[i * 3] ?? 0);
      s.screenLandmarks[i * 2 + 1] = L[i * 3 + 1] ?? 0;
    }

    const palmIdx = [HAND.WRIST, HAND.INDEX_MCP, HAND.MIDDLE_MCP, HAND.RING_MCP, HAND.PINKY_MCP];
    let pu = 0;
    let pv = 0;
    for (const i of palmIdx) {
      pu += 1 - (L[i * 3] ?? 0);
      pv += L[i * 3 + 1] ?? 0;
    }
    pu /= palmIdx.length;
    pv /= palmIdx.length;

    const scaleRaw = Math.max(dist(HAND.WRIST, HAND.MIDDLE_MCP), 1e-4);
    const scale = this.fScale.filter(scaleRaw, tSec);
    if (this.baselineScale <= 0) this.baselineScale = scale;
    // Slow baseline (time constant about 4 s) so "depth" means a recent change
    // in distance, not absolute distance from the camera.
    this.baselineScale += (scale - this.baselineScale) * (1 - Math.exp(-dtSec / 4));
    s.depth = scale / this.baselineScale - 1;
    s.depthVelocity = this.fScale.velocity / this.baselineScale;

    // The calibrated reach box stretches your comfortable reach over the whole
    // screen. rawWorld (clap detection) and velocities stay in camera units, so
    // speed thresholds keep their physical meaning.
    const reach = this.tuning.reach;
    const mapped = applyReach(pu, pv, reach);
    s.u = this.fu.filter(mapped.u, tSec);
    s.v = this.fv.filter(mapped.v, tSec);
    const z = clamp(s.depth * 1.8, -1.2, 1.8);
    screenToWorld(s.u, s.v, z, view, s.world);
    screenToWorld(pu, pv, z, view, s.rawWorld);
    const su = reach ? reach.u1 - reach.u0 : 1;
    const sv = reach ? reach.v1 - reach.v0 : 1;
    s.velocity.set(this.fu.velocity * su * 2 * view.halfWidth, -this.fv.velocity * sv * 2 * view.halfHeight, s.depthVelocity * 1.8);
    s.speed = s.velocity.length();

    // Shape ratios from the 3D world landmarks: turning the hand doesn't fake a pinch or a fist.
    const pinchRaw = pinchRatio(L, aspect, raw.world);
    s.pinch = this.fPinch.filter(pinchRaw, tSec);
    s.pinchVelocity = this.fPinch.velocity;
    // Fingertips and the pinch point ride on the filtered palm: their offset
    // from the palm comes from this frame, so they don't jitter against it.
    const onPalm = (u: number, v: number, out: Vector3): Vector3 => {
      const m = applyReach(u, v, reach);
      return screenToWorld(s.u + m.u - mapped.u, s.v + m.v - mapped.v, z, view, out);
    };
    onPalm(
      1 - ((L[HAND.THUMB_TIP * 3] ?? 0) + (L[HAND.INDEX_TIP * 3] ?? 0)) / 2,
      ((L[HAND.THUMB_TIP * 3 + 1] ?? 0) + (L[HAND.INDEX_TIP * 3 + 1] ?? 0)) / 2,
      s.pinchWorld,
    );
    TIP_IDS.forEach((id, k) => {
      onPalm(1 - (L[id * 3] ?? 0), L[id * 3 + 1] ?? 0, this.baseTips[k]!);
      s.tips[k]!.copy(this.baseTips[k]!);
    });

    // Prediction base: the filtered positions, and how fast they are moving.
    this.baseWorld.copy(s.world);
    this.basePinch.copy(s.pinchWorld);
    if (this.hasPrev) {
      const a = 1 - Math.exp(-dtSec / cfg.predictSmoothing);
      this.motion.x += ((this.baseWorld.x - this.prevBase.x) / dtSec - this.motion.x) * a;
      this.motion.y += ((this.baseWorld.y - this.prevBase.y) / dtSec - this.motion.y) * a;
    }
    this.prevBase.copy(this.baseWorld);
    this.hasPrev = true;

    const rawRoll = Math.atan2(my(HAND.PINKY_MCP) - my(HAND.INDEX_MCP), mx(HAND.PINKY_MCP) - mx(HAND.INDEX_MCP));
    if (this.prevRawRoll !== null) this.unwrappedRoll += wrapAngle(rawRoll - this.prevRawRoll);
    else this.unwrappedRoll = rawRoll;
    this.prevRawRoll = rawRoll;
    s.roll = this.fRoll.filter(this.unwrappedRoll, tSec);
    s.rollVelocity = this.fRoll.velocity;

    s.openness = openness(L, aspect, raw.world);
    s.indexReach = indexReach(L, aspect, raw.world);

    this.peakConfidence = clamp(raw.score, 0, 1);
    this.updateConfidence(t);
    this.detectEvents(t, out);
  }

  /**
   * Carry the hand forward from its last result along its motion, by part of
   * the time since that frame was captured. Call every render frame with the
   * current time (same clock as the capture times).
   */
  extrapolate(nowMs: number): void {
    const s = this.state;
    if (!s.present || !this.hasPrev) return;
    const lead = (clamp(nowMs - s.lastSeen, 0, cfg.predictMaxMs) / 1000) * cfg.predictGain;
    const dx = this.motion.x * lead;
    const dy = this.motion.y * lead;
    s.world.set(this.baseWorld.x + dx, this.baseWorld.y + dy, this.baseWorld.z);
    s.pinchWorld.set(this.basePinch.x + dx, this.basePinch.y + dy, this.basePinch.z);
    this.baseTips.forEach((b, k) => s.tips[k]!.set(b.x + dx, b.y + dy, b.z));
  }

  /** Call when this hand was absent from a packet, and every render frame. */
  decay(t: number, out: HandEvent[]): void {
    const s = this.state;
    if (s.present && t - s.lastSeen > cfg.holdMs) {
      s.present = false;
      if (s.pinching) {
        s.pinching = false;
        out.push({ type: 'pinch-end', side: s.side });
      }
      s.velocity.set(0, 0, 0);
      s.speed = 0;
      out.push({ type: 'lost', side: s.side });
    }
    this.updateConfidence(t);
  }

  private updateConfidence(t: number): void {
    const s = this.state;
    if (s.present) {
      const ramp = clamp((t - this.foundAt) / (cfg.rampSeconds * 1000), 0, 1);
      s.confidence = this.peakConfidence * ramp;
    } else {
      const fade = clamp(1 - (t - s.lastSeen - cfg.holdMs) / cfg.fadeMs, 0, 1);
      s.confidence = Math.min(s.confidence, this.peakConfidence * fade);
    }
  }

  private detectEvents(t: number, out: HandEvent[]): void {
    const s = this.state;
    // Thumb on a curled index is a fist, not a pinch: it never starts one, and
    // curling in while pinching lets go.
    const curled = s.indexReach < cfg.curledIndexReach;
    if (!s.pinching && s.pinch < this.tuning.pinchEnter && !curled) {
      s.pinching = true;
      const fast = s.pinchVelocity < cfg.fastPinchVelocity;
      out.push({ type: 'pinch-start', side: s.side, fast, strength: clamp(-s.pinchVelocity / 4, 0.2, 1) });
    } else if (s.pinching && (s.pinch > this.tuning.pinchExit || curled)) {
      s.pinching = false;
      out.push({ type: 'pinch-end', side: s.side });
    }
    if (!s.pinching && s.openness > 0.65 && s.depthVelocity > cfg.pushDepthVelocity && t >= this.pushReadyAt) {
      out.push({ type: 'push', side: s.side, strength: clamp(s.depthVelocity / 4, 0.2, 1) });
      this.pushReadyAt = t + cfg.pushCooldownMs;
    }
    // Fist: an open hand that closes quickly. Never fires for a hand that was
    // already closed, so resting a fist in view does nothing.
    if (s.openness > cfg.fistFromOpenness) this.lastOpenAt = t;
    if (s.openness < cfg.fistOpenness && curled && t - this.lastOpenAt < cfg.fistWindowMs && t >= this.fistReadyAt) {
      out.push({ type: 'fist', side: s.side, strength: clamp(1.2 - (t - this.lastOpenAt) / cfg.fistWindowMs, 0.4, 1) });
      this.fistReadyAt = t + cfg.fistCooldownMs;
      this.lastOpenAt = Number.NEGATIVE_INFINITY;
    }
    if (s.speed > cfg.flickSpeed && t >= this.flickReadyAt) {
      out.push({ type: 'flick', side: s.side, strength: clamp(s.speed / (2 * cfg.flickSpeed), 0.2, 1) });
      this.flickReadyAt = t + cfg.flickCooldownMs;
    }
  }

  private resetFilters(): void {
    for (const f of [this.fu, this.fv, this.fScale, this.fPinch, this.fRoll]) f.reset();
    this.baselineScale = 0;
    this.prevRawRoll = null;
    this.lastIngest = -Infinity;
    this.lastOpenAt = Number.NEGATIVE_INFINITY;
    this.hasPrev = false;
    this.motion.set(0, 0);
  }
}

function palmU(raw: RawHand): number {
  return 1 - (raw.landmarks[HAND.MIDDLE_MCP * 3] ?? 0.5);
}

/**
 * Assigns detections to the user's left and right hand. MediaPipe labels
 * handedness assuming a mirrored (selfie) image; we feed raw frames, so its
 * "Left" is the user's right hand (unless hand calibration found otherwise).
 * If both detections claim the same side, screen position decides.
 */
export function assignHands(raws: readonly RawHand[], swapLabels = cfg.swapLabels): { left?: RawHand; right?: RawHand } {
  const out: { left?: RawHand; right?: RawHand } = {};
  const sorted = [...raws].sort((a, b) => b.score - a.score).slice(0, 2);
  const [a, b] = sorted;
  if (!a) return out;
  const sideOf = (r: RawHand): Side => ((r.label === 'Left') === swapLabels ? 'right' : 'left');
  if (!b) {
    out[sideOf(a)] = a;
    return out;
  }
  if (sideOf(a) !== sideOf(b)) {
    out[sideOf(a)] = a;
    out[sideOf(b)] = b;
    return out;
  }
  const [l, r] = palmU(a) <= palmU(b) ? [a, b] : [b, a];
  out.left = l;
  out.right = r;
  return out;
}

export class HandTracker {
  /** Shared by both hands; replaced in place when calibration changes. */
  readonly tuning: HandTuning = defaultTuning();
  readonly left = new HandSlot('left', this.tuning);
  readonly right = new HandSlot('right', this.tuning);
  private swapLabels = cfg.swapLabels;
  calibration: HandCalibration | null = null;

  constructor(private readonly view: () => ViewExtent) {}

  /** Apply a hand calibration, or null to go back to the defaults in config. */
  setCalibration(c: HandCalibration | null): void {
    this.calibration = c;
    this.swapLabels = c ? c.swapLabels : cfg.swapLabels;
    this.tuning.pinchEnter = c ? c.pinchEnter : cfg.pinchEnter;
    this.tuning.pinchExit = c ? c.pinchExit : cfg.pinchExit;
    this.tuning.reach = c ? c.reach : null;
  }

  update(raws: readonly RawHand[], t: number, aspect: number, out: HandEvent[]): void {
    const { left, right } = assignHands(raws, this.swapLabels);
    const view = this.view();
    if (left) this.left.ingest(left, t, aspect, view, out);
    else this.left.decay(t, out);
    if (right) this.right.ingest(right, t, aspect, view, out);
    else this.right.decay(t, out);
  }

  tick(t: number, out: HandEvent[]): void {
    this.left.decay(t, out);
    this.right.decay(t, out);
  }

  /** Predict both hands forward to now (render time). */
  extrapolate(nowMs: number): void {
    this.left.extrapolate(nowMs);
    this.right.extrapolate(nowMs);
  }
}
