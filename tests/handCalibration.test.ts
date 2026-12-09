import { describe, expect, it } from 'vitest';
import { config } from '../src/app/config';
import { HandSlot, assignHands, type HandEvent } from '../src/input/hands';
import {
  HandCalibrator,
  applyReach,
  loadHandCalibration,
  pinchRatio,
  pinchThresholds,
  reachBox,
  saveHandCalibration,
  type HandCalibration,
} from '../src/input/handCalibration';
import { VIEW, makeHand } from './helpers';

const defaults = { swapLabels: config.hands.swapLabels, pinchEnter: config.hands.pinchEnter, pinchExit: config.hands.pinchExit };

/** Feed the calibrator `ms` of 30 fps results produced by `hands(t)`. */
function feed(c: HandCalibrator, from: number, ms: number, hands: (t: number) => ReturnType<typeof makeHand>[]): number {
  let t = from;
  for (; t < from + ms; t += 33) c.update(hands(t), t, 1);
  return t;
}

describe('hand calibration measurements', () => {
  it('measures the same pinch ratio the synthetic hand was built with', () => {
    expect(pinchRatio(makeHand({ pinch: 0.8 }).landmarks, 1)).toBeCloseTo(0.8, 5);
  });

  it('puts the pinch thresholds between closed and open, and rejects a range too small to tell apart', () => {
    const th = pinchThresholds(1.1, 0.12)!;
    expect(th.enter).toBeGreaterThan(0.12);
    expect(th.exit).toBeGreaterThan(th.enter);
    expect(th.exit).toBeLessThan(1.1);
    expect(pinchThresholds(0.5, 0.4)).toBeNull();
  });

  it('builds a reach box from a sweep and maps its edges to the screen edges', () => {
    const samples = [];
    for (let i = 0; i <= 100; i++) samples.push({ u: 0.3 + (i % 11) * 0.04, v: 0.25 + Math.floor(i / 11) * 0.05 });
    const box = reachBox(samples)!;
    expect(box.u0).toBeLessThan(0.35);
    expect(box.u1).toBeGreaterThan(0.65);
    const mid = applyReach((box.u0 + box.u1) / 2, (box.v0 + box.v1) / 2, box);
    expect(mid.u).toBeCloseTo(0.5, 5);
    expect(mid.v).toBeCloseTo(0.5, 5);
    expect(applyReach(box.u0, box.v1, box)).toEqual({ u: 0, v: 1 });
  });

  it('rejects a sweep that barely moved', () => {
    const samples = Array.from({ length: 50 }, (_, i) => ({ u: 0.5 + (i % 5) * 0.01, v: 0.5 }));
    expect(reachBox(samples)).toBeNull();
  });

  it('round-trips through storage and ignores malformed data', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    const c: HandCalibration = { version: 2, swapLabels: false, pinchEnter: 0.35, pinchExit: 0.5, reach: null, openRatio: 1, closedRatio: 0.1, pinchMeasured: true, createdAt: 1 };
    saveHandCalibration(c, storage);
    expect(loadHandCalibration(storage)).toEqual(c);
    store.set([...store.keys()][0]!, '{"version":2}');
    expect(loadHandCalibration(storage)).toBeNull();
  });

  it('migrates a v1 calibration: keeps labels and reach, resets the 2D pinch thresholds', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    const reach = { u0: 0.2, u1: 0.8, v0: 0.1, v1: 0.9 };
    store.set('chrome-god.hand-calibration.v1', JSON.stringify({ version: 1, swapLabels: false, pinchEnter: 0.2, pinchExit: 0.3, reach, openRatio: 1, closedRatio: 0.05, createdAt: 5 }));
    const c = loadHandCalibration(storage)!;
    expect(c.version).toBe(2);
    expect(c.swapLabels).toBe(false);
    expect(c.reach).toEqual(reach);
    expect(c.pinchMeasured).toBe(false);
    expect(c.pinchEnter).toBe(config.hands.pinchEnter);
    // Saving writes v2 and drops the old key.
    saveHandCalibration(c, storage);
    expect(store.has('chrome-god.hand-calibration.v1')).toBe(false);
    expect(loadHandCalibration(storage)).toEqual(c);
  });
});

describe('HandCalibrator', () => {
  it('learns label mirroring, pinch thresholds and reach from the four steps', () => {
    const c = new HandCalibrator(defaults);
    // 1. The user's right hand, which this camera labels "Right" (not mirrored).
    let t = feed(c, 0, 1200, () => [makeHand({ label: 'Right', pinch: 1.0 })]);
    expect(c.step).toBe('open');
    // 2. Open hand.
    t = feed(c, t, 1400, () => [makeHand({ label: 'Right', pinch: 1.0 })]);
    expect(c.step).toBe('pinch');
    // 3. Pinch.
    t = feed(c, t, 1200, () => [makeHand({ label: 'Right', pinch: 0.1 })]);
    expect(c.step).toBe('reach');
    // 4. Sweep a circle.
    feed(c, t, 5600, (tt) => [makeHand({ label: 'Right', cx: 0.5 + 0.25 * Math.cos(tt / 400), cy: 0.5 + 0.2 * Math.sin(tt / 400) })]);
    expect(c.step).toBe('done');
    const r = c.result!;
    expect(r.swapLabels).toBe(false);
    expect(r.openRatio).toBeCloseTo(1.0, 2);
    expect(r.closedRatio).toBeCloseTo(0.1, 2);
    expect(r.pinchEnter).toBeGreaterThan(0.1);
    expect(r.pinchExit).toBeLessThan(1.0);
    expect(r.reach).not.toBeNull();
  });

  it('detects mirrored labels when the right hand is reported as "Left"', () => {
    const c = new HandCalibrator(defaults);
    feed(c, 0, 1200, () => [makeHand({ label: 'Left' })]);
    expect(c.step).toBe('open');
    c.skip();
    c.skip();
    expect(c.step).toBe('done');
    expect(c.result!.swapLabels).toBe(true);
    expect(c.result!.pinchEnter).toBe(defaults.pinchEnter);
    expect(c.result!.reach).toBeNull();
  });

  it('waits while two hands are up in the first step', () => {
    const c = new HandCalibrator(defaults);
    feed(c, 0, 2000, () => [makeHand({ label: 'Left', cx: 0.3 }), makeHand({ label: 'Right', cx: 0.7 })]);
    expect(c.step).toBe('right-hand');
    expect(c.prompt.detail).toMatch(/only one hand/i);
  });

  it('asks for a tighter pinch when open and pinched look alike', () => {
    const c = new HandCalibrator(defaults);
    let t = feed(c, 0, 1200, () => [makeHand({ label: 'Right' })]);
    t = feed(c, t, 1400, () => [makeHand({ label: 'Right', pinch: 0.4 })]);
    feed(c, t, 1500, () => [makeHand({ label: 'Right', pinch: 0.19 })]);
    expect(c.step).toBe('pinch');
    expect(c.prompt.detail).toMatch(/tighter/i);
  });
});

describe('calibration applied to tracking', () => {
  it('uses the calibrated label mapping', () => {
    const right = makeHand({ label: 'Right', cx: 0.3 });
    expect(assignHands([right], true).left).toBe(right);
    expect(assignHands([right], false).right).toBe(right);
  });

  it('uses calibrated pinch thresholds', () => {
    const tuning = { pinchEnter: 0.55, pinchExit: 0.7, reach: null };
    const slot = new HandSlot('right', tuning);
    const out: HandEvent[] = [];
    // 0.5 is not a pinch with the defaults (enter 0.3) but is with these thresholds.
    for (let i = 0; i < 20; i++) slot.ingest(makeHand({ pinch: 0.5 }), i * 33, 1, VIEW, out);
    expect(out.some((e) => e.type === 'pinch-start')).toBe(true);
  });

  it('stretches the reach box across the screen', () => {
    const box = { u0: 0.3, u1: 0.7, v0: 0.3, v1: 0.7 };
    const slot = new HandSlot('right', { pinchEnter: 0.3, pinchExit: 0.45, reach: box });
    const out: HandEvent[] = [];
    // Middle MCP at image x 0.32 → mirrored u ≈ 0.68: near the right edge of the box.
    for (let i = 0; i < 30; i++) slot.ingest(makeHand({ cx: 0.32, cy: 0.5 }), i * 33, 1, VIEW, out);
    expect(slot.state.u).toBeGreaterThan(0.85);
  });
});
