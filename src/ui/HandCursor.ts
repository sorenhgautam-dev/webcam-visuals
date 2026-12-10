import { Vector3, type Camera } from 'three';
import type { HandState, Side } from '../input/hands';
import type { Grab } from '../interaction/InteractionEngine';
import { clamp } from '../interaction/coords';
import { h } from './dom';

// Where the camera thinks your hands are, drawn over the scene: a ring at the
// palm and a dot per fingertip. Without it there is no way to tell what the
// tracking sees, how close a pinch is to catching, or why a gesture didn't fire.
//
//   ring size     how open the hand is (it shrinks as you make a fist)
//   thumb-index   a line that firms up as the pinch closes; a solid dot once it catches
//   tether        while holding, from your fingers to the point being pulled
//   arc           an open hand held still, filling up toward pet mode
//   halo          pet mode: the body is following this palm

export interface CursorHand {
  state: HandState;
  /** The grab this hand drives. */
  grab: Grab;
  /** 0..1 toward pet mode. */
  petCharge: number;
  petting: boolean;
}

const INK = '236, 240, 247';
const SHADOW = '6, 8, 12';

export class HandCursor {
  readonly el: HTMLCanvasElement;
  private readonly g: CanvasRenderingContext2D;
  private readonly v = new Vector3();
  private w = 0;
  private hgt = 0;
  private dpr = 1;
  private shown = false;
  /** Eased per hand so the ring breathes instead of snapping. */
  private readonly ring: Record<Side, number> = { left: 20, right: 20 };
  private readonly catchFlash: Record<Side, number> = { left: 0, right: 0 };
  private readonly wasPinching: Record<Side, boolean> = { left: false, right: false };

  constructor() {
    this.el = h('canvas', { class: 'hand-cursor', 'aria-hidden': 'true' });
    this.g = this.el.getContext('2d')!;
  }

  clear(): void {
    if (!this.shown) return;
    this.g.setTransform(1, 0, 0, 1, 0, 0);
    this.g.clearRect(0, 0, this.el.width, this.el.height);
    this.shown = false;
  }

  draw(hands: readonly CursorHand[], camera: Camera, pinchEnter: number, pinchExit: number, time: number, dt: number): void {
    this.fit();
    const g = this.g;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, this.w, this.hgt);
    this.shown = true;
    for (const hand of hands) this.drawHand(hand, camera, pinchEnter, pinchExit, time, dt);
  }

  private drawHand(hand: CursorHand, camera: Camera, enter: number, exit: number, time: number, dt: number): void {
    const s = hand.state;
    const side = s.side;
    const a = clamp(s.confidence * 1.4, 0, 1);
    if (a < 0.02) {
      this.wasPinching[side] = false;
      return;
    }
    const g = this.g;
    const palm = this.project(s.world, camera);
    const tips = s.tips.map((t) => this.project(t, camera));
    const thumb = tips[0]!;
    const index = tips[1]!;

    // Ring: radius follows openness, bigger and glowing while petting.
    const target = 11 + 15 * clamp(s.openness, 0, 1) + (hand.petting ? 10 + 2 * Math.sin(time * 4) : 0);
    this.ring[side] += (target - this.ring[side]) * (1 - Math.exp(-dt * 14));
    const r = this.ring[side];

    if (s.pinching && !this.wasPinching[side]) this.catchFlash[side] = 1;
    this.wasPinching[side] = s.pinching;
    this.catchFlash[side] *= Math.exp(-dt * 5);

    g.lineCap = 'round';
    // A dark under-stroke keeps everything readable over bright chrome.
    const stroke = (alpha: number, width: number, draw: () => void): void => {
      g.strokeStyle = `rgba(${SHADOW}, ${0.35 * alpha})`;
      g.lineWidth = width + 2;
      draw();
      g.stroke();
      g.strokeStyle = `rgba(${INK}, ${alpha})`;
      g.lineWidth = width;
      draw();
      g.stroke();
    };
    const dot = (x: number, y: number, radius: number, alpha: number): void => {
      g.beginPath();
      g.arc(x, y, radius + 1, 0, Math.PI * 2);
      g.fillStyle = `rgba(${SHADOW}, ${0.3 * alpha})`;
      g.fill();
      g.beginPath();
      g.arc(x, y, radius, 0, Math.PI * 2);
      g.fillStyle = `rgba(${INK}, ${alpha})`;
      g.fill();
    };

    if (hand.petting) {
      const glow = g.createRadialGradient(palm.x, palm.y, r * 0.4, palm.x, palm.y, r * 2.2);
      glow.addColorStop(0, `rgba(${INK}, ${0.18 * a})`);
      glow.addColorStop(1, `rgba(${INK}, 0)`);
      g.fillStyle = glow;
      g.beginPath();
      g.arc(palm.x, palm.y, r * 2.2, 0, Math.PI * 2);
      g.fill();
    }
    stroke(0.75 * a, hand.petting ? 2 : 1.5, () => {
      g.beginPath();
      g.arc(palm.x, palm.y, r, 0, Math.PI * 2);
    });
    // Holding still with an open hand: an arc fills toward pet mode.
    if (hand.petCharge > 0.2 && !hand.petting) {
      stroke(0.9 * a, 2.5, () => {
        g.beginPath();
        g.arc(palm.x, palm.y, r + 5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * ((hand.petCharge - 0.2) / 0.8));
      });
    }

    // Fingertips.
    tips.forEach((t, k) => dot(t.x, t.y, k === 1 ? 4 : 3, (k <= 1 ? 0.95 : 0.6) * a));

    // Pinch: a thumb-index line that firms up as the gap closes toward the trigger.
    const close = clamp((exit + 0.3 - s.pinch) / (exit + 0.3 - enter), 0, 1);
    if (!s.pinching && close > 0.05) {
      stroke(close * 0.8 * a, 1 + 1.5 * close, () => {
        g.beginPath();
        g.moveTo(thumb.x, thumb.y);
        g.lineTo(index.x, index.y);
      });
    }
    if (s.pinching) {
      const p = this.project(s.pinchWorld, camera);
      dot(p.x, p.y, 6, a);
      const flash = this.catchFlash[side];
      stroke(a * (0.5 + 0.5 * flash), 1.5, () => {
        g.beginPath();
        g.arc(p.x, p.y, 11 + 14 * (1 - flash), 0, Math.PI * 2);
      });
      // Holding: a tether from the fingers to the point being pulled.
      if (hand.grab.active) {
        const q = this.project(hand.grab.target, camera);
        g.setLineDash([3, 5]);
        stroke(0.55 * a, 1.25, () => {
          g.beginPath();
          g.moveTo(p.x, p.y);
          g.lineTo(q.x, q.y);
        });
        g.setLineDash([]);
      }
    }
  }

  /** World xy at the body's depth, through the scene camera, to CSS pixels. */
  private project(p: Vector3, camera: Camera): { x: number; y: number } {
    this.v.set(p.x, p.y, 0).project(camera);
    return { x: ((this.v.x + 1) / 2) * this.w, y: ((1 - this.v.y) / 2) * this.hgt };
  }

  private fit(): void {
    const w = this.el.clientWidth || window.innerWidth;
    const hh = this.el.clientHeight || window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (w === this.w && hh === this.hgt && dpr === this.dpr) return;
    this.w = w;
    this.hgt = hh;
    this.dpr = dpr;
    this.el.width = Math.round(w * dpr);
    this.el.height = Math.round(hh * dpr);
  }
}
