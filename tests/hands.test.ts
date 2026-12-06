import { describe, expect, it } from 'vitest';
import { config } from '../src/app/config';
import { HandSlot, assignHands, type HandEvent } from '../src/input/hands';
import { TwoHandTracker, type TwoHandEvent } from '../src/input/twoHands';
import { VIEW, frames, makeHand } from './helpers';

describe('assignHands', () => {
  it('swaps MediaPipe labels for raw (unmirrored) frames by default', () => {
    expect(config.hands.swapLabels).toBe(true);
    const a = makeHand({ label: 'Left', cx: 0.3 });
    const b = makeHand({ label: 'Right', cx: 0.7 });
    const r = assignHands([a, b]);
    expect(r.right).toBe(a);
    expect(r.left).toBe(b);
  });

  it('breaks a same-label tie by screen position', () => {
    // Image x 0.8 is screen u 0.2: the user's left side of the mirrored view.
    const a = makeHand({ label: 'Left', cx: 0.8, score: 0.9 });
    const b = makeHand({ label: 'Left', cx: 0.2, score: 0.8 });
    const r = assignHands([a, b]);
    expect(r.left).toBe(a);
    expect(r.right).toBe(b);
  });

  it('keeps at most the two most confident detections', () => {
    const hands = [makeHand({ score: 0.2, label: 'Left' }), makeHand({ score: 0.9, label: 'Right' }), makeHand({ score: 0.8, label: 'Left' })];
    const r = assignHands(hands);
    expect(r.left?.score).toBe(0.9);
    expect(r.right?.score).toBe(0.8);
  });
});

describe('HandSlot', () => {
  it('ramps confidence in after reacquisition', () => {
    const slot = new HandSlot('right');
    const ev: HandEvent[] = [];
    slot.ingest(makeHand(), 1000, 1, VIEW, ev);
    expect(ev[0]).toEqual({ type: 'found', side: 'right' });
    expect(slot.state.confidence).toBe(0);
    slot.ingest(makeHand(), 1000 + config.hands.rampSeconds * 1000, 1, VIEW, ev);
    expect(slot.state.confidence).toBeCloseTo(0.95, 5);
  });

  it('starts and ends a pinch with hysteresis', () => {
    const slot = new HandSlot('left');
    const ev: HandEvent[] = [];
    const feed = (pinch: number, times: number[]): void => times.forEach((t) => slot.ingest(makeHand({ pinch }), t, 1, VIEW, ev));
    feed(0.8, frames(15, 0));
    expect(ev.some((e) => e.type === 'pinch-start')).toBe(false);
    feed(0.12, frames(15, 500));
    expect(ev.filter((e) => e.type === 'pinch-start')).toHaveLength(1);
    expect(slot.state.pinching).toBe(true);
    // Inside the band: still pinching.
    feed(0.38, frames(20, 1000));
    expect(slot.state.pinching).toBe(true);
    feed(0.8, frames(15, 1700));
    expect(ev.filter((e) => e.type === 'pinch-end')).toHaveLength(1);
    expect(slot.state.pinching).toBe(false);
  });

  it('releases a grab when the hand is lost', () => {
    const slot = new HandSlot('left');
    const ev: HandEvent[] = [];
    frames(20, 0).forEach((t) => slot.ingest(makeHand({ pinch: 0.1 }), t, 1, VIEW, ev));
    expect(slot.state.pinching).toBe(true);
    const lastSeen = slot.state.lastSeen;
    ev.length = 0;
    slot.decay(lastSeen + config.hands.holdMs - 10, ev);
    expect(ev).toEqual([]);
    slot.decay(lastSeen + config.hands.holdMs + 10, ev);
    expect(ev.map((e) => e.type)).toEqual(['pinch-end', 'lost']);
    expect(slot.state.present).toBe(false);
    // Confidence fades to zero rather than snapping.
    slot.decay(lastSeen + config.hands.holdMs + config.hands.fadeMs / 2, ev);
    expect(slot.state.confidence).toBeGreaterThan(0);
    slot.decay(lastSeen + config.hands.holdMs + config.hands.fadeMs + 1, ev);
    expect(slot.state.confidence).toBe(0);
  });

  it('places the palm in mirrored screen space', () => {
    const slot = new HandSlot('right');
    const ev: HandEvent[] = [];
    // Image x = 0.2 (left of the raw frame) is the right side of the mirrored view.
    frames(10, 0).forEach((t) => slot.ingest(makeHand({ cx: 0.2 }), t, 1, VIEW, ev));
    expect(slot.state.u).toBeGreaterThan(0.7);
    expect(slot.state.world.x).toBeGreaterThan(0);
  });
});

describe('TwoHandTracker', () => {
  const present = (slot: HandSlot, cx: number, t: number): void => {
    slot.ingest(makeHand({ cx }), t, 1, VIEW, []);
  };

  it('maps hand distance to expansion and detects a fast clap', () => {
    const L = new HandSlot('left');
    const R = new HandSlot('right');
    const two = new TwoHandTracker();
    const ev: TwoHandEvent[] = [];
    // Hold wide apart long enough for confidence to ramp in.
    for (const t of frames(12, 0)) {
      present(L, 0.85, t);
      present(R, 0.15, t);
      two.update(L.state, R.state, t, ev);
    }
    expect(two.state.active).toBe(true);
    const wide = two.state.expansion;
    // Snap the hands together quickly.
    for (const [i, t] of frames(8, 400, 16).entries()) {
      const gap = Math.max(0.01, 0.35 - i * 0.06);
      present(L, 0.5 + gap, t);
      present(R, 0.5 - gap, t);
      two.update(L.state, R.state, t, ev);
    }
    expect(two.state.expansion).toBeLessThan(wide);
    expect(ev.some((e) => e.type === 'clap')).toBe(true);
  });

  it('is inactive with one hand', () => {
    const L = new HandSlot('left');
    const R = new HandSlot('right');
    const two = new TwoHandTracker();
    for (const t of frames(10, 0)) {
      present(L, 0.5, t);
      two.update(L.state, R.state, t, []);
    }
    expect(two.state.active).toBe(false);
    expect(two.state.expansion).toBe(0);
  });
});
