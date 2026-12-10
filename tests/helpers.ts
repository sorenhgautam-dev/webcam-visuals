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
  /** Fingers curled into a fist (thumb stays clear of the index tip, so it is not a pinch). */
  fist?: boolean;
  /** Include MediaPipe-style world landmarks (metres). Default true. */
  world?: boolean;
  /** 0..1: fingers shrink toward the palm in the image only, as when the hand turns toward the camera. */
  foreshorten?: number;
  /** Override the thumb-index ratio in the world landmarks only (image keeps `pinch`). */
  worldPinch?: number;
  /** Pointing: the index finger stays extended, the other fingers curl. */
  point?: boolean;
}

/** A synthetic, upright, open hand. Image aspect is taken as 1. */
export function makeHand(spec: HandSpec = {}): RawHand {
  const { cx = 0.5, cy = 0.5, size = 0.12, pinch = 0.8, label = 'Right', score = 0.95, fist = false, world = true, foreshorten = 0, worldPinch, point = false } = spec;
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
  const curled = fist || point;
  const tipY = curled ? cy - 0.1 * size : cy - 1.2 * size;
  for (const tip of [HAND.INDEX_TIP, HAND.MIDDLE_TIP, HAND.RING_TIP, HAND.PINKY_TIP]) set(tip, cx, tipY);
  // Thumb tip sits `pinch * size` to the left of the index tip.
  const indexY = fist ? cy - 0.1 * size : point ? cy - 1.1 * size : cy - 0.6 * size;
  set(HAND.INDEX_TIP, cx - 0.2 * size, indexY);
  set(HAND.THUMB_TIP, cx - 0.2 * size - pinch * size, indexY);
  // World landmarks: the same shape in metres around the hand centre (wrist to
  // middle knuckle 9 cm), before any image-only foreshortening.
  let W: Float32Array | undefined;
  if (world) {
    W = new Float32Array(HAND_LANDMARK_COUNT * 3);
    const k = 0.09 / size;
    for (let i = 0; i < HAND_LANDMARK_COUNT; i++) {
      W[i * 3] = ((L[i * 3] ?? 0) - cx) * k;
      W[i * 3 + 1] = ((L[i * 3 + 1] ?? 0) - cy) * k;
    }
    if (worldPinch !== undefined) W[HAND.THUMB_TIP * 3] = (-0.2 * size - worldPinch * size) * k;
  }
  // Foreshortening (hand turned toward the camera): fingers shrink toward the
  // palm in the image only.
  if (foreshorten > 0) {
    for (let i = 1; i < HAND_LANDMARK_COUNT; i++) {
      L[i * 3] = cx + ((L[i * 3] ?? 0) - cx) * (1 - foreshorten);
      L[i * 3 + 1] = cy + ((L[i * 3 + 1] ?? 0) - cy) * (1 - foreshorten);
    }
  }
  return { landmarks: L, world: W, label, score };
}

/** Feed a hand slot at a fixed rate and collect every event. */
export function frames(count: number, startMs: number, stepMs = 33): number[] {
  return Array.from({ length: count }, (_, i) => startMs + i * stepMs);
}
