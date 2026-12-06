import { describe, expect, it } from 'vitest';
import { BlinkDetector, type BlinkEvent } from '../src/input/blink';

// Drive the detector with a closure timeline: [startMs, endMs, left, right] segments at 30 fps.
function run(segments: [number, number, number, number][], det = new BlinkDetector()): BlinkEvent[] {
  const out: BlinkEvent[] = [];
  for (const [start, end, l, r] of segments) {
    for (let t = start; t < end; t += 33) det.update(l, r, t, out);
  }
  return out;
}

describe('BlinkDetector', () => {
  it('fires one blink for a short closure of both eyes', () => {
    const ev = run([
      [0, 300, 0, 0],
      [300, 450, 0.9, 0.9],
      [450, 900, 0, 0],
    ]);
    expect(ev.map((e) => e.type)).toEqual(['blink']);
  });

  it('ignores flicker shorter than the minimum duration', () => {
    const det = new BlinkDetector();
    const out: BlinkEvent[] = [];
    det.update(0, 0, 0, out);
    det.update(0.9, 0.9, 10, out);
    det.update(0, 0, 30, out);
    expect(out).toEqual([]);
  });

  it('reports a second quick blink as a double blink only', () => {
    const ev = run([
      [0, 200, 0, 0],
      [200, 330, 0.9, 0.9],
      [330, 560, 0, 0],
      [560, 690, 0.9, 0.9],
      [690, 1100, 0, 0],
    ]);
    expect(ev.map((e) => e.type)).toEqual(['blink', 'double-blink']);
  });

  it('fires a long blink once for a sustained closure, and no blink on reopening', () => {
    const ev = run([
      [0, 200, 0, 0],
      [200, 1500, 0.95, 0.95],
      [1500, 2000, 0, 0],
    ]);
    expect(ev.map((e) => e.type)).toEqual(['long-blink']);
  });

  it('values inside the hysteresis band do not toggle state', () => {
    const ev = run([
      [0, 200, 0, 0],
      [200, 1200, 0.42, 0.42],
      [1200, 1500, 0, 0],
    ]);
    expect(ev).toEqual([]);
  });

  it('detects a wink of one eye', () => {
    const ev = run([
      [0, 200, 0, 0],
      [200, 500, 0.9, 0],
      [500, 900, 0, 0],
    ]);
    expect(ev).toEqual([{ type: 'wink', side: 'left' }]);
  });

  it('reset drops a pending episode', () => {
    const det = new BlinkDetector();
    const out: BlinkEvent[] = [];
    det.update(0.9, 0.9, 0, out);
    det.update(0.9, 0.9, 100, out);
    expect(det.bothClosed).toBe(true);
    det.reset();
    expect(det.bothClosed).toBe(false);
    det.update(0, 0, 200, out);
    expect(out).toEqual([]);
  });
});
