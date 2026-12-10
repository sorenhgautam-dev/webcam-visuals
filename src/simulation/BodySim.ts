import { Vector3, Vector4 } from 'three';
import { config } from '../app/config';
import type { InteractionState } from '../interaction/InteractionEngine';
import { GRAB_COUNT, POKER_COUNT } from '../interaction/InteractionEngine';
import { approach } from '../interaction/coords';

// The organism's skeleton: a handful of lobes on springs plus tendrils
// simulated as point chains. It runs on the CPU deliberately. There are only
// 8 lobes and 20 tendril points, uploaded as uniforms per frame, so the GPU
// work stays in the per-pixel surface (raymarched SDF), the fluid field and
// the particles, and nothing is ever read back from the GPU.
//
// Segmentation: any outer lobe can come off as a separate droplet. A grab that
// pulls a lobe past the tear distance tears it off and carries it; released,
// it floats with the throw, drifts home and merges back. A fist burst sends
// every outer lobe flying the same way. The shader blends attached lobes with a
// wide smooth-min and detached ones with a narrow one, easing between the two
// so necks thin, snap and re-form instead of popping.
//
// Integration: semi-implicit Euler at a fixed 120 Hz substep for the lobes;
// position-based dynamics (integrate, project length constraints, recompute
// velocity) for the tendrils.

export const LOBE_COUNT = 8;
export const TENDRIL_COUNT = 4;
export const TENDRIL_POINTS = 5;
export const CAPSULE_COUNT = TENDRIL_COUNT * (TENDRIL_POINTS - 1);
/** Render cull spheres: one per lobe, then one per tendril. */
export const CULL_COUNT = LOBE_COUNT + TENDRIL_COUNT;

/** Smooth-min blend radius for attached lobes and for fully separated droplets. */
export const BLEND_MERGED = 0.42;
export const BLEND_SPLIT = 0.045;

export interface Lobe {
  rest: Vector3;
  dist: number;
  radius: number;
  pos: Vector3;
  vel: Vector3;
  phase: number;
  /** Per-grab influence weights, computed when each grab starts. */
  grabW: number[];
  /** Torn off as a separate droplet. */
  detached: boolean;
  /** 0 merged .. 1 separate; eases so necks thin and re-form smoothly. */
  detach: number;
  /** Grab slot carrying this droplet, or -1. */
  heldBy: number;
  /** The droplet's position minus the hand's movement since the grab started. */
  holdOrigin: Vector3;
  /** Engine-time seconds when it was last let go, and when it starts drifting home. */
  freeSince: number;
  homeAt: number;
  /** This lobe's place in the body, updated every substep. */
  home: Vector3;
}

export type BodyEvent =
  | { type: 'tear' | 'merge'; pos: Vector3 }
  /** A fingertip went into the surface; strength 0.4..1 from how fast it moved. */
  | { type: 'poke'; pos: Vector3; strength: number };

interface Tendril {
  anchor: number;
  pts: Vector3[];
  vel: Vector3[];
  seg: number;
  r0: number;
  r1: number;
  phase: number;
}

const K_SPRING = 26;
const DAMP = 7;
const K_ATTRACT = 9;
const K_GRAB = 42;
const K_HOLD = 70;
const DAMP_HOLD = 11;
const DRAG = 1.4;
const K_HOME = 9;
const MAX_SPEED = 14;
const MAX_RADIUS = 7;
/**
 * Room around each surface for what the shader adds on top of the spheres:
 * smooth-min bulge (k / 4, at most 0.11), breathing ripples (0.12), a
 * shockwave ring (0.13) and gaze spikes (0.13).
 */
const CULL_MARGIN = 0.5;
const cfg = config.body;
const play = config.play;

function fibonacciDir(i: number, n: number, out: Vector3): Vector3 {
  const y = 1 - ((i + 0.5) / n) * 2;
  const r = Math.sqrt(1 - y * y);
  const th = i * Math.PI * (3 - Math.sqrt(5));
  return out.set(Math.cos(th) * r, y * 0.85, Math.sin(th) * r).normalize();
}

const hash = (i: number): number => {
  const x = Math.sin(i * 91.7) * 43758.5453;
  return x - Math.floor(x);
};

const smooth01 = (x: number): number => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};

export class BodySim {
  readonly lobes: Lobe[] = [];
  readonly tendrils: Tendril[] = [];
  readonly center = new Vector3();
  /** Tears and merges from the last step() call. */
  readonly events: BodyEvent[] = [];
  private readonly centerVel = new Vector3();
  private acc = 0;
  private time = 0;
  private readonly grabIds = new Array<number>(GRAB_COUNT).fill(-1);
  /** Per grab: the outer lobe that tears off if the pull goes far enough, or -1. */
  private readonly primary = new Array<number>(GRAB_COUNT).fill(-1);
  private readonly order = Array.from({ length: LOBE_COUNT }, (_, i) => i);
  private readonly cullScratch = Array.from({ length: CULL_COUNT }, () => new Vector4());
  private readonly t1 = new Vector3();
  private readonly t2 = new Vector3();
  private readonly t3 = new Vector3();
  private readonly Z = new Vector3(0, 0, 1);
  /** Per fingertip: inside the surface last step, where it was, and when it may poke again. */
  private readonly pokeIn = new Array<boolean>(POKER_COUNT).fill(false);
  private readonly pokePrev = Array.from({ length: POKER_COUNT }, () => new Vector3());
  private readonly pokeReadyAt = new Array<number>(POKER_COUNT).fill(0);

  constructor() {
    for (let i = 0; i < LOBE_COUNT; i++) {
      const rest = i === 0 ? new Vector3(0, 0, 0) : fibonacciDir(i - 1, LOBE_COUNT - 1, new Vector3());
      const lobe: Lobe = {
        rest,
        dist: i === 0 ? 0 : 0.44 + 0.14 * Math.sin(i * 12.9898),
        radius: i === 0 ? 0.62 : 0.36 + 0.14 * Math.abs(Math.sin(i * 78.233)),
        pos: new Vector3(),
        vel: new Vector3(),
        phase: i * 1.618,
        grabW: new Array<number>(GRAB_COUNT).fill(0),
        detached: false,
        detach: 0,
        heldBy: -1,
        holdOrigin: new Vector3(),
        freeSince: 0,
        homeAt: 0,
        home: new Vector3(),
      };
      lobe.pos.copy(rest).multiplyScalar(lobe.dist);
      lobe.home.copy(lobe.pos);
      this.lobes.push(lobe);
    }
    for (let t = 0; t < TENDRIL_COUNT; t++) {
      const anchor = 1 + t * 2;
      const dir = this.lobes[anchor]?.rest ?? new Vector3(0, -1, 0);
      const pts: Vector3[] = [];
      const vel: Vector3[] = [];
      for (let j = 0; j < TENDRIL_POINTS; j++) {
        pts.push(dir.clone().multiplyScalar(0.7 + j * 0.28));
        vel.push(new Vector3());
      }
      this.tendrils.push({ anchor, pts, vel, seg: 0.28, r0: 0.15, r1: 0.035, phase: t * 2.399 });
    }
  }

  /** Advance by dt seconds of wall time using fixed substeps. Returns the number of substeps run. */
  step(dt: number, s: InteractionState): number {
    this.events.length = 0;
    const h = 1 / config.sim.substepHz;
    this.acc = Math.min(this.acc + Math.max(0, dt), h * config.sim.maxSubsteps);
    this.updateGrabs(s);
    if (s.blobBurst > 0) this.burst(s.blobBurst);
    let n = 0;
    while (this.acc >= h) {
      this.substep(h, s, n === 0);
      this.acc -= h;
      n += 1;
    }
    this.checkPokes(s, dt);
    s.bodyCenter.copy(this.center);
    return n;
  }

  /** Number of lobes currently separated from the body. */
  get droplets(): number {
    let n = 0;
    for (const l of this.lobes) if (l.detached) n++;
    return n;
  }

  /** Bring every droplet home (reset). */
  mergeAll(): void {
    for (const l of this.lobes) {
      l.detached = false;
      l.heldBy = -1;
    }
    this.primary.fill(-1);
  }

  // ---- grabs, tearing and bursting ------------------------------------------------

  private updateGrabs(s: InteractionState): void {
    s.grabs.forEach((g, gi) => {
      if (g.active && this.grabIds[gi] !== g.id) {
        this.grabIds[gi] = g.id;
        this.startGrab(gi, s);
      } else if (!g.active && this.grabIds[gi] !== -1) {
        this.grabIds[gi] = -1;
        this.releaseGrab(gi);
      }
    });
  }

  private startGrab(gi: number, s: InteractionState): void {
    const g = s.grabs[gi]!;
    for (const l of this.lobes) l.grabW[gi] = 0;
    this.primary[gi] = -1;

    // A loose droplet under the pinch (judged on screen, since hand depth is rough): carry it.
    let best = -1;
    let bestD = 0.55;
    this.lobes.forEach((l, i) => {
      if (!l.detached || l.heldBy >= 0) return;
      const d = Math.hypot(l.pos.x - g.handStart.x, l.pos.y - g.handStart.y) - l.radius;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    if (best >= 0) {
      const l = this.lobes[best]!;
      l.heldBy = gi;
      l.holdOrigin.copy(l.pos).sub(this.t1.copy(g.hand).sub(g.handStart));
      return;
    }

    // Otherwise grab the body. Influence falls off with distance from the
    // anchor; the nearest outer lobe is the one that can tear off.
    let max = 0;
    let primD = Infinity;
    this.lobes.forEach((l, i) => {
      if (l.detached) return;
      const d2 = l.pos.distanceToSquared(g.anchor);
      const w = Math.exp(-d2 / 0.5);
      l.grabW[gi] = w;
      max = Math.max(max, w);
      if (i > 0 && d2 < primD) {
        primD = d2;
        this.primary[gi] = i;
      }
    });
    // Always grab something: normalize so the nearest lobe gets full weight.
    if (max > 1e-6) for (const l of this.lobes) l.grabW[gi] = (l.grabW[gi] ?? 0) / max;
  }

  private releaseGrab(gi: number): void {
    for (const l of this.lobes) {
      l.grabW[gi] = 0;
      if (l.heldBy === gi) {
        // Let go: it keeps the throw, floats a while, then drifts home.
        l.heldBy = -1;
        l.freeSince = this.time;
        l.homeAt = this.time + cfg.floatSeconds;
      }
    }
    this.primary[gi] = -1;
  }

  private checkTears(s: InteractionState): void {
    s.grabs.forEach((g, gi) => {
      const p = this.primary[gi]!;
      if (!g.active || p < 0) return;
      const l = this.lobes[p]!;
      if (l.detached) {
        this.primary[gi] = -1;
        return;
      }
      const pull = this.t1.copy(g.target).sub(g.anchor).length() * g.strength;
      if (pull < cfg.tearDistance) return;
      l.detached = true;
      l.heldBy = gi;
      l.holdOrigin.copy(l.pos).sub(this.t2.copy(g.hand).sub(g.handStart));
      // The rest of the body lets go and springs back.
      for (const o of this.lobes) o.grabW[gi] = 0;
      this.primary[gi] = -1;
      this.events.push({ type: 'tear', pos: l.pos.clone() });
    });
  }

  private burst(strength: number): void {
    const d = this.t1;
    for (let i = 1; i < this.lobes.length; i++) {
      const l = this.lobes[i]!;
      d.copy(l.pos).sub(this.center);
      if (d.lengthSq() < 1e-4) d.copy(l.rest);
      d.normalize();
      // Across the screen, barely in depth.
      d.z *= 0.25;
      d.normalize();
      l.vel.addScaledVector(d, cfg.burstSpeed * strength * (0.8 + 0.4 * hash(i)));
      l.detached = true;
      l.heldBy = -1;
      l.freeSince = this.time;
      // Hang apart for a beat, then come back one after another.
      l.homeAt = this.time + 1.1 + 0.12 * i;
      l.grabW.fill(0);
    }
    this.primary.fill(-1);
  }

  // ---- simulation ------------------------------------------------------------

  private substep(h: number, s: InteractionState, first: boolean): void {
    this.time += h;
    const t = this.time;
    const { t1, t2, t3 } = this;

    // Body center: drifts toward attractors and the head-pitch vertical bias.
    t1.set(0, s.verticalBias * 0.6, 0);
    if (s.pet > 1e-3) {
      // Pet mode: come over and sit under the palm, kept on screen.
      const bx = Math.max(0, s.bounds.x - 1.2);
      const by = Math.max(0, s.bounds.y - 1.1);
      t2.set(Math.max(-bx, Math.min(bx, s.petPos.x)), Math.max(-by, Math.min(by, s.petPos.y)), 0);
      t1.lerp(t2, s.pet);
    }
    for (const a of s.attractors) {
      if (Math.abs(a.strength) < 1e-3) continue;
      t2.copy(a.pos).sub(this.center);
      const w = a.strength * Math.exp(-t2.lengthSq() / (a.radius * a.radius * 3.2));
      t1.addScaledVector(t2, w * 0.18);
    }
    t2.copy(t1).sub(this.center).multiplyScalar(14).addScaledVector(this.centerVel, -5.5);
    this.centerVel.addScaledVector(t2, h);
    this.center.addScaledVector(this.centerVel, h);


    for (const l of this.lobes) {
      // Home: slowly wandering rest direction, breathing distance, then the
      // global expansion, twist (rotation about y, scaled by height) and shear.
      const p = l.phase;
      t1.set(Math.sin(t * 0.23 + p), Math.sin(t * 0.19 + p * 1.7), Math.sin(t * 0.29 + p * 2.3)).multiplyScalar(0.32).add(l.rest);
      if (l.dist > 0) t1.normalize();
      const dist = l.dist * (1 + 0.42 * s.expansion) * (1 + 0.07 * Math.sin(t * 0.8 + p * 3));
      t1.multiplyScalar(dist);
      const ang = s.twist * Math.max(-1.5, Math.min(1.5, t1.y));
      const c = Math.cos(ang);
      const sn = Math.sin(ang);
      const x = t1.x * c + t1.z * sn;
      t1.z = -t1.x * sn + t1.z * c;
      t1.x = x + s.shear * t1.y * 0.7;
      t1.add(this.center);
      l.home.copy(t1);

      if (l.heldBy >= 0) {
        // Carried: follow the hand, settling under the fingertips.
        const g = s.grabs[l.heldBy]!;
        l.holdOrigin.lerp(g.handStart, 1 - Math.exp(-h * 2.5));
        t3.copy(g.hand).sub(g.handStart).add(l.holdOrigin);
        t2.copy(t3).sub(l.pos).multiplyScalar(K_HOLD * Math.max(0.3, g.strength)).addScaledVector(l.vel, -DAMP_HOLD);
      } else if (l.detached) {
        // Free droplet: coasts with drag, follows hands, then drifts home.
        t2.copy(l.vel).multiplyScalar(-DRAG);
        const ramp = smooth01((t - l.homeAt) / 1.2);
        if (ramp > 0) t2.addScaledVector(t3.copy(l.home).sub(l.pos), K_HOME * ramp).addScaledVector(l.vel, -3 * ramp);
        this.attract(l, s, t2, 1.3);
      } else {
        // Attached: spring to home, attractors, grabs.
        t2.copy(t1).sub(l.pos).multiplyScalar(K_SPRING).addScaledVector(l.vel, -DAMP);
        this.attract(l, s, t2, 1);
        s.grabs.forEach((g, gi) => {
          const w = l.grabW[gi] ?? 0;
          if (!g.active || w < 0.01) return;
          // Desired: own home displaced by the grab's pull, weighted by distance to the anchor.
          t3.copy(g.target).sub(g.anchor).multiplyScalar(w).add(t1).sub(l.pos);
          t2.addScaledVector(t3, K_GRAB * w * g.strength);
        });
      }

      if (l.heldBy < 0) this.poke(l, s, t2);

      if (first) {
        for (const imp of s.impulses) {
          const w = Math.exp(-l.pos.distanceToSquared(imp.pos) / (imp.radius * imp.radius));
          l.vel.addScaledVector(imp.dir, imp.strength * w * 6);
        }
      }

      l.vel.addScaledVector(t2, h);
      if (l.vel.length() > MAX_SPEED) l.vel.setLength(MAX_SPEED);
      l.pos.addScaledVector(l.vel, h);

      if (l.detached) {
        // Droplets bounce softly off the edges of the view instead of leaving
        // it, kept clear of the controls along the bottom, and near the body's
        // depth so perspective doesn't blow them up.
        const bx = Math.max(1, s.bounds.x - l.radius - 0.15);
        const by = Math.max(1, s.bounds.y - l.radius - 0.35);
        if (Math.abs(l.pos.x) > bx) {
          l.pos.x = Math.sign(l.pos.x) * bx;
          if (l.vel.x * l.pos.x > 0) l.vel.x *= -0.45;
        }
        if (Math.abs(l.pos.y) > by) {
          l.pos.y = Math.sign(l.pos.y) * by;
          if (l.vel.y * l.pos.y > 0) l.vel.y *= -0.45;
        }
        if (Math.abs(l.pos.z) > 1) {
          l.pos.z = Math.sign(l.pos.z) * 1;
          if (l.vel.z * l.pos.z > 0) l.vel.z *= -0.45;
        }
        // Merge when it is back in place, or dropped into the body.
        if (l.heldBy < 0 && t - l.freeSince > 0.5 && (l.pos.distanceTo(l.home) < cfg.mergeDistance || l.pos.distanceTo(this.center) < 0.7)) {
          l.detached = false;
          this.events.push({ type: 'merge', pos: l.pos.clone() });
        }
      }
      l.detach = approach(l.detach, l.detached ? 1 : 0, l.detached ? 14 : 2.2, h);

      if (!Number.isFinite(l.pos.x + l.pos.y + l.pos.z) || l.pos.length() > MAX_RADIUS) {
        l.pos.copy(t1);
        l.vel.set(0, 0, 0);
      }
    }

    this.checkTears(s);
    this.stepTendrils(h, s);
  }

  /** Fingertips push the lobes they reach: away across the screen and back into it. */
  private poke(l: Lobe, s: InteractionState, force: Vector3): void {
    const reach = l.radius + play.pokeRadius;
    for (const p of s.pokers) {
      if (p.w <= 0) continue;
      const dx = l.pos.x - p.x;
      const dy = l.pos.y - p.y;
      const d = Math.hypot(dx, dy);
      if (d >= reach) continue;
      const k = (play.pokeForce * p.w * (reach - d)) / reach;
      const inv = d > 1e-4 ? 1 / d : 0;
      force.x += dx * inv * k;
      force.y += dy * inv * k;
      force.z -= 0.7 * k;
    }
  }

  /** Report a fingertip entering the surface (ripples and sound come from these). */
  private checkPokes(s: InteractionState, dt: number): void {
    s.pokers.forEach((p, i) => {
      const prev = this.pokePrev[i]!;
      const speed = prev.distanceTo(this.t1.set(p.x, p.y, p.z)) / Math.max(dt, 1e-3);
      prev.copy(this.t1);
      if (p.w <= 0) {
        this.pokeIn[i] = false;
        return;
      }
      // Nearest edge across the screen; inside when negative. Hysteresis so a
      // fingertip resting on the rim doesn't ripple over and over.
      let edge = Infinity;
      for (const l of this.lobes) if (l.heldBy < 0) edge = Math.min(edge, Math.hypot(l.pos.x - p.x, l.pos.y - p.y) - l.radius);
      if (!this.pokeIn[i] && edge < -0.02) {
        this.pokeIn[i] = true;
        if (this.time >= this.pokeReadyAt[i]!) {
          this.pokeReadyAt[i] = this.time + 0.3;
          const strength = Math.min(1, Math.max(0.4, 0.4 + speed / 8)) * Math.min(1, p.w + 0.2);
          this.events.push({ type: 'poke', pos: new Vector3(p.x, p.y, this.center.z + 0.6), strength });
        }
      } else if (this.pokeIn[i] && edge > 0.12) this.pokeIn[i] = false;
    });
  }

  private attract(l: Lobe, s: InteractionState, force: Vector3, gain: number): void {
    const t3 = this.t3;
    for (const a of s.attractors) {
      if (Math.abs(a.strength) < 1e-3) continue;
      t3.copy(a.pos).sub(l.pos);
      const d2 = t3.lengthSq();
      const w = a.strength * Math.exp(-d2 / (a.radius * a.radius));
      if (d2 > 1e-8) t3.multiplyScalar(1 / Math.sqrt(d2));
      force.addScaledVector(t3, w * K_ATTRACT * gain);
      if (a.swirl !== 0) force.addScaledVector(t3.cross(this.Z), a.swirl * w * 6 * gain);
    }
  }

  private stepTendrils(h: number, s: InteractionState): void {
    const { t1, t2, t3 } = this;
    const t = this.time;
    for (const td of this.tendrils) {
      const lobe = this.lobes[td.anchor]!;
      // Root sits on the lobe surface, pointing away from the body center.
      t1.copy(lobe.pos).sub(this.center);
      if (t1.lengthSq() < 1e-6) t1.set(0, -1, 0);
      t1.normalize();
      td.pts[0]!.copy(lobe.pos).addScaledVector(t1, lobe.radius * 0.75);
      const seg = td.seg * (1 + 0.3 * s.expansion);
      for (let j = 1; j < TENDRIL_POINTS; j++) {
        const p = td.pts[j]!;
        const v = td.vel[j]!;
        const k = j / (TENDRIL_POINTS - 1);
        // Outward drift + slow flowing noise + reaching toward nearby attractors.
        t2.copy(t1).multiplyScalar(5 * k);
        t2.x += Math.sin(t * 0.9 + td.phase + j * 0.7) * 3.2;
        t2.y += Math.sin(t * 0.7 + td.phase * 1.3 + j * 0.5) * 3.2;
        t2.z += Math.sin(t * 0.8 + td.phase * 0.7 + j * 0.9) * 2.4;
        for (const a of s.attractors) {
          if (a.strength < 1e-3) continue;
          t3.copy(a.pos).sub(p);
          const d2 = t3.lengthSq();
          if (d2 < 1e-6) continue;
          t2.addScaledVector(t3.normalize(), a.strength * 9 * k * Math.exp(-d2 / 5));
        }
        v.addScaledVector(t2, h).multiplyScalar(Math.exp(-h * 2.2));
        t3.copy(p);
        p.addScaledVector(v, h);
        // Length constraint against the parent (child moves only).
        const parent = td.pts[j - 1]!;
        t2.copy(p).sub(parent);
        const len = t2.length();
        if (len > 1e-6) p.copy(parent).addScaledVector(t2, seg / len);
        v.copy(p).sub(t3).multiplyScalar(1 / h);
        if (!Number.isFinite(p.x + p.y + p.z) || p.length() > MAX_RADIUS) {
          p.copy(parent).addScaledVector(t1, seg);
          v.set(0, 0, 0);
        }
      }
    }
  }

  // ---- output ----------------------------------------------------------------

  /**
   * Write lobe spheres (xyz, radius), each lobe's blend radius, and tendril
   * capsule endpoints (xyz, radius). Attached lobes come first: the shader
   * blends in order, so droplets only ever join with their narrow blend.
   */
  writeUniforms(lobes: Vector4[], capA: Vector4[], capB: Vector4[], lobeBlend?: Vector4[]): void {
    this.order.sort((a, b) => this.lobes[a]!.detach - this.lobes[b]!.detach);
    this.order.forEach((li, slot) => {
      const l = this.lobes[li]!;
      lobes[slot]?.set(l.pos.x, l.pos.y, l.pos.z, l.radius);
      lobeBlend?.[slot]?.set(BLEND_MERGED + (BLEND_SPLIT - BLEND_MERGED) * l.detach, 0, 0, 0);
    });
    let c = 0;
    for (const td of this.tendrils) {
      for (let j = 0; j < TENDRIL_POINTS - 1; j++) {
        const a = td.pts[j]!;
        const b = td.pts[j + 1]!;
        const ra = td.r0 + (td.r1 - td.r0) * (j / (TENDRIL_POINTS - 1));
        const rb = td.r0 + (td.r1 - td.r0) * ((j + 1) / (TENDRIL_POINTS - 1));
        capA[c]?.set(a.x, a.y, a.z, ra);
        capB[c]?.set(b.x, b.y, b.z, rb);
        c += 1;
      }
    }
  }

  /**
   * Spheres (xyz, radius) that together contain every surface with room for
   * the smooth-min bulge and the surface displacement: one per lobe, then one
   * per tendril. The shader skips every pixel whose ray misses all of them,
   * so a burst that spreads droplets across the screen only pays for the
   * pixels near one. Tendrils get their own spheres so a droplet carrying one
   * keeps a tight sphere.
   */
  writeCullSpheres(out: Vector4[]): void {
    this.cullSpheres(out);
  }

  /** Radius around the body center that contains every cull sphere (the rasterized proxy). */
  boundRadius(): number {
    this.cullSpheres(this.cullScratch);
    let m = 0;
    for (const c of this.cullScratch) m = Math.max(m, Math.hypot(c.x - this.center.x, c.y - this.center.y, c.z - this.center.z) + c.w);
    return Math.min(MAX_RADIUS, m);
  }

  private cullSpheres(out: Vector4[]): void {
    this.lobes.forEach((l, i) => out[i]?.set(l.pos.x, l.pos.y, l.pos.z, l.radius + CULL_MARGIN));
    this.tendrils.forEach((td, i) => {
      const c = this.t1.set(0, 0, 0);
      for (const p of td.pts) c.add(p);
      c.multiplyScalar(1 / td.pts.length);
      let r = 0;
      for (const p of td.pts) r = Math.max(r, p.distanceTo(c));
      out[LOBE_COUNT + i]?.set(c.x, c.y, c.z, r + td.r0 + CULL_MARGIN);
    });
  }

  /** Largest distance from the origin of any surface, for sanity checks and bounds. */
  extent(): number {
    let m = 0;
    for (const l of this.lobes) m = Math.max(m, l.pos.length() + l.radius);
    for (const td of this.tendrils) for (const p of td.pts) m = Math.max(m, p.length() + td.r0);
    return m;
  }
}
