import { Vector3 } from 'three';
import { config } from '../app/config';
import { clamp } from '../interaction/coords';
import type { HandState } from './hands';

export type TwoHandEvent =
  | { type: 'clap'; strength: number; position: Vector3 }
  | { type: 'burst'; strength: number };

export interface TwoHandState {
  active: boolean;
  distance: number;
  /** World units per second; negative = hands closing. */
  distanceVelocity: number;
  /** -0.8 (compressed) .. 1.2 (expanded); 0 at the neutral distance. */
  expansion: number;
  /** Mean wrist roll change since both hands appeared, in radians. */
  twist: number;
  /** Opposite vertical motion of the two hands, -1..1. */
  shear: number;
  midpoint: Vector3;
}

const cfg = config.twoHands;

export class TwoHandTracker {
  readonly state: TwoHandState = {
    active: false,
    distance: 0,
    distanceVelocity: 0,
    expansion: 0,
    twist: 0,
    shear: 0,
    midpoint: new Vector3(),
  };
  private prevDistance = 0;
  private prevT = 0;
  private rollBaseL = 0;
  private rollBaseR = 0;
  private readyAt = 0;

  update(left: HandState, right: HandState, t: number, out: TwoHandEvent[]): void {
    const s = this.state;
    const active = left.present && right.present && left.confidence > 0.4 && right.confidence > 0.4;
    if (!active) {
      s.active = false;
      s.expansion = 0;
      s.twist = 0;
      s.shear = 0;
      s.distanceVelocity = 0;
      return;
    }
    // Detection uses raw palm positions (no filter lag); expansion uses the filtered ones.
    const d = left.rawWorld.distanceTo(right.rawWorld);
    const dSmooth = left.world.distanceTo(right.world);
    s.midpoint.copy(left.world).add(right.world).multiplyScalar(0.5);
    if (!s.active) {
      s.active = true;
      this.prevDistance = d;
      this.prevT = t;
      this.rollBaseL = left.roll;
      this.rollBaseR = right.roll;
    }
    const dt = Math.max((t - this.prevT) / 1000, 1e-3);
    const rawVel = (d - this.prevDistance) / dt;
    s.distanceVelocity += (rawVel - s.distanceVelocity) * clamp(dt * 12, 0, 1);
    this.prevDistance = d;
    this.prevT = t;
    s.distance = d;
    s.expansion = clamp((dSmooth - cfg.neutralDistance) / cfg.neutralDistance, -0.8, 1.2);
    s.twist = (left.roll - this.rollBaseL + (right.roll - this.rollBaseR)) / 2;
    s.shear = clamp((left.velocity.y - right.velocity.y) * 0.25, -1, 1);

    if (t < this.readyAt) return;
    if (d < cfg.clapDistance && s.distanceVelocity < -cfg.clapClosingSpeed) {
      out.push({ type: 'clap', strength: clamp(-s.distanceVelocity / 5, 0.3, 1), position: s.midpoint.clone() });
      this.readyAt = t + cfg.cooldownMs;
    } else if (s.distanceVelocity > cfg.burstSpeed) {
      out.push({ type: 'burst', strength: clamp(s.distanceVelocity / 6, 0.3, 1) });
      this.readyAt = t + cfg.cooldownMs;
    }
  }
}
