import type { QualityTier } from '../rendering/Stage';
import type { QualityMode } from '../ui/Hud';

// Adaptive resolution and quality. In auto mode it watches two things:
//  - the rendered frame interval: sustained slow frames lower the render
//    scale, then the quality tier;
//  - hand and face tracking time: tracking shares the GPU with rendering, and
//    a saturated GPU starves it long before the frame rate drops. Slow tracking
//    lowers quality the same way, unless lowering quality proves not to help
//    (tracking slow for another reason), after which it is ignored.
// Sustained headroom raises the scale again, with a cooldown and a ceiling so
// it doesn't oscillate. Manual modes pin the tier.

const TIERS: QualityTier[] = ['high', 'medium', 'low'];
const SLOW_MS = 18.5; // more than ~1 in 10 frames missing 60 fps
const FAST_MS = 17.6; // comfortably at 60 fps
const SLOW_FOR = 1.5; // seconds of slow frames before stepping down
const FAST_FOR = 6; // seconds of headroom before stepping up
const COOLDOWN = 3;
const TRACK_SLOW_MS = 75; // tracking inference this slow means a sluggish response
const TRACK_HELPED = 0.85; // a step must cut tracking time by 15% to count as helping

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
  /** Why the last automatic step down happened, for the diagnostics panel. */
  lastReason: 'frames' | 'tracking' | null = null;
  private slowTime = 0;
  private fastTime = 0;
  private cooldown = 0;
  private ceiling = 1;
  /** Tracking time when quality was last lowered for tracking's sake. */
  private trackAtStep = 0;
  private ceilingBeforeTrackStep = 1;
  /** Set once lowering quality failed to speed tracking up. */
  private trackingInsensitive = false;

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
    this.trackAtStep = 0;
    this.trackingInsensitive = false;
    this.lastReason = null;
    return { tier: this.tier, dprScale: this.scale, changed: true };
  }

  cycle(): QualityDecision {
    const order: QualityMode[] = ['auto', 'high', 'medium', 'low'];
    return this.setMode(order[(order.indexOf(this.mode) + 1) % order.length]!);
  }

  /**
   * Feed one rendered-frame interval in ms, plus the current smoothed tracking
   * inference time (0 when tracking is off). Ignores long gaps (tab switches, GC pauses).
   */
  sample(intervalMs: number, dtSec: number, trackingMs = 0): QualityDecision {
    const unchanged = { tier: this.tier, dprScale: this.scale, changed: false };
    if (intervalMs > 250) return unchanged;
    this.frameMs += (intervalMs - this.frameMs) * 0.05;
    if (this.mode !== 'auto') return unchanged;
    this.cooldown = Math.max(0, this.cooldown - dtSec);
    if (this.cooldown > 0) return unchanged;

    const framesSlow = this.frameMs > SLOW_MS;
    let trackingSlow = !this.trackingInsensitive && trackingMs > TRACK_SLOW_MS;
    if (trackingSlow && this.trackAtStep > 0 && trackingMs > this.trackAtStep * TRACK_HELPED) {
      // The last step for tracking didn't make it faster: the GPU isn't the
      // bottleneck. Stop reacting to tracking and undo that step's ceiling.
      this.trackingInsensitive = true;
      this.ceiling = Math.max(this.ceiling, this.ceilingBeforeTrackStep);
      trackingSlow = false;
    }
    const nearlySlowTracking = !this.trackingInsensitive && trackingMs > TRACK_SLOW_MS * 0.8;

    if (framesSlow || trackingSlow) {
      this.slowTime += dtSec;
      this.fastTime = 0;
    } else if (this.frameMs < FAST_MS && !nearlySlowTracking) {
      this.fastTime += dtSec;
      this.slowTime = 0;
    } else {
      this.slowTime = Math.max(0, this.slowTime - dtSec);
      this.fastTime = Math.max(0, this.fastTime - dtSec);
    }

    if (this.slowTime > SLOW_FOR) {
      this.slowTime = 0;
      this.cooldown = COOLDOWN;
      this.lastReason = framesSlow ? 'frames' : 'tracking';
      if (!framesSlow) {
        this.trackAtStep = trackingMs;
        this.ceilingBeforeTrackStep = this.ceiling;
      }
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
