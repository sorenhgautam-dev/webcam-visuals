// Mouse and touch input: the demo mode when there is no camera, and an extra
// input alongside the camera. The pointer acts like a single hand: move to
// attract, press to grab, wheel to expand, double-click for a shockwave.

export type PointerSignal = { type: 'grab-start' } | { type: 'grab-end' } | { type: 'shockwave' };

export interface PointerState {
  /** Moved recently (within 2.5 s) or pressed. */
  active: boolean;
  u: number;
  v: number;
  down: boolean;
  /** Accumulated wheel expansion, -0.8..1.2, eases back toward 0 in the engine. */
  expansion: number;
  lastMove: number;
}

export class PointerInput {
  readonly state: PointerState = { active: false, u: 0.5, v: 0.5, down: false, expansion: 0, lastMove: -Infinity };
  private queue: PointerSignal[] = [];
  private readonly abort = new AbortController();

  constructor(private readonly el: HTMLElement) {
    const opts = { signal: this.abort.signal };
    el.addEventListener('pointermove', (e) => this.move(e), opts);
    el.addEventListener('pointerdown', (e) => {
      this.move(e);
      el.setPointerCapture(e.pointerId);
      this.state.down = true;
      this.queue.push({ type: 'grab-start' });
    }, opts);
    const up = (e: PointerEvent): void => {
      if (!this.state.down) return;
      this.state.down = false;
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
      this.queue.push({ type: 'grab-end' });
    };
    el.addEventListener('pointerup', up, opts);
    el.addEventListener('pointercancel', up, opts);
    el.addEventListener('dblclick', () => this.queue.push({ type: 'shockwave' }), opts);
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.state.expansion = Math.min(1.2, Math.max(-0.8, this.state.expansion - e.deltaY * 0.0015));
      this.state.lastMove = performance.now();
    }, { signal: this.abort.signal, passive: false });
  }

  private move(e: PointerEvent): void {
    const r = this.el.getBoundingClientRect();
    this.state.u = (e.clientX - r.left) / r.width;
    this.state.v = (e.clientY - r.top) / r.height;
    this.state.lastMove = performance.now();
  }

  update(t: number): void {
    this.state.active = this.state.down || t - this.state.lastMove < 2500;
  }

  drain(out: PointerSignal[]): void {
    out.push(...this.queue);
    this.queue.length = 0;
  }

  dispose(): void {
    this.abort.abort();
  }
}
