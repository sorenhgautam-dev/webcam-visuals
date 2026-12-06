import { config } from '../app/config';

export type BlinkEvent =
  | { type: 'blink'; durationMs: number }
  | { type: 'double-blink' }
  | { type: 'long-blink'; durationMs: number }
  | { type: 'wink'; side: 'left' | 'right' };

type Cfg = typeof config.blink;

interface EyeState {
  closed: boolean;
  since: number;
}

// Episode-based state machine. A blink is one "both eyes closed" episode, so a
// sustained closure fires at most one event and noise inside the hysteresis
// band (between openThreshold and closeThreshold) changes nothing.
export class BlinkDetector {
  private left: EyeState = { closed: false, since: 0 };
  private right: EyeState = { closed: false, since: 0 };
  private episodeStart: number | null = null;
  private longFired = false;
  private lastBlinkEnd = -Infinity;
  private cooldownUntil = -Infinity;
  private winkSide: 'left' | 'right' | null = null;
  private winkStart = 0;

  constructor(private readonly cfg: Cfg = config.blink) {}

  get bothClosed(): boolean {
    return this.episodeStart !== null;
  }

  get leftClosed(): boolean {
    return this.left.closed;
  }

  get rightClosed(): boolean {
    return this.right.closed;
  }

  /** Clear all state, e.g. when the face is lost. Pending episodes are dropped. */
  reset(): void {
    this.left = { closed: false, since: 0 };
    this.right = { closed: false, since: 0 };
    this.episodeStart = null;
    this.longFired = false;
    this.winkSide = null;
  }

  /**
   * @param leftScore closure of the subject's left eye, 0 open to 1 closed
   * @param rightScore closure of the subject's right eye
   */
  update(leftScore: number, rightScore: number, t: number, out: { push(e: BlinkEvent): unknown }): void {
    this.updateEye(this.left, leftScore, t);
    this.updateEye(this.right, rightScore, t);
    const { cfg } = this;

    const both = this.left.closed && this.right.closed;
    const synced = Math.abs(this.left.since - this.right.since) <= cfg.syncMs;

    if (both && this.episodeStart === null && synced) {
      this.episodeStart = Math.max(this.left.since, this.right.since);
      this.longFired = false;
      this.winkSide = null;
    }

    if (this.episodeStart !== null) {
      const duration = t - this.episodeStart;
      if (!this.longFired && duration >= cfg.longMs) {
        this.longFired = true;
        if (t >= this.cooldownUntil) {
          out.push({ type: 'long-blink', durationMs: duration });
          this.cooldownUntil = t + cfg.cooldownMs;
        }
      }
      const reopened = !this.left.closed && !this.right.closed;
      if (reopened) {
        this.finishEpisode(duration, t, out);
      }
      return;
    }

    this.updateWink(t, out);
  }

  private finishEpisode(duration: number, t: number, out: { push(e: BlinkEvent): unknown }): void {
    const { cfg } = this;
    this.episodeStart = null;
    if (this.longFired) return;
    if (duration < cfg.minMs || duration > cfg.maxSingleMs) return;
    if (t < this.cooldownUntil) return;
    if (t - this.lastBlinkEnd <= cfg.doubleWindowMs) {
      out.push({ type: 'double-blink' });
      this.lastBlinkEnd = -Infinity; // a third blink starts a new pair
    } else {
      out.push({ type: 'blink', durationMs: duration });
      this.lastBlinkEnd = t;
    }
    this.cooldownUntil = t + cfg.cooldownMs;
  }

  private updateWink(t: number, out: { push(e: BlinkEvent): unknown }): void {
    const { cfg } = this;
    const onlyLeft = this.left.closed && !this.right.closed;
    const onlyRight = this.right.closed && !this.left.closed;
    if (this.winkSide === null) {
      if (onlyLeft) {
        this.winkSide = 'left';
        this.winkStart = this.left.since;
      } else if (onlyRight) {
        this.winkSide = 'right';
        this.winkStart = this.right.since;
      }
      return;
    }
    const stillWinking = this.winkSide === 'left' ? onlyLeft : onlyRight;
    if (stillWinking) return;
    const duration = t - this.winkStart;
    const side = this.winkSide;
    this.winkSide = null;
    // Ended because both eyes closed: that becomes a blink episode instead.
    if (this.left.closed || this.right.closed) return;
    if (duration >= cfg.winkMinMs && duration <= cfg.winkMaxMs && t >= this.cooldownUntil) {
      out.push({ type: 'wink', side });
      this.cooldownUntil = t + cfg.cooldownMs;
    }
  }

  private updateEye(eye: EyeState, score: number, t: number): void {
    if (!eye.closed && score > this.cfg.closeThreshold) {
      eye.closed = true;
      eye.since = t;
    } else if (eye.closed && score < this.cfg.openThreshold) {
      eye.closed = false;
      eye.since = t;
    }
  }
}
