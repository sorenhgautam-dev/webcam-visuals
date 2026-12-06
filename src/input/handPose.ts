import { HAND } from '../vision/landmarks';

// A display label for the tracking view, derived from the real landmarks. It
// drives nothing in the experience: gestures use the continuous signals.

/** Mirrored (u, v) pairs, 21 points. A finger is extended when its tip is farther from the wrist than its middle joint. */
export function extendedFingers(points: Float32Array): { thumb: boolean; index: boolean; middle: boolean; ring: boolean; pinky: boolean } {
  const d = (a: number, b: number): number => Math.hypot(points[a * 2]! - points[b * 2]!, points[a * 2 + 1]! - points[b * 2 + 1]!);
  const w = HAND.WRIST;
  const ext = (tip: number, pip: number): boolean => d(tip, w) > d(pip, w) * 1.12;
  return {
    // Thumb: tip farther from the pinky knuckle than its own middle joint is.
    thumb: d(HAND.THUMB_TIP, HAND.PINKY_MCP) > d(3, HAND.PINKY_MCP) * 1.05,
    index: ext(HAND.INDEX_TIP, 6),
    middle: ext(HAND.MIDDLE_TIP, 10),
    ring: ext(HAND.RING_TIP, 14),
    pinky: ext(HAND.PINKY_TIP, 18),
  };
}

export function handPoseLabel(points: Float32Array, pinching: boolean): string {
  if (pinching) return 'Pinch';
  const f = extendedFingers(points);
  const n = [f.index, f.middle, f.ring, f.pinky].filter(Boolean).length;
  if (n === 4) return f.thumb ? 'Open palm' : 'Flat hand';
  if (n === 0) return f.thumb ? 'Thumb out' : 'Fist';
  if (n === 1 && f.index) return 'Point';
  if (n === 2 && f.index && f.middle) return 'Peace';
  if (n === 1 && f.pinky && f.thumb) return 'Call me';
  if (n === 2 && f.index && f.pinky) return 'Rock';
  return 'Relaxed';
}
