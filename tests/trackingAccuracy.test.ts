import { describe, expect, it } from 'vitest';
import { HandSlot, type HandEvent } from '../src/input/hands';
import { openness, pinchRatio } from '../src/input/handCalibration';
import { viewExtentAt } from '../src/interaction/coords';
import { VIEW, makeHand } from './helpers';

describe('hand shape from 3D world landmarks', () => {
  it('a hand turned toward the camera is not read as a fist or a pinch', () => {
    // Fingers point at the camera: in the image they collapse onto the palm.
    const turned = makeHand({ foreshorten: 0.75 });
    const flat = makeHand({ foreshorten: 0.75, world: false });
    // Flat 2D measures are fooled...
    expect(openness(flat.landmarks, 1)).toBeLessThan(0.2);
    expect(pinchRatio(flat.landmarks, 1)).toBeLessThan(0.3);
    // ...the world landmarks are not.
    expect(openness(turned.landmarks, 1, turned.world)).toBeGreaterThan(0.9);
    expect(pinchRatio(turned.landmarks, 1, turned.world)).toBeCloseTo(0.8, 5);
  });

  it('opening a hand and turning it toward the camera fires no fist and no pinch', () => {
    const slot = new HandSlot('right');
    const out: HandEvent[] = [];
    let t = 0;
    for (let i = 0; i < 12; i++, t += 33) slot.ingest(makeHand(), t, 1, VIEW, out);
    for (let i = 0; i < 20; i++, t += 33) slot.ingest(makeHand({ foreshorten: 0.75 }), t, 1, VIEW, out);
    expect(out.some((e) => e.type === 'fist')).toBe(false);
    expect(out.some((e) => e.type === 'pinch-start')).toBe(false);
  });

  it('still pinches when the world landmarks say the fingers touch', () => {
    const slot = new HandSlot('right');
    const out: HandEvent[] = [];
    let t = 0;
    for (let i = 0; i < 10; i++, t += 33) slot.ingest(makeHand(), t, 1, VIEW, out);
    for (let i = 0; i < 10; i++, t += 33) slot.ingest(makeHand({ pinch: 0.5, worldPinch: 0.08 }), t, 1, VIEW, out);
    expect(out.some((e) => e.type === 'pinch-start')).toBe(true);
  });
});

describe('pinch and fist on real MediaPipe shapes', () => {
  // MediaPipe's world landmarks put thumb-index at 0.35-0.49 hand sizes for a
  // real pinch (the OK sign and the pinching-hand emoji), and 0.42-0.44 for a
  // fist, whose index finger is curled in (tip 0.7 hand sizes from the wrist,
  // against 1.4-2.0 when pinching or open).
  const run = (shapes: Array<Parameters<typeof makeHand>[0]>, perShape = 8) => {
    const slot = new HandSlot('right');
    const out: HandEvent[] = [];
    let t = 0;
    for (const s of shapes) for (let i = 0; i < perShape; i++, t += 33) slot.ingest(makeHand(s), t, 1, VIEW, out);
    return { out, slot };
  };

  it('a real pinch registers', () => {
    const { out } = run([{}, { pinch: 0.45 }]);
    expect(out.some((e) => e.type === 'pinch-start')).toBe(true);
  });

  it('a fist with the thumb across the index is not a pinch', () => {
    const { out } = run([{ fist: true, pinch: 0.4 }], 20);
    expect(out.some((e) => e.type === 'pinch-start')).toBe(false);
  });

  it('curling into a fist while pinching lets go', () => {
    const { slot } = run([{}, { pinch: 0.4 }, { fist: true, pinch: 0.4 }]);
    expect(slot.state.pinching).toBe(false);
  });

  it('pointing is not a fist, a real fist is', () => {
    expect(run([{}, { point: true }], 6).out.some((e) => e.type === 'fist')).toBe(false);
    expect(run([{}, { fist: true }], 6).out.some((e) => e.type === 'fist')).toBe(true);
  });
});

describe('gesture speeds do not depend on the tracking rate', () => {
  // A 16:9 window, as the speed thresholds in config assume.
  const WIDE = viewExtentAt(8, 35, 16 / 9);
  // Minimum-jerk ease from 0 to 1, the shape of a natural reach.
  const ease = (s: number): number => {
    const x = Math.min(Math.max(s, 0), 1);
    return x * x * x * (10 - 15 * x + 6 * x * x);
  };
  /** Run `seconds` of a pose sequence at `hz` results per second; return the events. */
  const play = (hz: number, seconds: number, pose: (t: number) => Parameters<typeof makeHand>[0], slot = new HandSlot('right')) => {
    const out: HandEvent[] = [];
    for (let t = 0; t < seconds * 1000; t += 1000 / hz) slot.ingest(makeHand(pose(t / 1000)), t, 1, WIDE, out);
    return { out, slot };
  };
  // Back and forth across `dist` of the frame, each way in `dur` s, pausing 0.3 s at each end.
  const sweep = (dist: number, dur: number) => (t: number) => {
    const p = t % (2 * dur + 0.6);
    const k = p < dur ? ease(p / dur) : p < dur + 0.3 ? 1 : p < 2 * dur + 0.3 ? 1 - ease((p - dur - 0.3) / dur) : 0;
    return { cx: 0.3 + dist * k };
  };
  const count = (out: HandEvent[], type: HandEvent['type']) => out.filter((e) => e.type === type).length;

  for (const hz of [15, 30, 40]) {
    it(`reads the true speed at ${hz} results/s`, () => {
      // 0.3 of the frame per second, steady.
      const { slot } = play(hz, 1.5, (t) => ({ cx: 0.2 + 0.3 * t }));
      const trueSpeed = 0.3 * 2 * WIDE.halfWidth;
      expect(slot.state.speed).toBeGreaterThan(trueSpeed * 0.9);
      expect(slot.state.speed).toBeLessThan(trueSpeed * 1.1);
    });

    it(`an ordinary move is not a flick, a quick swipe is (${hz}/s)`, () => {
      expect(count(play(hz, 6, sweep(0.4, 0.8)).out, 'flick')).toBe(0);
      expect(count(play(hz, 6, sweep(0.4, 0.22)).out, 'flick')).toBeGreaterThan(0);
    });

    it(`drifting closer is not a push, a thrust is (${hz}/s)`, () => {
      const grow = (amount: number, dur: number) => (t: number) => ({ size: 0.12 * (1 + amount * ease((t - 0.5) / dur)) });
      expect(count(play(hz, 2.5, grow(0.25, 1.0)).out, 'push')).toBe(0);
      expect(count(play(hz, 2.5, grow(0.35, 0.3)).out, 'push')).toBe(1);
    });
  }

  it('a slow pinch is not a fast pinch, a snap is', () => {
    const pinchOver = (dur: number) => (t: number) => {
      const p = 0.8 - 0.7 * ease((t - 0.5) / dur);
      return { pinch: p, worldPinch: p };
    };
    const fastOf = (out: HandEvent[]) => out.find((e) => e.type === 'pinch-start') as Extract<HandEvent, { type: 'pinch-start' }> | undefined;
    for (const hz of [30, 40]) {
      expect(fastOf(play(hz, 1.5, pinchOver(0.5)).out)?.fast).toBe(false);
      expect(fastOf(play(hz, 1.5, pinchOver(0.15)).out)?.fast).toBe(true);
    }
  });
});

describe('hand prediction between results', () => {
  it('carries a moving hand forward, and holds a still one', () => {
    const slot = new HandSlot('right');
    const out: HandEvent[] = [];
    // Move right at a steady pace, one result every 33 ms.
    let t = 0;
    for (let i = 0; i < 30; i++, t += 33) slot.ingest(makeHand({ cx: 0.7 - i * 0.008 }), t, 1, VIEW, out);
    const last = t - 33;
    const atResult = slot.state.world.x;
    slot.extrapolate(last + 50);
    const ahead = slot.state.world.x;
    // Image x decreases, so the mirrored hand moves right on screen.
    expect(ahead).toBeGreaterThan(atResult + 0.02);
    // Bounded: never further than predictMaxMs ahead.
    slot.extrapolate(last + 5000);
    expect(slot.state.world.x - atResult).toBeLessThan((ahead - atResult) * 2.5);

    const still = new HandSlot('right');
    for (let i = 0; i < 30; i++) still.ingest(makeHand(), i * 33, 1, VIEW, out);
    const x0 = still.state.world.x;
    still.extrapolate(29 * 33 + 60);
    expect(Math.abs(still.state.world.x - x0)).toBeLessThan(1e-6);
  });
});
