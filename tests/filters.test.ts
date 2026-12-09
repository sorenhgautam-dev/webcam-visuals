import { describe, expect, it } from 'vitest';
import { OneEuroFilter } from '../src/input/OneEuroFilter';
import { approach, clamp, imageToScreen, screenToWorld, viewExtentAt, worldToFluidUV, worldToScreen, wrapAngle } from '../src/interaction/coords';

describe('OneEuroFilter', () => {
  const params = { minCutoff: 1, beta: 0.05, dCutoff: 1 };

  it('passes the first sample through and converges on a constant', () => {
    const f = new OneEuroFilter(params);
    expect(f.filter(5, 0)).toBe(5);
    let v = 0;
    for (let i = 1; i <= 120; i++) v = f.filter(10, i / 60);
    expect(v).toBeCloseTo(10, 3);
  });

  it('reduces jitter on a noisy constant', () => {
    const f = new OneEuroFilter(params);
    let seed = 1;
    const rand = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
    const raw: number[] = [];
    const out: number[] = [];
    for (let i = 0; i < 300; i++) {
      const x = 1 + rand() * 0.2;
      raw.push(x);
      out.push(f.filter(x, i / 60));
    }
    const sd = (a: number[]): number => {
      const tail = a.slice(60);
      const m = tail.reduce((s, x) => s + x, 0) / tail.length;
      return Math.sqrt(tail.reduce((s, x) => s + (x - m) ** 2, 0) / tail.length);
    };
    expect(sd(out)).toBeLessThan(sd(raw) * 0.5);
  });

  it('measures the true speed of a steady motion at any sample rate', () => {
    // 0.4 units per second, sampled at 15, 30 and 60 per second. Differentiating
    // against the lagging filtered value would read faster the higher the rate.
    for (const hz of [15, 30, 60]) {
      const f = new OneEuroFilter({ minCutoff: 1.2, beta: 6, dCutoff: 1 });
      for (let i = 0; i <= hz * 3; i++) f.filter(0.4 * (i / hz), i / hz);
      expect(f.velocity).toBeCloseTo(0.4, 2);
    }
  });

  it('reports the sign of the velocity and resets cleanly', () => {
    const f = new OneEuroFilter(params);
    for (let i = 0; i < 30; i++) f.filter(i * 0.1, i / 30);
    expect(f.velocity).toBeGreaterThan(0);
    f.reset();
    expect(f.filter(42, 10)).toBe(42);
  });
});

describe('coordinates', () => {
  const view = viewExtentAt(8, 35, 16 / 9);

  it('mirrors image x into screen u', () => {
    expect(imageToScreen(0.2, 0.3)).toEqual({ u: 0.8, v: 0.3 });
  });

  it('round-trips screen and world on the z = 0 plane', () => {
    const p = screenToWorld(0.25, 0.75, 0, view, { x: 0, y: 0, z: 0 });
    expect(p.x).toBeLessThan(0);
    expect(p.y).toBeLessThan(0);
    const back = worldToScreen(p.x, p.y, view);
    expect(back.u).toBeCloseTo(0.25, 6);
    expect(back.v).toBeCloseTo(0.75, 6);
  });

  it('maps the screen centre to the world origin and the fluid centre', () => {
    const p = screenToWorld(0.5, 0.5, 0, view, { x: 1, y: 1, z: 1 });
    expect(p.x).toBeCloseTo(0, 9);
    expect(p.y).toBeCloseTo(0, 9);
    expect(worldToFluidUV(0, 0, 4.4)).toEqual({ u: 0.5, v: 0.5 });
    expect(worldToFluidUV(4.4, -4.4, 4.4)).toEqual({ u: 1, v: 0 });
  });

  it('approach is frame-rate independent', () => {
    let a = 0;
    for (let i = 0; i < 60; i++) a = approach(a, 1, 3, 1 / 60);
    let b = 0;
    for (let i = 0; i < 30; i++) b = approach(b, 1, 3, 1 / 30);
    expect(a).toBeCloseTo(b, 6);
  });

  it('wraps angles into (-pi, pi] and clamps', () => {
    expect(wrapAngle(3 * Math.PI)).toBeCloseTo(Math.PI, 9);
    expect(wrapAngle(-3 * Math.PI / 2)).toBeCloseTo(Math.PI / 2, 9);
    expect(clamp(5, 0, 1)).toBe(1);
    expect(clamp(-5, 0, 1)).toBe(0);
  });
});
