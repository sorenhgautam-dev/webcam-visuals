// One Euro filter (Casiez, Roussel, Vogel, CHI 2012): a low-pass filter whose
// cutoff rises with speed. Slow movement is smoothed hard (less jitter); fast
// movement is smoothed lightly (less lag).
//   cutoff = minCutoff + beta * |filtered derivative|
//   alpha  = 1 / (1 + tau / dt), tau = 1 / (2 * pi * cutoff)

export interface OneEuroParams {
  minCutoff: number;
  beta: number;
  dCutoff: number;
}

const alpha = (dt: number, cutoff: number): number => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));

export class OneEuroFilter {
  private x: number | undefined;
  private dx = 0;
  private tPrev: number | undefined;
  /** Previous raw sample. The derivative is taken against it, as in the reference implementation. */
  private rawPrev = 0;

  constructor(private readonly params: OneEuroParams) {}

  /** @param value raw sample @param tSec sample time in seconds */
  filter(value: number, tSec: number): number {
    if (this.x === undefined || this.tPrev === undefined || !Number.isFinite(this.x)) {
      this.x = value;
      this.dx = 0;
      this.tPrev = tSec;
      this.rawPrev = value;
      return value;
    }
    const dt = Math.max(tSec - this.tPrev, 1e-4);
    this.tPrev = tSec;
    // Not against the filtered value: that lags, and the lag divided by dt
    // would make the speed read higher the more often samples arrive.
    const rawDx = (value - this.rawPrev) / dt;
    this.rawPrev = value;
    this.dx += alpha(dt, this.params.dCutoff) * (rawDx - this.dx);
    const cutoff = this.params.minCutoff + this.params.beta * Math.abs(this.dx);
    this.x += alpha(dt, cutoff) * (value - this.x);
    return this.x;
  }

  /** Filtered derivative, in value units per second. */
  get velocity(): number {
    return this.dx;
  }

  get value(): number | undefined {
    return this.x;
  }

  reset(): void {
    this.x = undefined;
    this.tPrev = undefined;
    this.dx = 0;
  }
}
