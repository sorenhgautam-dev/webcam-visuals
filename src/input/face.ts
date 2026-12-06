import { Euler, Matrix4 } from 'three';
import { config } from '../app/config';
import { clamp } from '../interaction/coords';
import { BS, FACE } from '../vision/landmarks';
import type { RawFace } from '../vision/types';
import { BlinkDetector, type BlinkEvent } from './blink';
import { extractGazeFeatures, type GazeFeatures } from './gaze';
import { OneEuroFilter } from './OneEuroFilter';

export type FaceEvent = BlinkEvent | { type: 'jaw-pulse'; strength: number } | { type: 'face-found' } | { type: 'face-lost' };

export interface FaceState {
  present: boolean;
  confidence: number;
  /** Radians relative to the neutral pose. + yaw = head turned toward the screen's right (mirrored view). */
  yaw: number;
  /** + = chin up. */
  pitch: number;
  /** + = head tilted clockwise as seen on screen. */
  roll: number;
  /** 0..1 */
  jaw: number;
  /** -1 (frown) .. 1 (raised brows) */
  brow: number;
  smile: number;
  closureLeft: number;
  closureRight: number;
  eyeOpen: number;
  lastSeen: number;
  features: GazeFeatures | null;
  landmarks: Float32Array | null;
}

/**
 * Sign multipliers for the head pose, mapping MediaPipe's camera-space rotation
 * to the conventions above. Unverified on a real face so far: if turning right
 * shows a negative yaw in the debug readout, flip the matching sign here.
 */
export const HEAD_SIGNS = { yaw: -1, pitch: 1, roll: -1 };

const m4 = new Matrix4();
const euler = new Euler();

export class FaceTracker {
  readonly blink = new BlinkDetector();
  readonly state: FaceState = {
    present: false,
    confidence: 0,
    yaw: 0,
    pitch: 0,
    roll: 0,
    jaw: 0,
    brow: 0,
    smile: 0,
    closureLeft: 0,
    closureRight: 0,
    eyeOpen: 1,
    lastSeen: -Infinity,
    features: null,
    landmarks: null,
  };
  private readonly fYaw = new OneEuroFilter(config.filters.head);
  private readonly fPitch = new OneEuroFilter(config.filters.head);
  private readonly fRoll = new OneEuroFilter(config.filters.head);
  private readonly fJaw = new OneEuroFilter(config.filters.expression);
  private readonly fBrow = new OneEuroFilter(config.filters.expression);
  private neutral = { yaw: 0, pitch: 0, roll: 0, n: 0 };
  private jawReadyAt = 0;
  private jawArmed = true;

  /** Re-learn the neutral head pose from the next few frames. */
  recenter(): void {
    this.neutral = { yaw: 0, pitch: 0, roll: 0, n: 0 };
  }

  update(raw: RawFace | null, t: number, aspect: number, out: FaceEvent[]): void {
    const s = this.state;
    if (!raw) {
      this.handleMissing(t, out);
      return;
    }
    if (!s.present) out.push({ type: 'face-found' });
    s.present = true;
    s.lastSeen = t;
    s.confidence = Math.min(1, s.confidence + 0.25);
    s.landmarks = raw.landmarks;
    const tSec = t / 1000;
    const bs = raw.blendshapes;
    const b = (name: keyof typeof BS): number => bs[BS[name]] ?? 0;

    if (raw.matrix) {
      m4.fromArray(raw.matrix);
      euler.setFromRotationMatrix(m4, 'YXZ');
      const yaw = euler.y * HEAD_SIGNS.yaw;
      const pitch = euler.x * HEAD_SIGNS.pitch;
      const roll = euler.z * HEAD_SIGNS.roll;
      const N = this.neutral;
      if (N.n < config.face.neutralSamples) {
        N.yaw += (yaw - N.yaw) / (N.n + 1);
        N.pitch += (pitch - N.pitch) / (N.n + 1);
        N.roll += (roll - N.roll) / (N.n + 1);
        N.n += 1;
      }
      s.yaw = this.fYaw.filter(yaw - N.yaw, tSec);
      s.pitch = this.fPitch.filter(pitch - N.pitch, tSec);
      s.roll = this.fRoll.filter(roll - N.roll, tSec);
    }

    s.jaw = clamp(this.fJaw.filter(b('jawOpen'), tSec), 0, 1);
    const browRaw = b('browInnerUp') + (b('browOuterUpLeft') + b('browOuterUpRight')) / 2 - (b('browDownLeft') + b('browDownRight')) / 2;
    s.brow = clamp(this.fBrow.filter(browRaw, tSec), -1, 1);
    s.smile = (b('mouthSmileLeft') + b('mouthSmileRight')) / 2;

    if (s.jaw > config.face.jawPulseThreshold && this.jawArmed && t >= this.jawReadyAt) {
      out.push({ type: 'jaw-pulse', strength: s.jaw });
      this.jawArmed = false;
      this.jawReadyAt = t + config.face.jawCooldownMs;
    } else if (s.jaw < config.face.jawPulseThreshold * 0.6) {
      this.jawArmed = true;
    }

    // Eye closure: blend the blink blendshape with the eye aspect ratio from
    // landmarks, so one noisy source can't fire a blink on its own.
    const ear = (eye: { outer: number; inner: number; top: number; bottom: number }): number => {
      const L = raw.landmarks;
      const w = Math.hypot(((L[eye.outer * 3] ?? 0) - (L[eye.inner * 3] ?? 0)) * aspect, (L[eye.outer * 3 + 1] ?? 0) - (L[eye.inner * 3 + 1] ?? 0));
      const h = Math.hypot(((L[eye.top * 3] ?? 0) - (L[eye.bottom * 3] ?? 0)) * aspect, (L[eye.top * 3 + 1] ?? 0) - (L[eye.bottom * 3 + 1] ?? 0));
      return w > 1e-6 ? h / w : 0.3;
    };
    const earClosure = (e: number): number => clamp((0.27 - e) / 0.15, 0, 1);
    s.closureLeft = 0.65 * b('eyeBlinkLeft') + 0.35 * earClosure(ear(FACE.LEFT_EYE));
    s.closureRight = 0.65 * b('eyeBlinkRight') + 0.35 * earClosure(ear(FACE.RIGHT_EYE));
    this.blink.update(s.closureLeft, s.closureRight, t, out);

    s.features = extractGazeFeatures(raw.landmarks, bs, s.yaw, s.pitch, aspect);
    s.eyeOpen = s.features?.eyeOpen ?? 1;
  }

  private handleMissing(t: number, out: FaceEvent[]): void {
    const s = this.state;
    if (s.present && t - s.lastSeen > 250) {
      s.present = false;
      s.features = null;
      this.blink.reset();
      out.push({ type: 'face-lost' });
    }
    if (!s.present) {
      const fade = clamp(1 - (t - s.lastSeen - 250) / 400, 0, 1);
      s.confidence = Math.min(s.confidence, fade);
      // Release face-driven controls smoothly rather than freezing them.
      s.jaw *= 0.9;
      s.brow *= 0.9;
      s.yaw *= 0.95;
      s.pitch *= 0.95;
      s.roll *= 0.95;
    }
  }
}
