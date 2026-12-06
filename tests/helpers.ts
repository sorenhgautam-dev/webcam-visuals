import { HAND, HAND_LANDMARK_COUNT } from '../src/vision/landmarks';
import type { RawHand } from '../src/vision/types';
import { viewExtentAt } from '../src/interaction/coords';

export const VIEW = viewExtentAt(8, 35, 4 / 3);

export interface HandSpec {
  /** Middle-finger MCP in image space (unmirrored). */
  cx?: number;
  cy?: number;
  /** Wrist to middle MCP distance, image units. */
  size?: number;
  /** Thumb-index distance divided by size. */
  pinch?: number;
  label?: 'Left' | 'Right';
  score?: number;
}

/** A synthetic, upright, open hand. Image aspect is taken as 1. */
export function makeHand(spec: HandSpec = {}): RawHand {
  const { cx = 0.5, cy = 0.5, size = 0.12, pinch = 0.8, label = 'Right', score = 0.95 } = spec;
  const L = new Float32Array(HAND_LANDMARK_COUNT * 3);
  const set = (i: number, x: number, y: number): void => {
    L[i * 3] = x;
    L[i * 3 + 1] = y;
    L[i * 3 + 2] = 0;
  };
  // Fill everything at the palm first so unspecified joints are sane.
  for (let i = 0; i < HAND_LANDMARK_COUNT; i++) set(i, cx, cy);
  set(HAND.WRIST, cx, cy + size);
  set(HAND.MIDDLE_MCP, cx, cy);
  set(HAND.INDEX_MCP, cx - 0.3 * size, cy);
  set(HAND.RING_MCP, cx + 0.15 * size, cy);
  set(HAND.PINKY_MCP, cx + 0.3 * size, cy);
  for (const tip of [HAND.INDEX_TIP, HAND.MIDDLE_TIP, HAND.RING_TIP, HAND.PINKY_TIP]) set(tip, cx, cy - 1.2 * size);
  // Thumb tip sits `pinch * size` to the left of the index tip.
  set(HAND.INDEX_TIP, cx - 0.2 * size, cy - 0.6 * size);
  set(HAND.THUMB_TIP, cx - 0.2 * size - pinch * size, cy - 0.6 * size);
  return { landmarks: L, label, score };
}

/** Feed a hand slot at a fixed rate and collect every event. */
export function frames(count: number, startMs: number, stepMs = 33): number[] {
  return Array.from({ length: count }, (_, i) => startMs + i * stepMs);
}
