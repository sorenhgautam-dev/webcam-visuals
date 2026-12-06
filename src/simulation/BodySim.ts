import { Vector3, Vector4 } from 'three';
import { config } from '../app/config';
import type { InteractionState } from '../interaction/InteractionEngine';
import { GRAB_COUNT } from '../interaction/InteractionEngine';

// The organism's skeleton: a handful of lobes on springs plus tendrils
// simulated as point chains. It runs on the CPU deliberately. There are only
// 8 lobes and 20 tendril points, uploaded as 40 vec4 uniforms per frame, so the
// GPU work stays in the per-pixel surface (raymarched SDF), the fluid field and
// the particles, and nothing is ever read back from the GPU.
//
// Integration: semi-implicit Euler at a fixed 120 Hz substep for the lobes;
// position-based dynamics (integrate, project length constraints, recompute
// velocity) for the tendrils.

export const LOBE_COUNT = 8;
export const TENDRIL_COUNT = 4;
export const TENDRIL_POINTS = 5;
export const CAPSULE_COUNT = TENDRIL_COUNT * (TENDRIL_POINTS - 1);

interface Lobe {
  rest: Vector3;
  dist: number;
  radius: number;
  pos: Vector3;
  vel: Vector3;
  phase: number;
  /** Per-grab influence weights, computed when each grab starts. */
  grabW: number[];
}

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
const MAX_SPEED = 14;
const MAX_RADIUS = 7;

function fibonacciDir(i: number, n: number, out: Vector3): Vector3 {
  const y = 1 - ((i + 0.5) / n) * 2;
  const r = Math.sqrt(1 - y * y);
  const th = i * Math.PI * (3 - Math.sqrt(5));
  return out.set(Math.cos(th) * r, y * 0.85, Math.sin(th) * r).normalize();
}

export class BodySim {
  readonly lobes: Lobe[] = [];
  readonly tendrils: Tendril[] = [];
  readonly center = new Vector3();
  private readonly centerVel = new Vector3();
  private acc = 0;
  private time = 0;
  private readonly grabIds = new Array<number>(GRAB_COUNT).fill(-1);
  private readonly t1 = new Vector3();
  private readonly t2 = new Vector3();
  private readonly t3 = new Vector3();
  private readonly Z = new Vector3(0, 0, 1);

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
      };
      lobe.pos.copy(rest).multiplyScalar(lobe.dist);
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
    const h = 1 / config.sim.substepHz;
    this.acc = Math.min(this.acc + Math.max(0, dt), h * config.sim.maxSubsteps);
    let n = 0;
    this.updateGrabWeights(s);
    while (this.acc >= h) {
      this.substep(h, s, n === 0);
      this.acc -= h;
      n += 1;
    }
    return n;
  }

  private updateGrabWeights(s: InteractionState): void {
    s.grabs.forEach((g, gi) => {
      if (g.active && this.grabIds[gi] !== g.id) {
        this.grabIds[gi] = g.id;
        let max = 0;
        for (const l of this.lobes) {
          const w = Math.exp(-l.pos.distanceToSquared(g.anchor) / 0.5);
          l.grabW[gi] = w;
          max = Math.max(max, w);
        }
        // Always grab something: normalize so the nearest lobe gets full weight.
        if (max > 1e-6) for (const l of this.lobes) l.grabW[gi] = (l.grabW[gi] ?? 0) / max;
      } else if (!g.active) {
        this.grabIds[gi] = -1;
      }
    });
  }

  private substep(h: number, s: InteractionState, first: boolean): void {
    this.time += h;
    const t = this.time;
    const { t1, t2, t3 } = this;

    // Body center: drifts toward attractors and the head-pitch vertical bias.
    t1.set(0, s.verticalBias * 0.6, 0);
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
      // Target: slowly wandering rest direction, breathing distance, then the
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

      // Spring to target with damping.
      t2.copy(t1).sub(l.pos).multiplyScalar(K_SPRING).addScaledVector(l.vel, -DAMP);

      for (const a of s.attractors) {
        if (Math.abs(a.strength) < 1e-3) continue;
        t3.copy(a.pos).sub(l.pos);
        const d2 = t3.lengthSq();
        const w = a.strength * Math.exp(-d2 / (a.radius * a.radius));
        if (d2 > 1e-8) t3.multiplyScalar(1 / Math.sqrt(d2));
        t2.addScaledVector(t3, w * K_ATTRACT);
        if (a.swirl !== 0) t2.addScaledVector(t3.cross(this.Z), a.swirl * w * 6);
      }

      s.grabs.forEach((g, gi) => {
        const w = l.grabW[gi] ?? 0;
        if (!g.active || w < 0.01) return;
        // Desired: own target displaced by the grab's pull, weighted by distance to the anchor.
        t3.copy(g.target).sub(g.anchor).multiplyScalar(w).add(t1).sub(l.pos);
        t2.addScaledVector(t3, K_GRAB * w * g.strength);
      });

      if (first) {
        for (const imp of s.impulses) {
          const w = Math.exp(-l.pos.distanceToSquared(imp.pos) / (imp.radius * imp.radius));
          l.vel.addScaledVector(imp.dir, imp.strength * w * 6);
        }
      }

      l.vel.addScaledVector(t2, h);
      if (l.vel.length() > MAX_SPEED) l.vel.setLength(MAX_SPEED);
      l.pos.addScaledVector(l.vel, h);
      if (!Number.isFinite(l.pos.x + l.pos.y + l.pos.z) || l.pos.length() > MAX_RADIUS) {
        l.pos.copy(t1);
        l.vel.set(0, 0, 0);
      }
    }

    this.stepTendrils(h, s);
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

  /** Write lobe spheres (xyz, radius) and tendril capsule endpoints (xyz, radius). */
  writeUniforms(lobes: Vector4[], capA: Vector4[], capB: Vector4[]): void {
    this.lobes.forEach((l, i) => lobes[i]?.set(l.pos.x, l.pos.y, l.pos.z, l.radius));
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

  /** Largest distance from the origin of any surface, for sanity checks and bounds. */
  extent(): number {
    let m = 0;
    for (const l of this.lobes) m = Math.max(m, l.pos.length() + l.radius);
    for (const td of this.tendrils) for (const p of td.pts) m = Math.max(m, p.length() + td.r0);
    return m;
  }
}
