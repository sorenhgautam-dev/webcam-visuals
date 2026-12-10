import workletUrl from './modal-processor.ts?worker&url';
import type { EngineEvent, InteractionState } from '../interaction/InteractionEngine';
import type { StrikeMessage } from './modal-processor';

// Procedural sound, off until the user turns it on (browsers require a user
// gesture to start audio anyway). Struck-metal events come from the modal
// resonator worklet; a low drone and an airy shimmer follow continuous input.
// Everything is synthesized: no samples, no network.

// D minor pentatonic over a few octaves keeps arbitrary strikes consonant.
const SCALE = [0, 3, 5, 7, 10];
const noteFreq = (degree: number, octave: number): number => {
  const n = ((degree % SCALE.length) + SCALE.length) % SCALE.length;
  const o = octave + Math.floor(degree / SCALE.length);
  return 146.83 * Math.pow(2, o + (SCALE[n] ?? 0) / 12);
};

const BELL = [1, 2.0, 2.4, 3.0, 4.2, 5.4];
const GLASS = [1, 2.32, 4.25, 6.63];

export class AudioEngine {
  ctx: AudioContext | null = null;
  enabled = false;
  error: string | null = null;
  private master: GainNode | null = null;
  private modal: AudioWorkletNode | null = null;
  private drone: { filter: BiquadFilterNode; gain: GainNode; oscs: OscillatorNode[] } | null = null;
  private shimmer: { filter: BiquadFilterNode; gain: GainNode } | null = null;
  private starting: Promise<void> | null = null;

  get running(): boolean {
    return this.ctx?.state === 'running' && this.enabled;
  }

  /** Must be called from a user gesture (click or key press). */
  async enable(): Promise<void> {
    this.enabled = true;
    if (!this.ctx) {
      this.starting ??= this.build();
      await this.starting;
    }
    if (!this.ctx || !this.master) return;
    await this.ctx.resume();
    this.master.gain.cancelScheduledValues(this.ctx.currentTime);
    this.master.gain.setTargetAtTime(0.8, this.ctx.currentTime, 0.15);
  }

  disable(): void {
    this.enabled = false;
    if (!this.ctx || !this.master) return;
    const ctx = this.ctx;
    this.master.gain.setTargetAtTime(0, ctx.currentTime, 0.08);
    // Suspend after the fade so a muted page costs no audio CPU.
    setTimeout(() => {
      if (!this.enabled) void ctx.suspend();
    }, 400);
  }

  async toggle(): Promise<boolean> {
    if (this.enabled) this.disable();
    else await this.enable();
    return this.enabled;
  }

  private async build(): Promise<void> {
    try {
      const ctx = new AudioContext({ latencyHint: 'interactive' });
      await ctx.audioWorklet.addModule(workletUrl);
      const master = ctx.createGain();
      master.gain.value = 0;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -18;
      comp.ratio.value = 4;
      comp.attack.value = 0.004;
      comp.release.value = 0.25;
      const reverb = ctx.createConvolver();
      reverb.buffer = this.impulse(ctx, 3.2, 2.6);
      const wet = ctx.createGain();
      wet.gain.value = 0.35;
      master.connect(comp);
      master.connect(reverb);
      reverb.connect(wet);
      wet.connect(comp);
      comp.connect(ctx.destination);

      const modal = new AudioWorkletNode(ctx, 'modal-resonator', { numberOfInputs: 0, outputChannelCount: [2] });
      const modalGain = ctx.createGain();
      modalGain.gain.value = 0.5;
      modal.connect(modalGain).connect(master);

      // Drone: two slightly detuned low oscillators through a resonant lowpass.
      const dFilter = ctx.createBiquadFilter();
      dFilter.type = 'lowpass';
      dFilter.frequency.value = 220;
      dFilter.Q.value = 6;
      const dGain = ctx.createGain();
      dGain.gain.value = 0;
      const oscs = [73.42, 73.42 * 1.006, 110.0].map((f, i) => {
        const o = ctx.createOscillator();
        o.type = i === 2 ? 'sine' : 'sawtooth';
        o.frequency.value = f;
        o.connect(dFilter);
        o.start();
        return o;
      });
      dFilter.connect(dGain).connect(master);

      // Shimmer: filtered noise that follows hand speed.
      const noise = ctx.createBufferSource();
      noise.buffer = this.noise(ctx, 2);
      noise.loop = true;
      const sFilter = ctx.createBiquadFilter();
      sFilter.type = 'bandpass';
      sFilter.frequency.value = 3000;
      sFilter.Q.value = 2.5;
      const sGain = ctx.createGain();
      sGain.gain.value = 0;
      noise.connect(sFilter).connect(sGain).connect(master);
      noise.start();

      this.ctx = ctx;
      this.master = master;
      this.modal = modal;
      this.drone = { filter: dFilter, gain: dGain, oscs };
      this.shimmer = { filter: sFilter, gain: sGain };
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
      this.enabled = false;
      throw err;
    }
  }

  private noise(ctx: AudioContext, seconds: number): AudioBuffer {
    const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  /** A synthetic room: exponentially decaying stereo noise. */
  private impulse(ctx: AudioContext, seconds: number, decay: number): AudioBuffer {
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
    return buf;
  }

  private strike(m: Omit<StrikeMessage, 'type'>): void {
    this.modal?.port.postMessage({ type: 'strike', ...m } satisfies StrikeMessage);
  }

  /** Translate this frame's interaction events into sound. */
  handle(events: readonly EngineEvent[]): void {
    if (!this.running) return;
    for (const e of events) {
      switch (e.type) {
        case 'pinch': {
          const degree = Math.round((e.pan + 1) * 3);
          this.strike({ freq: noteFreq(degree, 1), amp: 0.25 + 0.35 * e.strength, decay: e.fast ? 0.9 : 0.6, pan: e.pan, brightness: e.fast ? 0.9 : 0.5 });
          break;
        }
        case 'release':
          this.strike({ freq: noteFreq(0, 0), amp: 0.18, decay: 0.5, pan: 0, brightness: 0.25 });
          break;
        case 'impulse':
          this.strike({ freq: noteFreq(4, 1), amp: 0.3 * e.strength, decay: 0.7, pan: e.pan, brightness: 0.95 });
          break;
        case 'shockwave':
          this.strike({ freq: noteFreq(0, e.amplitude < 0 ? -1 : 0), amp: 0.45 * Math.min(1, Math.abs(e.amplitude)), decay: 2.8, pan: 0, brightness: 0.6, ratios: BELL });
          break;
        case 'material':
          [0, 2, 4].forEach((d, i) => setTimeout(() => this.strike({ freq: noteFreq(d + e.index, 1), amp: 0.22, decay: 1.8, pan: i - 1, brightness: 0.7, ratios: GLASS }), i * 70));
          break;
        case 'disintegrate':
          [6, 4, 2, 0, -2].forEach((d, i) => setTimeout(() => this.strike({ freq: noteFreq(d, 1), amp: 0.3, decay: 1.2, pan: Math.sin(i * 2), brightness: 0.85 }), i * 55));
          break;
        case 'reconstruct':
          [-2, 0, 2, 4, 7].forEach((d, i) => setTimeout(() => this.strike({ freq: noteFreq(d, 1), amp: 0.25, decay: 1.6, pan: Math.sin(i * 2), brightness: 0.6, ratios: BELL }), i * 90));
          break;
        case 'jaw-pulse':
          this.strike({ freq: noteFreq(0, -2), amp: 0.5 * e.strength, decay: 0.8, pan: 0, brightness: 0.2 });
          break;
        case 'tear':
          this.strike({ freq: noteFreq(7, 1), amp: 0.35, decay: 0.9, pan: e.pan, brightness: 1, ratios: GLASS });
          this.strike({ freq: noteFreq(2, 0), amp: 0.25, decay: 0.4, pan: e.pan, brightness: 0.8 });
          break;
        case 'merge':
          this.strike({ freq: noteFreq(Math.round((e.pan + 1) * 2), 0), amp: 0.22, decay: 1.4, pan: e.pan, brightness: 0.35, ratios: BELL });
          break;
        case 'blob-burst':
          this.strike({ freq: noteFreq(0, -2), amp: 0.6 * e.strength, decay: 1.6, pan: 0, brightness: 0.3 });
          [9, 7, 4, 2, 0].forEach((d, i) => setTimeout(() => this.strike({ freq: noteFreq(d, 1), amp: 0.24, decay: 1.0, pan: Math.sin(i * 2.4), brightness: 0.9, ratios: GLASS }), 30 + i * 40));
          break;
        case 'poke':
          // A small glassy tick, higher toward the right.
          this.strike({ freq: noteFreq(Math.round((e.pan + 1) * 2.5) + 2, 1), amp: 0.12 + 0.16 * e.strength, decay: 0.35, pan: e.pan, brightness: 0.85, ratios: GLASS });
          break;
        case 'pet':
          // Settling onto the hand: a soft rising pair. Leaving it: falling.
          (e.on ? [0, 4] : [4, 0]).forEach((d, i) => setTimeout(() => this.strike({ freq: noteFreq(d, 0), amp: 0.2, decay: 1.4, pan: e.pan, brightness: 0.35, ratios: BELL }), i * 110));
          break;
        case 'mood':
          this.strike({ freq: noteFreq(e.value > 0.5 ? 3 : 0, -1), amp: 0.35, decay: 3.5, pan: 0, brightness: 0.4, ratios: BELL });
          break;
        default:
          break;
      }
    }
  }

  /** Continuous mapping, called every frame. */
  update(s: InteractionState): void {
    if (!this.ctx || !this.running || !this.drone || !this.shimmer) return;
    const t = this.ctx.currentTime;
    const d = this.drone;
    d.gain.gain.setTargetAtTime(0.05 + 0.1 * s.gazeTone + 0.06 * s.energy, t, 0.2);
    d.filter.frequency.setTargetAtTime(160 + 900 * s.energy + 500 * s.gazeHold, t, 0.1);
    d.filter.Q.setTargetAtTime(4 + 8 * s.intensity, t, 0.2);
    const detune = Math.max(-300, Math.min(300, s.rollRate * 40));
    d.oscs.forEach((o, i) => o.detune.setTargetAtTime(i === 1 ? 10 + detune : detune * 0.5, t, 0.1));
    const sh = this.shimmer;
    sh.gain.gain.setTargetAtTime(0.06 * s.handActivity * (1 - s.dissolve * 0.5), t, 0.05);
    sh.filter.frequency.setTargetAtTime(1800 + 4000 * s.handActivity, t, 0.08);
  }

  dispose(): void {
    void this.ctx?.close();
    this.ctx = null;
  }
}
