// Caps rendering near 60 fps on high-refresh displays. On a 120 Hz ProMotion
// screen requestAnimationFrame fires every 8.3 ms; rendering on every callback
// doubles GPU work and starves hand and face tracking, which shares the GPU.
// Every other callback is skipped there. 60 and 90 Hz displays render every frame.

export class FramePacer {
  private last = Number.NEGATIVE_INFINITY;

  /** ~10.5 ms: below a 90 Hz frame (11.1 ms), above a 120 Hz frame (8.3 ms). */
  constructor(private readonly minIntervalMs = 10.5) {}

  /** Milliseconds since the last rendered frame, or null to skip this callback. */
  accept(now: number): number | null {
    const elapsed = now - this.last;
    if (elapsed < this.minIntervalMs) return null;
    this.last = now;
    return elapsed;
  }

  /** Restart timing, e.g. after the tab was hidden. */
  reset(now: number): void {
    this.last = now;
  }
}
