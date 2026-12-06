import type { QualityTier } from '../rendering/Stage';
import type { QualityMode } from '../ui/Hud';

// Adaptive resolution and quality. In auto mode it watches the real frame
// interval: sustained slow frames lower the render scale, then the quality
// tier; sustained headroom raises the scale again, with a cooldown and a
// ceiling so it doesn't oscillate. Manual modes pin the tier.

const TIERS: QualityTier[] = ['high', 'medium', 'low'];
const SLOW_MS = 20; // under ~50 fps
const FAST_MS = 17.6; // comfortably at 60 fps
const SLOW_FOR = 1.5; // seconds of slow frames before stepping down
const FAST_FOR = 6; // seconds of headroom before stepping up
const COOLDOWN = 3;

export interface QualityDecision {
  tier: QualityTier;
  dprScale: number;
  changed: boolean;
}

export class QualityManager {
  mode: QualityMode = 'auto';
  tier: QualityTier;
  /** Multiplier on min(devicePixelRatio, tier max). */
  scale = 1;
  /** Smoothed frame interval, ms. */
  frameMs = 16.7;
  private slowTime = 0;
  private fastTime = 0;
  private cooldown = 0;
  private ceiling = 1;

  constructor(private readonly autoTier: QualityTier) {
    this.tier = autoTier;
  }

  setMode(mode: QualityMode): QualityDecision {
    this.mode = mode;
    this.tier = mode === 'auto' ? this.autoTier : mode;
    this.scale = 1;
    this.ceiling = 1;
    this.slowTime = this.fastTime = 0;
    this.cooldown = COOLDOWN;
    return { tier: this.tier, dprScale: this.scale, changed: true };
  }

  cycle(): QualityDecision {
    const order: QualityMode[] = ['auto', 'high', 'medium', 'low'];
    return this.setMode(order[(order.indexOf(this.mode) + 1) % order.length]!);
  }

  /** Feed one frame interval in ms. Ignores long gaps (tab switches, GC pauses). */
  sample(intervalMs: number, dtSec: number): QualityDecision {
    const unchanged = { tier: this.tier, dprScale: this.scale, changed: false };
    if (intervalMs > 250) return unchanged;
    this.frameMs += (intervalMs - this.frameMs) * 0.05;
    if (this.mode !== 'auto') return unchanged;
    this.cooldown = Math.max(0, this.cooldown - dtSec);
    if (this.cooldown > 0) return unchanged;
    if (this.frameMs > SLOW_MS) {
      this.slowTime += dtSec;
      this.fastTime = 0;
    } else if (this.frameMs < FAST_MS) {
      this.fastTime += dtSec;
      this.slowTime = 0;
    } else {
      this.slowTime = Math.max(0, this.slowTime - dtSec);
      this.fastTime = Math.max(0, this.fastTime - dtSec);
    }
    if (this.slowTime > SLOW_FOR) {
      this.slowTime = 0;
      this.cooldown = COOLDOWN;
      // Remember that this scale was too much, so we don't climb back into it.
      this.ceiling = Math.min(this.ceiling, this.scale - 0.05);
      if (this.scale > 0.65) {
        this.scale = Math.max(0.6, this.scale - 0.15);
      } else {
        const i = TIERS.indexOf(this.tier);
        if (i < TIERS.length - 1) {
          this.tier = TIERS[i + 1]!;
          this.scale = 0.85;
          this.ceiling = 1;
        }
      }
      this.frameMs = 16.7;
      return { tier: this.tier, dprScale: this.scale, changed: true };
    }
    if (this.fastTime > FAST_FOR && this.scale < this.ceiling) {
      this.fastTime = 0;
      this.cooldown = COOLDOWN;
      this.scale = Math.min(this.ceiling, this.scale + 0.1);
      return { tier: this.tier, dprScale: this.scale, changed: true };
    }
    return unchanged;
  }
}
