// AudioWorklet processor: a bank of damped resonators (modal synthesis).
// Each "strike" excites a handful of inharmonic partials, which is what makes
// struck metal sound like metal. Runs on the audio thread; no samples, no assets.

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare const registerProcessor: (name: string, ctor: new () => AudioWorkletProcessor) => void;
declare const sampleRate: number;

export interface StrikeMessage {
  type: 'strike';
  freq: number;
  amp: number;
  /** Seconds for the fundamental to decay by 60 dB. */
  decay: number;
  /** -1 (left) .. 1 (right) */
  pan: number;
  /** 0..1: how much energy goes into upper partials. */
  brightness: number;
  /** Partial ratios; defaults to a free-free bar. */
  ratios?: number[];
}

const MAX_MODES = 128;
const BAR = [1, 2.756, 5.404, 8.933, 13.34];

class ModalProcessor extends AudioWorkletProcessor {
  private readonly c1 = new Float32Array(MAX_MODES);
  private readonly c2 = new Float32Array(MAX_MODES);
  private readonly y1 = new Float32Array(MAX_MODES);
  private readonly y2 = new Float32Array(MAX_MODES);
  private readonly gl = new Float32Array(MAX_MODES);
  private readonly gr = new Float32Array(MAX_MODES);
  private readonly active = new Uint8Array(MAX_MODES);
  private next = 0;

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<StrikeMessage>) => {
      if (e.data?.type === 'strike') this.strike(e.data);
    };
  }

  private strike(m: StrikeMessage): void {
    const ratios = m.ratios ?? BAR;
    const pan = Math.max(-1, Math.min(1, m.pan));
    const left = Math.cos(((pan + 1) * Math.PI) / 4);
    const right = Math.sin(((pan + 1) * Math.PI) / 4);
    ratios.forEach((ratio, k) => {
      const f = m.freq * ratio;
      if (f > sampleRate * 0.45) return;
      const i = this.next;
      this.next = (this.next + 1) % MAX_MODES;
      // Higher partials decay faster, like real metal.
      const t60 = Math.max(0.03, m.decay / (1 + k * 0.9));
      const r = Math.pow(0.001, 1 / (t60 * sampleRate));
      const w = (2 * Math.PI * f) / sampleRate;
      const a = (m.amp * Math.pow(m.brightness * 0.8 + 0.1, k)) / (1 + k * 0.3);
      this.c1[i] = 2 * r * Math.cos(w);
      this.c2[i] = r * r;
      // Start mid-swing so the strike has a clean attack without a click.
      this.y1[i] = a * Math.sin(w);
      this.y2[i] = 0;
      this.gl[i] = left;
      this.gr[i] = right;
      this.active[i] = 1;
    });
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    const L = out?.[0];
    const R = out?.[1] ?? L;
    if (!L || !R) return true;
    L.fill(0);
    if (R !== L) R.fill(0);
    const n = L.length;
    for (let i = 0; i < MAX_MODES; i++) {
      if (!this.active[i]) continue;
      const c1 = this.c1[i]!;
      const c2 = this.c2[i]!;
      const gl = this.gl[i]!;
      const gr = this.gr[i]!;
      let y1 = this.y1[i]!;
      let y2 = this.y2[i]!;
      for (let s = 0; s < n; s++) {
        const y = c1 * y1 - c2 * y2;
        y2 = y1;
        y1 = y;
        L[s]! += y * gl;
        if (R !== L) R[s]! += y * gr;
      }
      this.y1[i] = y1;
      this.y2[i] = y2;
      if (Math.abs(y1) + Math.abs(y2) < 1e-5) this.active[i] = 0;
    }
    return true;
  }
}

registerProcessor('modal-resonator', ModalProcessor);
