import { HAND_CONNECTIONS } from '../vision/landmarks';
import type { Capability } from '../diagnostics/capabilities';
import { h } from './dom';

// Debug overlay: a mirrored camera preview with the tracked landmarks drawn
// over it, and live diagnostics. Only measured values are shown; anything not
// measured reads as an em dash.

export type DebugSection = [title: string, rows: [label: string, value: string][]];

export interface DebugFrame {
  video: HTMLVideoElement | null;
  /** Hands as mirrored screen (u, v) pairs, 21 points each. */
  hands: { points: Float32Array; side: 'left' | 'right'; confidence: number }[];
  /** Face landmarks in image space (x, y, z triples), unmirrored. */
  face: Float32Array | null;
  gaze: { u: number; v: number; confidence: number } | null;
}

export class DebugPanel {
  readonly el: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly body: HTMLElement;
  private readonly caps: HTMLElement;
  private readonly gazeMarker: HTMLElement;
  private lastText = 0;

  constructor() {
    this.canvas = h('canvas', { class: 'debug__preview', width: 320, height: 240, 'aria-label': 'Camera preview with tracked landmarks' });
    this.ctx = this.canvas.getContext('2d');
    this.body = h('div', { class: 'debug__grid' });
    this.caps = h('div', { class: 'debug__caps' });
    this.gazeMarker = h('div', { class: 'gaze-marker', hidden: true, 'aria-hidden': 'true' });
    this.el = h('aside', { class: 'debug', hidden: true, 'aria-label': 'Diagnostics' }, this.canvas, this.body, this.caps);
  }

  /** Mount the gaze marker on the full-screen layer. */
  get marker(): HTMLElement {
    return this.gazeMarker;
  }

  get visible(): boolean {
    return !this.el.hidden;
  }

  toggle(force?: boolean): void {
    this.el.hidden = force === undefined ? !this.el.hidden : !force;
    if (this.el.hidden) this.gazeMarker.hidden = true;
  }

  setCapabilities(caps: readonly Capability[]): void {
    this.caps.replaceChildren(
      h('h3', {}, 'Browser capabilities'),
      ...caps.map((c) => h('div', { class: `debug__row cap--${c.status}` }, h('span', {}, c.label), h('span', {}, c.status), h('span', { class: 'debug__detail' }, c.detail))),
    );
  }

  draw(frame: DebugFrame, sections: () => DebugSection[], now: number): void {
    if (this.el.hidden) return;
    const ctx = this.ctx;
    this.canvas.hidden = !frame.video;
    if (ctx && frame.video) {
      const { width: W, height: H } = this.canvas;
      ctx.save();
      ctx.fillStyle = '#05070b';
      ctx.fillRect(0, 0, W, H);
      if (frame.video && frame.video.readyState >= 2) {
        ctx.globalAlpha = 0.55;
        ctx.translate(W, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(frame.video, 0, 0, W, H);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = 1;
      }
      if (frame.face) {
        ctx.fillStyle = 'rgba(232,237,247,0.55)';
        const F = frame.face;
        for (let i = 0; i < F.length; i += 9) ctx.fillRect((1 - F[i]!) * W - 0.5, F[i + 1]! * H - 0.5, 1.2, 1.2);
      }
      for (const hand of frame.hands) {
        const P = hand.points;
        ctx.strokeStyle = hand.side === 'left' ? 'rgba(111,155,255,0.9)' : 'rgba(255,176,138,0.9)';
        ctx.globalAlpha = Math.max(0.2, hand.confidence);
        ctx.lineWidth = 2;
        ctx.beginPath();
        for (const [a, b] of HAND_CONNECTIONS) {
          ctx.moveTo(P[a * 2]! * W, P[a * 2 + 1]! * H);
          ctx.lineTo(P[b * 2]! * W, P[b * 2 + 1]! * H);
        }
        ctx.stroke();
        ctx.fillStyle = ctx.strokeStyle;
        ctx.font = '12px ui-monospace, monospace';
        ctx.fillText(hand.side === 'left' ? 'L' : 'R', P[0]! * W + 6, P[1]! * H + 4);
        ctx.globalAlpha = 1;
      }
      ctx.restore();
    }
    if (frame.gaze) {
      this.gazeMarker.hidden = false;
      this.gazeMarker.style.left = `${frame.gaze.u * 100}%`;
      this.gazeMarker.style.top = `${frame.gaze.v * 100}%`;
      this.gazeMarker.style.opacity = String(0.25 + 0.75 * frame.gaze.confidence);
    } else {
      this.gazeMarker.hidden = true;
    }
    // Text at ~8 Hz is plenty and keeps layout work off the hot path.
    if (now - this.lastText < 120) return;
    this.lastText = now;
    this.body.replaceChildren(
      ...sections().map(([title, rows]) =>
        h('section', {}, h('h3', {}, title), ...rows.map(([k, v]) => h('div', { class: 'debug__row' }, h('span', {}, k), h('span', {}, v)))),
      ),
    );
  }
}
