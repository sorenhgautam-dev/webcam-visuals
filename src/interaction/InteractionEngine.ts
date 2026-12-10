import { Vector2, Vector3, Vector4 } from 'three';
import type { BodyEvent } from '../simulation/BodySim';
import { config } from '../app/config';
import type { FaceEvent, FaceState } from '../input/face';
import type { GazeState } from '../input/gaze';
import type { HandEvent, HandState, Side } from '../input/hands';
import type { PointerSignal, PointerState } from '../input/pointer';
import type { TwoHandEvent, TwoHandState } from '../input/twoHands';
import { MaterialController } from '../rendering/materials';
import { approach, clamp, screenToWorld, worldToFluidUV, type ViewExtent } from './coords';

// The single shared interaction state. Every consumer (body simulation, shader,
// particles, fluid, audio, UI) reads this, so one gesture produces one
// coherent response across all of them.

export const ATTRACTOR_SLOTS = { left: 0, right: 1, gaze: 2, pointer: 3 } as const;
export const GRAB_SLOTS = { left: 0, right: 1, pointer: 2 } as const;
export const ATTRACTOR_COUNT = 4;
export const GRAB_COUNT = 3;
export const SHOCKWAVE_COUNT = 4;
export const SPLAT_COUNT = 4;
/** Fingertips that can poke the surface: left hand 0-4, right hand 5-9, thumb first. */
export const POKER_COUNT = 10;

export interface Attractor {
  pos: Vector3;
  /** Positive pulls, negative pushes. */
  strength: number;
  radius: number;
  /** Rotational component around the view axis, -1..1. */
  swirl: number;
}

export interface Grab {
  active: boolean;
  /** Point on the body where the grab started. */
  anchor: Vector3;
  /** Where that point is being pulled to. */
  target: Vector3;
  handStart: Vector3;
  /** Where the hand (or pointer) is now, in world space. */
  hand: Vector3;
  /**
   * Target minus hand. Starts as anchor minus the starting hand position (the
   * grab moves with the hand's travel) and shrinks to zero once the hand is off
   * the body, so the grabbed surface is drawn out to the fingers themselves.
   */
  offset: Vector3;
  strength: number;
  /** Increments on each new grab so the simulation can recompute weights. */
  id: number;
}

export interface Shockwave {
  origin: Vector3;
  /** Start time in engine seconds. */
  start: number;
  /** Positive = outward ripple, negative = inward compression. */
  amplitude: number;
}

export interface Splat {
  u: number;
  v: number;
  radius: number;
  /** Force in fluid uv units per second. */
  fx: number;
  fy: number;
  /** Radial force: positive pushes outward, negative pulls inward. */
  radial: number;
}

export interface Impulse {
  pos: Vector3;
  dir: Vector3;
  strength: number;
  radius: number;
}

export type EngineEvent =
  | { type: 'shockwave'; amplitude: number; origin: Vector3 }
  | { type: 'pinch'; side: Side | 'pointer'; strength: number; fast: boolean; pan: number }
  | { type: 'release'; side: Side | 'pointer' }
  | { type: 'impulse'; strength: number; pan: number }
  | { type: 'blink' }
  | { type: 'material'; index: number; name: string }
  | { type: 'disintegrate' }
  | { type: 'reconstruct' }
  | { type: 'mood'; value: number }
  | { type: 'jaw-pulse'; strength: number }
  | { type: 'tear'; pan: number }
  | { type: 'merge'; pan: number }
  | { type: 'blob-burst'; strength: number }
  | { type: 'poke'; strength: number; pan: number }
  | { type: 'pet'; on: boolean; pan: number };

export interface InteractionState {
  /** Engine time in seconds. */
  time: number;
  attractors: Attractor[];
  grabs: Grab[];
  shockwaves: Shockwave[];
  splats: Splat[];
  splatCount: number;
  impulses: Impulse[];
  expansion: number;
  twist: number;
  shear: number;
  /** 0..1, driven by jaw opening and energy pulses. */
  energy: number;
  /** 0..1, driven by eyebrows; scales secondary effects. */
  intensity: number;
  /** 0..1 localized formation where the gaze is held. */
  gazeHold: number;
  gazePoint: Vector3;
  envYaw: number;
  envPitch: number;
  envRoll: number;
  verticalBias: number;
  cameraOffset: Vector2;
  /** 0 intact .. 1 fully fragmented. */
  dissolve: number;
  /** 0 studio lighting .. 1 nocturne. */
  mood: number;
  /** One-frame particle burst strength. */
  burst: number;
  /** One-frame fist burst: the body flies apart into droplets. */
  blobBurst: number;
  /** Half extents of the visible area at the body's depth; droplets bounce off it. */
  bounds: Vector2;
  /** 0..1 overall hand motion, for audio. */
  handActivity: number;
  /** 0..1 gaze attraction strength, for audio. */
  gazeTone: number;
  /** Wrist roll rate, for audio resonance movement. */
  rollRate: number;
  /** Fingertips as (x, y, z, weight); weight 0 = not poking. See POKER_COUNT. */
  pokers: Vector4[];
  /** The body's center, written back by the body simulation each step. */
  bodyCenter: Vector3;
  /** 0..1: an open hand held still has called the body over, and it follows petPos. */
  pet: number;
  petPos: Vector3;
}

export interface EngineInputs {
  left: HandState;
  right: HandState;
  two: TwoHandState;
  face: FaceState;
  gaze: GazeState;
  pointer: PointerState;
  /** True when the pointer should drive the scene (no camera, or the mouse moved recently). */
  pointerEnabled: boolean;
  view: ViewExtent;
  handEvents: readonly HandEvent[];
  twoEvents: readonly TwoHandEvent[];
  faceEvents: readonly FaceEvent[];
  pointerSignals: readonly PointerSignal[];
}

const R = config.sim.bodyRadius;
const H = config.sim.fluidHalfSize;
const v3 = (): Vector3 => new Vector3();

export class InteractionEngine {
  readonly materials = new MaterialController();
  readonly state: InteractionState;
  readonly events: EngineEvent[] = [];
  private dissolveTarget = 1;
  private dissolveRate = 0.5;
  private moodTarget = 0;
  private energyPulse = 0;
  private nextShock = 0;
  private lastBurstAt = -Infinity;
  private lastBlinkAt = -Infinity;
  private lastMergeWaveAt = Number.NEGATIVE_INFINITY;
  private reconstructAt = Infinity;
  private singleTwist = 0;
  private lastPokeWaveAt = Number.NEGATIVE_INFINITY;
  /** Engine time each hand became calm and open (pet mode), or -1. */
  private readonly calmSince: Record<Side, number> = { left: -1, right: -1 };
  private petting: Side | null = null;
  /** Per hand, 0..1 progress toward pet mode while it is held open and still (for the hand cursor). */
  readonly petCharge: Record<Side, number> = { left: 0, right: 0 };
  private pointerPrev = { u: 0.5, v: 0.5, t: 0 };
  private readonly tmp = v3();
  private readonly tmp2 = v3();

  constructor() {
    this.state = {
      time: 0,
      attractors: Array.from({ length: ATTRACTOR_COUNT }, () => ({ pos: v3(), strength: 0, radius: 1.6, swirl: 0 })),
      grabs: Array.from({ length: GRAB_COUNT }, () => ({ active: false, anchor: v3(), target: v3(), handStart: v3(), hand: v3(), offset: v3(), strength: 0, id: 0 })),
      shockwaves: Array.from({ length: SHOCKWAVE_COUNT }, () => ({ origin: v3(), start: -100, amplitude: 0 })),
      splats: Array.from({ length: SPLAT_COUNT }, () => ({ u: 0, v: 0, radius: 0.004, fx: 0, fy: 0, radial: 0 })),
      splatCount: 0,
      impulses: [],
      expansion: 0,
      twist: 0,
      shear: 0,
      energy: 0,
      intensity: 0.5,
      gazeHold: 0,
      gazePoint: v3(),
      envYaw: 0,
      envPitch: 0,
      envRoll: 0,
      verticalBias: 0,
      cameraOffset: new Vector2(),
      dissolve: 1,
      mood: 0,
      burst: 0,
      blobBurst: 0,
      bounds: new Vector2(4, 2.4),
      handActivity: 0,
      gazeTone: 0,
      rollRate: 0,
      pokers: Array.from({ length: POKER_COUNT }, () => new Vector4(0, 0, 0, 0)),
      bodyCenter: v3(),
      pet: 0,
      petPos: v3(),
    };
  }

  /** Start the awakening: fragments converge into the organism. */
  awaken(): void {
    this.dissolveTarget = 0;
    this.dissolveRate = 0.55;
  }

  get disintegrated(): boolean {
    return this.dissolveTarget > 0.5;
  }

  update(dt: number, nowMs: number, inp: EngineInputs): void {
    const s = this.state;
    this.events.length = 0;
    s.impulses.length = 0;
    s.splatCount = 0;
    s.burst = 0;
    s.blobBurst = 0;
    s.time += dt;
    s.bounds.set(inp.view.halfWidth, inp.view.halfHeight);

    this.processHandEvents(inp);
    this.processTwoHandEvents(inp);
    this.processFaceEvents(inp);
    this.processPointerSignals(inp);

    this.updateHands(dt, inp);
    this.updatePointer(dt, nowMs, inp);
    this.updateGaze(dt, inp);
    this.updateGlobal(dt, inp);
    this.materials.update(dt);
  }

  // ---- events -------------------------------------------------------------

  private processHandEvents(inp: EngineInputs): void {
    for (const e of inp.handEvents) {
      const hand = e.side === 'left' ? inp.left : inp.right;
      const slot = GRAB_SLOTS[e.side];
      if (e.type === 'pinch-start') {
        this.beginGrab(slot, hand.pinchWorld);
        const pan = clamp(hand.world.x / inp.view.halfWidth, -1, 1);
        this.events.push({ type: 'pinch', side: e.side, strength: e.strength, fast: e.fast, pan });
        if (e.fast) {
          const g = this.state.grabs[slot]!;
          this.addImpulse(g.anchor, this.tmp.copy(g.anchor).normalize(), 0.9 * e.strength, 0.9);
          this.addSplat(g.anchor.x, g.anchor.y, 0, 0, 1.6 * e.strength, 0.006);
          this.events.push({ type: 'impulse', strength: e.strength, pan });
        }
      } else if (e.type === 'pinch-end' || e.type === 'lost') {
        this.endGrab(slot, e.side);
      } else if (e.type === 'push') {
        // A forward palm thrust shoves the nearest surface away from the camera.
        const dir = this.tmp.set(hand.world.x * 0.3, hand.world.y * 0.3, -1).normalize();
        this.addImpulse(this.surfacePoint(hand.world, this.tmp2), dir, 1.2 * e.strength, 1.1);
        this.addSplat(hand.world.x, hand.world.y, 0, 0, 2.2 * e.strength, 0.01);
        this.events.push({ type: 'impulse', strength: e.strength, pan: clamp(hand.world.x / inp.view.halfWidth, -1, 1) });
      } else if (e.type === 'flick') {
        this.state.burst = Math.max(this.state.burst, 0.25 * e.strength);
      } else if (e.type === 'fist') {
        // Closing the hand releases whatever it held, then blows the body apart.
        this.endGrab(slot, e.side);
        this.burstBlob(e.strength);
      }
    }
  }

  private processTwoHandEvents(inp: EngineInputs): void {
    for (const e of inp.twoEvents) {
      if (e.type === 'clap') {
        this.addShockwave(e.position.clone().setZ(0.4), -0.9 * e.strength);
        this.addSplat(e.position.x, e.position.y, 0, 0, -2.5 * e.strength, 0.02);
        this.events.push({ type: 'impulse', strength: e.strength, pan: 0 });
        if (this.disintegrated) this.reconstruct();
      } else {
        this.lastBurstAt = this.state.time;
        this.state.burst = Math.max(this.state.burst, 0.5 * e.strength);
        if (this.state.time - this.lastBlinkAt < 1.2) this.disintegrate();
      }
    }
  }

  private processFaceEvents(inp: EngineInputs): void {
    for (const e of inp.faceEvents) {
      switch (e.type) {
        case 'blink': {
          this.lastBlinkAt = this.state.time;
          this.addShockwave(this.blinkOrigin(inp), 1);
          this.events.push({ type: 'blink' });
          const strongPose = inp.two.active && inp.two.expansion > 0.9;
          if (this.state.time - this.lastBurstAt < 1.2 || strongPose) this.disintegrate();
          break;
        }
        case 'double-blink':
          this.materials.next();
          this.events.push({ type: 'material', index: this.materials.index, name: this.materials.name });
          break;
        case 'long-blink':
          if (this.disintegrated) this.reconstruct();
          else this.toggleMood();
          break;
        case 'wink': {
          const origin = this.tmp.set(e.side === 'left' ? -R : R, 0.2, 0.6);
          this.addShockwave(origin, 0.45);
          break;
        }
        case 'jaw-pulse':
          this.energyPulse = 1;
          this.addShockwave(this.tmp.set(0, -0.3, R), 0.35 + 0.4 * e.strength);
          this.events.push({ type: 'jaw-pulse', strength: e.strength });
          break;
        default:
          break;
      }
    }
  }

  private processPointerSignals(inp: EngineInputs): void {
    if (!inp.pointerEnabled) return;
    for (const e of inp.pointerSignals) {
      const p = screenToWorld(inp.pointer.u, inp.pointer.v, 0.4, inp.view, this.tmp);
      if (e.type === 'grab-start') {
        this.beginGrab(GRAB_SLOTS.pointer, p);
        this.events.push({ type: 'pinch', side: 'pointer', strength: 0.6, fast: false, pan: clamp(p.x / inp.view.halfWidth, -1, 1) });
      } else if (e.type === 'grab-end') {
        this.endGrab(GRAB_SLOTS.pointer, 'pointer');
      } else {
        this.triggerShockwave(p);
      }
    }
  }

  // ---- continuous ---------------------------------------------------------

  private updateHands(dt: number, inp: EngineInputs): void {
    const s = this.state;
    let activity = 0;
    let rollRate = 0;
    for (const hand of [inp.left, inp.right]) {
      const a = s.attractors[ATTRACTOR_SLOTS[hand.side]]!;
      const g = s.grabs[GRAB_SLOTS[hand.side]]!;
      const conf = hand.confidence;
      if (conf > 0) {
        a.pos.copy(hand.pinching ? hand.pinchWorld : hand.world);
        a.swirl = clamp(hand.rollVelocity * 0.12, -1, 1);
      }
      const petting = this.petting === hand.side ? s.pet : 0;
      // Holding from off the body (magnet pull), the pull reaches for the
      // fingers: tendrils stream out and the body leans over. Holding on the
      // body, it stays weak so the grab alone shapes the stretch.
      const magnet = g.active && Math.hypot(hand.pinchWorld.x - s.bodyCenter.x, hand.pinchWorld.y - s.bodyCenter.y) > R;
      a.radius = 1.7 + 0.6 * petting + (magnet ? 0.6 : 0);
      a.strength = approach(a.strength, conf * (hand.pinching ? (magnet ? 1.1 : 0.25) : 1 + 0.5 * petting), 10, dt);
      if (g.active) {
        this.steerGrab(g, hand.pinchWorld, dt);
        g.strength = conf;
      }
      // Fingertips poke the surface, unless this hand is holding something or
      // the body is riding on it.
      const base = hand.side === 'left' ? 0 : 5;
      const poking = hand.present && conf > 0.3 && !hand.pinching && !g.active && this.petting !== hand.side;
      hand.tips.forEach((tip, k) => {
        const p = s.pokers[base + k]!;
        if (poking) p.set(tip.x, tip.y, tip.z, conf * (k === 1 ? 1 : 0.6));
        else p.w = 0;
      });
      this.updatePet(hand, dt);
      if (hand.present && conf > 0.2) {
        activity = Math.max(activity, clamp(hand.speed / 4, 0, 1) * conf);
        rollRate += hand.rollVelocity * conf;
        // 1.3: hand velocity now reads the true speed; it used to read about
        // 1.45x high, and this keeps the fluid's push the same as before.
        const f = (1 / (2 * H)) * 1.3;
        this.addSplat(hand.world.x, hand.world.y, hand.velocity.x * f, hand.velocity.y * f, 0, 0.0045);
      }
    }
    s.pet = approach(s.pet, this.petting ? 1 : 0, this.petting ? 2.5 : 1.8, dt);
    s.handActivity = approach(s.handActivity, activity, 8, dt);
    s.rollRate = approach(s.rollRate, rollRate, 6, dt);
    // A single rotating wrist leaves a little twist behind that relaxes slowly.
    this.singleTwist = clamp(this.singleTwist + rollRate * dt * 0.25, -1.2, 1.2) * Math.exp(-dt * 0.6);
  }

  private updatePointer(dt: number, nowMs: number, inp: EngineInputs): void {
    const s = this.state;
    const a = s.attractors[ATTRACTOR_SLOTS.pointer]!;
    const g = s.grabs[GRAB_SLOTS.pointer]!;
    const P = inp.pointer;
    const on = inp.pointerEnabled && P.active;
    if (on) screenToWorld(P.u, P.v, 0.4, inp.view, a.pos);
    a.radius = 1.7;
    a.swirl = 0;
    a.strength = approach(a.strength, on ? (P.down ? 0.25 : 0.9) : 0, 8, dt);
    if (g.active) {
      if (!on) this.endGrab(GRAB_SLOTS.pointer, 'pointer');
      else {
        this.steerGrab(g, a.pos, dt);
        g.strength = 1;
      }
    }
    if (on) {
      const dts = Math.max((nowMs - this.pointerPrev.t) / 1000, 1e-3);
      const du = (P.u - this.pointerPrev.u) / dts;
      const dv = (P.v - this.pointerPrev.v) / dts;
      const vx = du * 2 * inp.view.halfWidth;
      const vy = -dv * 2 * inp.view.halfHeight;
      const f = 1 / (2 * H);
      if (Math.abs(vx) + Math.abs(vy) > 0.05) this.addSplat(a.pos.x, a.pos.y, vx * f * 0.8, vy * f * 0.8, 0, 0.0045);
      s.handActivity = Math.max(s.handActivity, clamp(Math.hypot(vx, vy) / 6, 0, 1));
    }
    this.pointerPrev = { u: P.u, v: P.v, t: nowMs };
    // The wheel sets expansion directly; let it relax slowly when idle.
    if (!P.down) P.expansion *= Math.exp(-dt * 0.15);
  }

  private updateGaze(dt: number, inp: EngineInputs): void {
    const s = this.state;
    const a = s.attractors[ATTRACTOR_SLOTS.gaze]!;
    const G = inp.gaze;
    let strength = 0;
    let hold = 0;
    if (G.valid && G.confidence > config.gaze.minConfidence) {
      screenToWorld(G.u, G.v, 0.6, inp.view, this.tmp);
      // Only attract when the gaze lands on or near the organism.
      const near = clamp(1 - (Math.hypot(this.tmp.x, this.tmp.y) - R * 1.2) / (R * 1.2), 0, 1);
      strength = G.confidence * 0.6 * near;
      hold = G.holdness * near * G.confidence;
      a.pos.lerp(this.tmp, 1 - Math.exp(-dt * 6));
      s.gazePoint.copy(a.pos);
    }
    a.radius = 2.0;
    a.swirl = 0;
    a.strength = approach(a.strength, strength, 3, dt);
    s.gazeHold = approach(s.gazeHold, hold, hold > s.gazeHold ? 1.5 : 3, dt);
    s.gazeTone = approach(s.gazeTone, strength + hold * 0.5, 2, dt);
    if (s.gazeHold > 0.3) this.addSplat(s.gazePoint.x, s.gazePoint.y, 0, 0, -0.25 * s.gazeHold, 0.012);
  }

  private updateGlobal(dt: number, inp: EngineInputs): void {
    const s = this.state;
    const F = inp.face;
    const two = inp.two;
    const expTarget = two.active ? two.expansion : inp.pointerEnabled ? inp.pointer.expansion : 0;
    s.expansion = approach(s.expansion, expTarget, 4, dt);
    const twistTarget = (two.active ? two.twist * 0.9 : this.singleTwist) + F.roll * 0.5;
    s.twist = approach(s.twist, clamp(twistTarget, -2.5, 2.5), 4, dt);
    s.shear = approach(s.shear, two.active ? two.shear : 0, two.active ? 6 : 1.5, dt);

    this.energyPulse *= Math.exp(-dt * 1.5);
    const faceOn = F.present ? F.confidence : 0;
    s.energy = approach(s.energy, clamp(Math.max(F.jaw * 1.2 * faceOn, this.energyPulse), 0, 1), 6, dt);
    s.intensity = approach(s.intensity, F.present ? clamp(0.5 + F.brow * 0.6, 0.15, 1) : 0.5, 3, dt);

    s.envYaw = approach(s.envYaw, F.yaw * 0.9 * faceOn, 3, dt);
    s.envPitch = approach(s.envPitch, F.pitch * 0.5 * faceOn, 3, dt);
    s.envRoll = approach(s.envRoll, F.roll * 0.6 * faceOn, 3, dt);
    s.verticalBias = approach(s.verticalBias, clamp(F.pitch * 0.8, -0.5, 0.5) * faceOn, 2.5, dt);
    s.cameraOffset.x = approach(s.cameraOffset.x, clamp(F.yaw * 0.35, -0.25, 0.25) * faceOn, 2.5, dt);
    s.cameraOffset.y = approach(s.cameraOffset.y, clamp(F.pitch * 0.25, -0.18, 0.18) * faceOn, 2.5, dt);

    if (this.disintegrated && s.time >= this.reconstructAt) this.reconstruct();
    s.dissolve = approach(s.dissolve, this.dissolveTarget, this.dissolveRate, dt);
    s.mood = approach(s.mood, this.moodTarget, 1.2, dt);
  }

  // ---- actions (also used by the keyboard and UI) ---------------------------

  triggerShockwave(origin?: Vector3): void {
    this.addShockwave(origin ? this.surfacePoint(origin, this.tmp2) : this.tmp.set(0, 0, R), 1);
    this.events.push({ type: 'blink' });
  }

  nextMaterial(): void {
    this.materials.next();
    this.events.push({ type: 'material', index: this.materials.index, name: this.materials.name });
  }

  disintegrate(): void {
    if (this.disintegrated) return;
    this.dissolveTarget = 1;
    this.dissolveRate = 3;
    this.state.burst = 1;
    this.reconstructAt = this.state.time + 7;
    this.addSplat(0, 0, 0, 0, 4, 0.05);
    this.events.push({ type: 'disintegrate' });
  }

  reconstruct(): void {
    if (!this.disintegrated) return;
    this.dissolveTarget = 0;
    this.dissolveRate = 0.9;
    this.reconstructAt = Infinity;
    this.addSplat(0, 0, 0, 0, -2, 0.05);
    this.events.push({ type: 'reconstruct' });
  }

  /** Blow the body apart into droplets; they drift back and merge (BodySim). */
  burstBlob(strength = 1): void {
    if (this.disintegrated) return;
    const s = this.state;
    s.blobBurst = Math.max(s.blobBurst, strength);
    s.burst = Math.max(s.burst, 0.8 * strength);
    this.addShockwave(this.tmp.set(0, 0, R), 1.3 * strength);
    this.addSplat(0, 0, 0, 0, 5 * strength, 0.04);
    this.events.push({ type: 'blob-burst', strength });
  }

  /** React to the body simulation tearing or merging a droplet. */
  handleBodyEvents(events: readonly BodyEvent[], view: ViewExtent): void {
    for (const e of events) {
      const pan = clamp(e.pos.x / view.halfWidth, -1, 1);
      if (e.type === 'tear') {
        this.addShockwave(e.pos, 0.6);
        this.addSplat(e.pos.x, e.pos.y, 0, 0, 1.8, 0.008);
        this.state.burst = Math.max(this.state.burst, 0.2);
        this.events.push({ type: 'tear', pan });
      } else if (e.type === 'poke') {
        // A ripple where the finger went in. Rate-limited: every live ripple
        // costs every pixel, and a hand can poke with five fingers at once.
        if (this.state.time - this.lastPokeWaveAt > config.play.pokeRippleGap) {
          this.lastPokeWaveAt = this.state.time;
          this.addShockwave(e.pos, 0.3 * e.strength);
        }
        this.addSplat(e.pos.x, e.pos.y, 0, 0, 0.9 * e.strength, 0.006);
        this.events.push({ type: 'poke', strength: e.strength, pan });
      } else {
        // One ripple per merge would fill every shockwave slot while a burst
        // reassembles, and each active ripple costs every pixel on every
        // raymarch step; a lone droplet still gets its ripple.
        if (this.state.time - this.lastMergeWaveAt > 0.6) {
          this.lastMergeWaveAt = this.state.time;
          this.addShockwave(e.pos, 0.35);
        }
        this.addSplat(e.pos.x, e.pos.y, 0, 0, -1.2, 0.008);
        this.events.push({ type: 'merge', pan });
      }
    }
  }

  toggleDisintegrate(): void {
    if (this.disintegrated) this.reconstruct();
    else this.disintegrate();
  }

  toggleMood(): void {
    this.moodTarget = this.moodTarget > 0.5 ? 0 : 1;
    this.events.push({ type: 'mood', value: this.moodTarget });
  }

  /** The hand the body is following in pet mode, if any. */
  get pettingSide(): Side | null {
    return this.petting;
  }

  reset(): void {
    const s = this.state;
    for (const g of s.grabs) g.active = false;
    this.petting = null;
    s.pet = 0;
    for (const w of s.shockwaves) w.amplitude = 0;
    s.expansion = 0;
    s.twist = 0;
    s.shear = 0;
    this.singleTwist = 0;
    this.moodTarget = 0;
    this.dissolveTarget = 0;
    this.reconstructAt = Infinity;
  }

  // ---- helpers --------------------------------------------------------------

  private beginGrab(slot: number, handPos: Vector3): void {
    const g = this.state.grabs[slot];
    if (!g) return;
    g.active = true;
    g.id += 1;
    g.handStart.copy(handPos);
    g.hand.copy(handPos);
    this.surfacePoint(handPos, g.anchor);
    g.target.copy(g.anchor);
    g.offset.copy(g.anchor).sub(handPos);
    g.strength = 1;
  }

  /**
   * Follow the hand with a grab. Over the body it moves with the hand's
   * travel; once the hand is off the body the offset melts away, so the
   * surface stretches out toward the fingers. How far it reaches is capped
   * short of a tear, plus however far the hand has pulled away from the body
   * since the pinch: a pinch from across the screen draws a stream out, and
   * pulling back is what rips the droplet off.
   */
  private steerGrab(g: Grab, handPos: Vector3, dt: number): void {
    const P = config.play;
    const c = this.state.bodyCenter;
    g.hand.copy(handPos);
    const r = Math.hypot(handPos.x - c.x, handPos.y - c.y);
    if (r > R) {
      const k = Math.exp(-P.magnetRate * dt);
      g.offset.x *= k;
      g.offset.y *= k;
    }
    const pulled = Math.max(0, r - Math.hypot(g.handStart.x - c.x, g.handStart.y - c.y));
    const cap = P.magnetReach * config.body.tearDistance + 1.5 * pulled;
    const d = this.tmp.copy(handPos).add(g.offset).sub(g.anchor);
    if (d.length() > cap) d.setLength(cap);
    g.target.copy(g.anchor).add(d);
  }

  /**
   * Pet mode: an open hand held still calls the body over, and it follows the
   * palm until the hand closes, pinches, leaves, or flicks it away.
   */
  private updatePet(hand: HandState, dt: number): void {
    const P = config.play;
    const s = this.state;
    const side = hand.side;
    const calm = hand.present && hand.confidence > 0.5 && hand.openness > P.petOpenness && !hand.pinching && hand.speed < P.petStillSpeed;
    if (!calm) this.calmSince[side] = -1;
    else if (this.calmSince[side] < 0) this.calmSince[side] = s.time;
    const pan = clamp(hand.world.x / Math.max(s.bounds.x, 1), -1, 1);
    this.petCharge[side] = calm && this.petting === null ? clamp((s.time - this.calmSince[side]) / P.petHoldSeconds, 0, 1) : 0;
    if (this.petting === null && calm && s.time - this.calmSince[side] >= P.petHoldSeconds) {
      this.petting = side;
      this.events.push({ type: 'pet', on: true, pan });
    }
    if (this.petting !== side) return;
    const keep = hand.present && hand.confidence > 0.3 && hand.openness > 0.4 && !hand.pinching && hand.speed < P.petLetGoSpeed;
    if (!keep) {
      this.petting = null;
      this.calmSince[side] = -1;
      // A flick throws it off the hand.
      if (hand.speed >= P.petLetGoSpeed) this.addImpulse(s.bodyCenter, this.tmp.copy(hand.velocity).setZ(0).normalize(), 1.6, 2.5);
      this.events.push({ type: 'pet', on: false, pan });
      return;
    }
    s.petPos.x = approach(s.petPos.x, hand.world.x, 10, dt);
    s.petPos.y = approach(s.petPos.y, hand.world.y, 10, dt);
  }

  private endGrab(slot: number, side: Side | 'pointer'): void {
    const g = this.state.grabs[slot];
    if (!g?.active) return;
    g.active = false;
    this.events.push({ type: 'release', side });
  }

  /** Approximate point on the organism's surface facing p. */
  private surfacePoint(p: Vector3, out: Vector3): Vector3 {
    const c = this.state.bodyCenter;
    out.copy(p).sub(c);
    if (out.lengthSq() < 1e-6) out.set(0, 0, 1);
    return out.normalize().multiplyScalar(R * 0.95).add(c);
  }

  private blinkOrigin(inp: EngineInputs): Vector3 {
    const G = inp.gaze;
    if (G.valid && G.confidence > config.gaze.minConfidence) {
      return this.surfacePoint(screenToWorld(G.u, G.v, R, inp.view, this.tmp), this.tmp2);
    }
    return this.tmp2.set(0, 0, R);
  }

  private addShockwave(origin: Vector3, amplitude: number): void {
    const w = this.state.shockwaves[this.nextShock]!;
    w.origin.copy(origin);
    w.start = this.state.time;
    w.amplitude = amplitude;
    this.nextShock = (this.nextShock + 1) % SHOCKWAVE_COUNT;
    this.addSplat(origin.x, origin.y, 0, 0, 1.4 * amplitude, 0.01);
    this.events.push({ type: 'shockwave', amplitude, origin: origin.clone() });
  }

  private addImpulse(pos: Vector3, dir: Vector3, strength: number, radius: number): void {
    this.state.impulses.push({ pos: pos.clone(), dir: dir.clone(), strength, radius });
  }

  private addSplat(x: number, y: number, fx: number, fy: number, radial: number, radius: number): void {
    const s = this.state;
    if (s.splatCount >= SPLAT_COUNT) return;
    const sp = s.splats[s.splatCount]!;
    const uv = worldToFluidUV(x, y, H);
    sp.u = uv.u;
    sp.v = uv.v;
    sp.fx = fx;
    sp.fy = fy;
    sp.radial = radial;
    sp.radius = radius;
    s.splatCount += 1;
  }
}
