import { CALIBRATION_STEPS, type CalibrationPrompt, type ReachBox } from '../input/handCalibration';
import { FACE, POSE, POSE_LIMBS } from '../vision/landmarks';
import { h } from './dom';

// Full-screen tracking view: your mirrored camera with the tracked skeleton
// drawn over it, a live checklist of every signal and gesture (what is being
// detected right now, what has fired, what hasn't), and the hand calibration
// flow. Every value shown comes from the trackers; nothing is simulated.

export type RowState = 'ok' | 'warn' | 'bad' | 'off';

export interface Meter {
  value: number;
  min: number;
  max: number;
  /** Threshold positions drawn as ticks. */
  marks?: number[];
}

export type TrackingRow =
  | { kind: 'value'; key: string; label: string; value: string; state: RowState; meter?: Meter }
  | { kind: 'event'; key: string; label: string; how: string };

export interface TrackingGroup {
  title: string;
  rows: TrackingRow[];
}

export interface TrackingHand {
  side: 'left' | 'right';
  /** 21 mirrored (u, v) pairs. */
  points: Float32Array;
  confidence: number;
  pose: string;
  pinching: boolean;
}

export interface TrackingFace {
  /** Raw image-space (x, y, z) triples, unmirrored. */
  landmarks: Float32Array;
  leftClosed: boolean;
  rightClosed: boolean;
  yaw: number;
  pitch: number;
}

export interface TrackingFrame {
  video: HTMLVideoElement | null;
  /** 33 body landmarks as raw image-space (x, y, z, visibility), unmirrored. */
  body: Float32Array | null;
  hands: TrackingHand[];
  face: TrackingFace | null;
  reach: ReachBox | null;
  trail: readonly { u: number; v: number }[] | null;
}

export interface TrackingHandlers {
  close: () => void;
  calibrateHands: () => void;
  calibrateGaze: () => void;
  resetHands: () => void;
  skipStep: () => void;
  cancelCalibration: () => void;
  toggleBody: () => void;
}

const FINGERS: readonly { color: string; chain: readonly number[] }[] = [
  { color: '#ff5d73', chain: [0, 1, 2, 3, 4] },
  { color: '#ffc145', chain: [5, 6, 7, 8] },
  { color: '#3ddc97', chain: [9, 10, 11, 12] },
  { color: '#46b1ff', chain: [13, 14, 15, 16] },
  { color: '#b07cff', chain: [17, 18, 19, 20] },
];
const PALM: readonly (readonly [number, number])[] = [
  [0, 5],
  [5, 9],
  [9, 13],
  [13, 17],
  [0, 17],
];
const FACE_OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
const LIPS = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185];
const RIGHT_EYE = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246];
const LEFT_EYE = [362, 382, 381, 380, 374, 373, 390, 249, 263, 466, 388, 387, 386, 385, 384, 398];

const STATE_COLORS: Record<RowState | 'fire', string> = { ok: '#3ddc97', warn: '#ffc145', bad: '#ff5d73', off: 'rgba(140,151,170,0.45)', fire: '#ffffff' };

interface EventRecord {
  count: number;
  lastAt: number;
  detail: string;
}

export class TrackingView {
  readonly el: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly groupsEl: HTMLElement;
  private readonly caption: HTMLElement;
  private readonly calib: HTMLElement;
  private readonly calibSteps: HTMLElement;
  private readonly calibTitle: HTMLElement;
  private readonly calibDetail: HTMLElement;
  private readonly calibBar: HTMLElement;
  private readonly calibSkip: HTMLButtonElement;
  private readonly calibCancel: HTMLButtonElement;
  private readonly empty: HTMLElement;
  private readonly bodyBtn: HTMLButtonElement;
  private readonly events = new Map<string, EventRecord>();
  private lastPanel = 0;
  private lastCalibKey = '';

  constructor(handlers: TrackingHandlers) {
    this.canvas = h('canvas', { class: 'track__canvas', 'aria-label': 'Your camera with the tracked hands and face drawn over it' });
    this.ctx = this.canvas.getContext('2d');
    this.caption = h('div', { class: 'track__caption', 'aria-live': 'polite' });
    this.empty = h('p', { class: 'track__empty' }, 'Turn the camera on (V) to see what is being tracked.');

    this.calibSteps = h('ol', { class: 'track__steps', 'aria-label': 'Calibration steps' }, ...CALIBRATION_STEPS.map(() => h('li', {})));
    this.calibTitle = h('h2', { class: 'track__calib-title' });
    this.calibDetail = h('p', { class: 'track__calib-detail' });
    this.calibBar = h('div', { class: 'track__bar-fill' });
    this.calibSkip = h('button', { class: 'ctl', type: 'button', onclick: handlers.skipStep }, 'Skip step');
    this.calibCancel = h('button', { class: 'ctl', type: 'button', onclick: handlers.cancelCalibration }, 'Cancel');
    this.calib = h(
      'section',
      { class: 'track__calib', hidden: true, role: 'dialog', 'aria-label': 'Hand calibration' },
      this.calibSteps,
      this.calibTitle,
      this.calibDetail,
      h('div', { class: 'track__bar' }, this.calibBar),
      h('div', { class: 'track__calib-actions' }, this.calibSkip, this.calibCancel),
    );

    this.groupsEl = h('div', { class: 'track__groups' });
    this.bodyBtn = h(
      'button',
      { class: 'ctl', type: 'button', onclick: handlers.toggleBody, 'aria-pressed': 'true', title: 'Body skeleton on or off (B). Off gives hand and face tracking full speed.' },
      'Body: on',
      h('kbd', {}, 'B'),
    );
    const header = h(
      'header',
      { class: 'track__header' },
      h('div', {}, h('h1', { class: 'track__title' }, 'Tracking view'), h('p', { class: 'track__sub' }, 'Live readings. The organism is paused while this is open.')),
      h(
        'div',
        { class: 'track__actions' },
        h('button', { class: 'ctl', type: 'button', onclick: handlers.calibrateHands, title: 'Calibrate hands (K)' }, 'Calibrate hands', h('kbd', {}, 'K')),
        h('button', { class: 'ctl', type: 'button', onclick: handlers.calibrateGaze, title: 'Calibrate gaze (C)' }, 'Calibrate gaze', h('kbd', {}, 'C')),
        this.bodyBtn,
        h('button', { class: 'ctl', type: 'button', onclick: handlers.resetHands, title: 'Forget your hand calibration' }, 'Reset hands'),
        h('button', { class: 'ctl', type: 'button', onclick: handlers.close, title: 'Close (T)' }, 'Close', h('kbd', {}, 'T')),
      ),
    );
    this.el = h(
      'section',
      { class: 'track', hidden: true, 'aria-label': 'Tracking view' },
      h('div', { class: 'track__stage' }, this.canvas, this.empty, this.caption, this.calib),
      h('aside', { class: 'track__panel' }, header, this.groupsEl),
    );
  }

  get visible(): boolean {
    return !this.el.hidden;
  }

  toggle(force?: boolean): void {
    this.el.hidden = force === undefined ? !this.el.hidden : !force;
  }

  setBodyEnabled(on: boolean): void {
    this.bodyBtn.firstChild!.textContent = on ? 'Body: on' : 'Body: off';
    this.bodyBtn.setAttribute('aria-pressed', String(on));
  }

  /** Record a gesture event: its row lights up and a caption shows over the camera. */
  fire(key: string, caption: string, now: number, detail = ''): void {
    const r = this.events.get(key) ?? { count: 0, lastAt: 0, detail: '' };
    r.count += 1;
    r.lastAt = now;
    r.detail = detail;
    this.events.set(key, r);
    if (!this.visible) return;
    this.caption.textContent = caption;
    this.caption.classList.remove('is-on');
    void this.caption.offsetWidth; // restart the animation
    this.caption.classList.add('is-on');
  }

  setCalibration(prompt: CalibrationPrompt | null): void {
    this.calib.hidden = prompt === null;
    if (!prompt) return;
    const key = `${prompt.step}|${prompt.title}|${prompt.detail}|${prompt.holding}`;
    this.calibBar.style.transform = `scaleX(${prompt.progress.toFixed(3)})`;
    if (key === this.lastCalibKey) return;
    this.lastCalibKey = key;
    this.calib.dataset.holding = String(prompt.holding);
    this.calib.dataset.step = prompt.step;
    [...this.calibSteps.children].forEach((li, i) => {
      li.className = i < prompt.index || prompt.step === 'done' ? 'is-done' : i === prompt.index ? 'is-current' : '';
    });
    this.calibTitle.textContent = prompt.step === 'done' ? prompt.title : `${prompt.index + 1}. ${prompt.title}`;
    this.calibDetail.textContent = prompt.detail;
    this.calibSkip.hidden = prompt.step === 'done';
    this.calibCancel.textContent = prompt.step === 'done' ? 'Done' : 'Cancel';
  }

  draw(frame: TrackingFrame, groups: () => TrackingGroup[], now: number): void {
    if (this.el.hidden) return;
    this.drawCanvas(frame);
    if (now - this.lastPanel > 100) {
      this.lastPanel = now;
      this.renderPanel(groups(), now);
    }
  }

  // ---- camera canvas ----------------------------------------------------------

  private drawCanvas(frame: TrackingFrame): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const cw = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const ch = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#05070b';
    ctx.fillRect(0, 0, cw, ch);
    const video = frame.video;
    this.empty.hidden = video !== null;
    if (!video || video.videoWidth === 0) return;

    // Fit the whole camera frame (contain), mirrored like a mirror.
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const s = Math.min(cw / vw, ch / vh);
    const dw = vw * s;
    const dh = vh * s;
    const dx = (cw - dw) / 2;
    const dy = (ch - dh) / 2;
    if (video.readyState >= 2) {
      ctx.save();
      ctx.translate(dx + dw, dy);
      ctx.scale(-1, 1);
      ctx.drawImage(video, 0, 0, dw, dh);
      ctx.restore();
    }
    const X = (u: number): number => dx + u * dw;
    const Y = (v: number): number => dy + v * dh;
    const unit = Math.max(1, dh / 480);

    if (frame.reach) {
      const r = frame.reach;
      ctx.save();
      ctx.setLineDash([8 * unit, 6 * unit]);
      ctx.strokeStyle = 'rgba(232,237,247,0.55)';
      ctx.lineWidth = 1.5 * unit;
      ctx.strokeRect(X(r.u0), Y(r.v0), (r.u1 - r.u0) * dw, (r.v1 - r.v0) * dh);
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(232,237,247,0.7)';
      ctx.font = `${11 * unit}px ui-monospace, monospace`;
      ctx.fillText('your reach = full screen', X(r.u0) + 6 * unit, Y(r.v0) - 6 * unit);
      ctx.restore();
    }
    if (frame.trail && frame.trail.length > 1) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255,193,69,0.8)';
      ctx.lineWidth = 3 * unit;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      frame.trail.forEach((p, i) => (i === 0 ? ctx.moveTo(X(p.u), Y(p.v)) : ctx.lineTo(X(p.u), Y(p.v))));
      ctx.stroke();
      ctx.restore();
    }

    if (frame.body) this.drawBody(ctx, frame.body, X, Y, unit);
    if (frame.face) this.drawFace(ctx, frame.face, X, Y, unit);
    for (const hand of frame.hands) this.drawHand(ctx, hand, X, Y, unit);
  }

  private drawBody(ctx: CanvasRenderingContext2D, B: Float32Array, X: (u: number) => number, Y: (v: number) => number, unit: number): void {
    const seen = (i: number): boolean => (B[i * 4 + 3] ?? 0) > 0.5;
    const px = (i: number): number => X(1 - B[i * 4]!);
    const py = (i: number): number => Y(B[i * 4 + 1]!);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const limbs = (pairs: ReadonlyArray<readonly [number, number]>, color: string): void => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 5 * unit;
      ctx.beginPath();
      for (const [a, b] of pairs) {
        if (!seen(a) || !seen(b)) continue;
        ctx.moveTo(px(a), py(a));
        ctx.lineTo(px(b), py(b));
      }
      ctx.stroke();
    };
    // Your left side warm, your right side green, the centre line red.
    limbs(POSE_LIMBS.left, 'rgba(255,193,69,0.9)');
    limbs(POSE_LIMBS.right, 'rgba(61,220,151,0.9)');
    limbs(POSE_LIMBS.across, 'rgba(255,140,66,0.9)');
    const mid = (a: number, b: number): [number, number] | null => (seen(a) && seen(b) ? [(px(a) + px(b)) / 2, (py(a) + py(b)) / 2] : null);
    const shoulders = mid(POSE.LEFT_SHOULDER, POSE.RIGHT_SHOULDER);
    const hips = mid(POSE.LEFT_HIP, POSE.RIGHT_HIP);
    ctx.strokeStyle = 'rgba(255,93,115,0.9)';
    ctx.lineWidth = 5 * unit;
    ctx.beginPath();
    if (shoulders && seen(POSE.NOSE)) {
      ctx.moveTo(px(POSE.NOSE), py(POSE.NOSE));
      ctx.lineTo(shoulders[0], shoulders[1]);
    }
    if (shoulders && hips) {
      ctx.moveTo(shoulders[0], shoulders[1]);
      ctx.lineTo(hips[0], hips[1]);
    }
    ctx.stroke();
    // Joints (skip the face points; the face mesh covers those).
    for (let i = 11; i < 33; i++) {
      if (!seen(i)) continue;
      ctx.fillStyle = i % 2 === 1 ? '#ffc145' : '#3ddc97';
      ctx.beginPath();
      ctx.arc(px(i), py(i), 4.5 * unit, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawFace(ctx: CanvasRenderingContext2D, f: TrackingFace, X: (u: number) => number, Y: (v: number) => number, unit: number): void {
    const L = f.landmarks;
    const px = (i: number): number => X(1 - L[i * 3]!);
    const py = (i: number): number => Y(L[i * 3 + 1]!);
    ctx.save();
    ctx.fillStyle = 'rgba(232,237,247,0.35)';
    const r = 0.9 * unit;
    for (let i = 0; i < 468; i++) ctx.fillRect(px(i) - r / 2, py(i) - r / 2, r, r);
    const loop = (idx: readonly number[], color: string, width: number): void => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width * unit;
      ctx.beginPath();
      idx.forEach((i, k) => (k === 0 ? ctx.moveTo(px(i), py(i)) : ctx.lineTo(px(i), py(i))));
      ctx.closePath();
      ctx.stroke();
    };
    loop(FACE_OVAL, 'rgba(232,237,247,0.45)', 1.2);
    loop(LIPS, 'rgba(255,93,115,0.85)', 1.6);
    // Eyes: cyan open, red closed. Named from your point of view.
    loop(LEFT_EYE, f.leftClosed ? '#ff5d73' : '#46b1ff', 2);
    loop(RIGHT_EYE, f.rightClosed ? '#ff5d73' : '#46b1ff', 2);
    for (const eye of [FACE.LEFT_EYE, FACE.RIGHT_EYE]) {
      const c = eye.iris;
      if (L.length < (c + 2) * 3) continue;
      const rad = Math.hypot(px(c) - px(c + 1), py(c) - py(c + 1));
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5 * unit;
      ctx.beginPath();
      ctx.arc(px(c), py(c), Math.max(rad, 2 * unit), 0, Math.PI * 2);
      ctx.stroke();
    }
    // Head direction from the nose tip (yaw right / pitch up on screen).
    const nx = px(FACE.NOSE_TIP);
    const ny = py(FACE.NOSE_TIP);
    const len = 90 * unit;
    ctx.strokeStyle = '#ffc145';
    ctx.lineWidth = 2.5 * unit;
    ctx.beginPath();
    ctx.moveTo(nx, ny);
    ctx.lineTo(nx + Math.sin(f.yaw) * len, ny - Math.sin(f.pitch) * len);
    ctx.stroke();
    ctx.restore();
  }

  private drawHand(ctx: CanvasRenderingContext2D, hand: TrackingHand, X: (u: number) => number, Y: (v: number) => number, unit: number): void {
    const P = hand.points;
    const px = (i: number): number => X(P[i * 2]!);
    const py = (i: number): number => Y(P[i * 2 + 1]!);
    ctx.save();
    ctx.globalAlpha = Math.max(0.35, Math.min(1, hand.confidence + 0.2));
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(232,237,247,0.85)';
    ctx.lineWidth = 3 * unit;
    ctx.beginPath();
    for (const [a, b] of PALM) {
      ctx.moveTo(px(a), py(a));
      ctx.lineTo(px(b), py(b));
    }
    ctx.stroke();
    for (const f of FINGERS) {
      ctx.strokeStyle = f.color;
      ctx.lineWidth = 4 * unit;
      ctx.beginPath();
      f.chain.forEach((i, k) => (k === 0 ? ctx.moveTo(px(i), py(i)) : ctx.lineTo(px(i), py(i))));
      ctx.stroke();
      const tip = f.chain[f.chain.length - 1]!;
      ctx.fillStyle = f.color;
      ctx.beginPath();
      ctx.arc(px(tip), py(tip), 4.5 * unit, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < 21; i++) {
      ctx.beginPath();
      ctx.arc(px(i), py(i), 2.2 * unit, 0, Math.PI * 2);
      ctx.fill();
    }
    if (hand.pinching) {
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.5 * unit;
      ctx.beginPath();
      ctx.arc((px(4) + px(8)) / 2, (py(4) + py(8)) / 2, 14 * unit, 0, Math.PI * 2);
      ctx.stroke();
    }
    // Label above the hand.
    let top = Infinity;
    let cx = 0;
    for (let i = 0; i < 21; i++) {
      top = Math.min(top, py(i));
      cx += px(i) / 21;
    }
    const text = `${hand.side === 'left' ? 'LEFT' : 'RIGHT'} · ${hand.pose}`;
    ctx.font = `600 ${14 * unit}px system-ui, sans-serif`;
    const w = ctx.measureText(text).width + 16 * unit;
    const hgt = 24 * unit;
    const lx = cx - w / 2;
    const ly = Math.max(4 * unit, top - hgt - 10 * unit);
    ctx.globalAlpha = 1;
    ctx.fillStyle = 'rgba(5,7,11,0.78)';
    ctx.beginPath();
    ctx.roundRect(lx, ly, w, hgt, 12 * unit);
    ctx.fill();
    ctx.fillStyle = hand.side === 'left' ? '#9db9ff' : '#ffc6a8';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, lx + 8 * unit, ly + hgt / 2 + 0.5);
    ctx.restore();
  }

  // ---- checklist panel -----------------------------------------------------------

  private renderPanel(groups: TrackingGroup[], now: number): void {
    this.groupsEl.replaceChildren(
      ...groups.map((g) =>
        h(
          'section',
          { class: 'track__group' },
          h('h3', {}, g.title),
          ...g.rows.map((r) => (r.kind === 'value' ? this.valueRow(r) : this.eventRow(r, now))),
        ),
      ),
    );
  }

  private valueRow(r: Extract<TrackingRow, { kind: 'value' }>): HTMLElement {
    const row = h(
      'div',
      { class: 'track__row', 'data-state': r.state },
      h('span', { class: 'track__dot', style: `background:${STATE_COLORS[r.state]}` }),
      h('span', { class: 'track__label' }, r.label),
      h('span', { class: 'track__value' }, r.value),
    );
    if (r.meter) row.append(meter(r.meter, r.state));
    return row;
  }

  private eventRow(r: Extract<TrackingRow, { kind: 'event' }>, now: number): HTMLElement {
    const rec = this.events.get(r.key);
    const age = rec ? (now - rec.lastAt) / 1000 : Infinity;
    const state: RowState | 'fire' = !rec ? 'off' : age < 1.5 ? 'fire' : 'ok';
    const value = !rec ? 'not yet' : `×${rec.count} · ${age < 1 ? 'now' : age < 60 ? `${Math.round(age)} s ago` : `${Math.round(age / 60)} min ago`}${rec.detail ? ` · ${rec.detail}` : ''}`;
    return h(
      'div',
      { class: 'track__row track__row--event', 'data-state': state },
      h('span', { class: 'track__dot', style: `background:${STATE_COLORS[state]}` }),
      h('span', { class: 'track__label' }, r.label),
      h('span', { class: 'track__value' }, value),
      h('span', { class: 'track__how' }, r.how),
    );
  }
}

function meter(m: Meter, state: RowState): HTMLElement {
  const pos = (v: number): number => Math.min(100, Math.max(0, ((v - m.min) / (m.max - m.min)) * 100));
  return h(
    'div',
    { class: 'track__meter', 'aria-hidden': 'true' },
    h('div', { class: 'track__meter-fill', style: `width:${pos(m.value).toFixed(1)}%;background:${STATE_COLORS[state]}` }),
    ...(m.marks ?? []).map((v) => h('div', { class: 'track__meter-mark', style: `left:${pos(v).toFixed(1)}%` })),
  );
}
