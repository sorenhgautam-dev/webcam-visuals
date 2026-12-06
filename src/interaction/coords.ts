// Coordinate conventions, used everywhere:
// - Image space: MediaPipe output, x right and y down in [0, 1], NOT mirrored.
// - Screen space (u, v): mirrored image space, so the scene moves like a mirror.
//   u = 1 - x, v = y, both in [0, 1], origin top-left.
// - World space: the organism sits at the origin, the camera looks down -z,
//   and +y is up. Screen space maps onto the z = 0 plane.

export interface ViewExtent {
  halfWidth: number;
  halfHeight: number;
}

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export function imageToScreen(x: number, y: number): { u: number; v: number } {
  return { u: 1 - x, v: y };
}

/** Visible half-extent of the z = 0 plane for a perspective camera. */
export function viewExtentAt(distance: number, fovDeg: number, aspect: number): ViewExtent {
  const halfHeight = Math.tan((fovDeg * Math.PI) / 360) * distance;
  return { halfWidth: halfHeight * aspect, halfHeight };
}

export function screenToWorld<T extends Vec3Like>(u: number, v: number, z: number, view: ViewExtent, out: T): T {
  out.x = (u * 2 - 1) * view.halfWidth;
  out.y = (1 - v * 2) * view.halfHeight;
  out.z = z;
  return out;
}

export function worldToScreen(x: number, y: number, view: ViewExtent): { u: number; v: number } {
  return { u: (x / view.halfWidth + 1) / 2, v: (1 - y / view.halfHeight) / 2 };
}

/** World xy to the fluid simulation's uv space (the domain spans -halfSize..halfSize). */
export function worldToFluidUV(x: number, y: number, halfSize: number): { u: number; v: number } {
  return { u: x / (2 * halfSize) + 0.5, v: y / (2 * halfSize) + 0.5 };
}

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Exponential approach that is frame-rate independent: rate is in 1/seconds. */
export const approach = (current: number, target: number, rate: number, dt: number): number =>
  current + (target - current) * (1 - Math.exp(-rate * dt));

export const wrapAngle = (a: number): number => {
  let r = a;
  while (r > Math.PI) r -= 2 * Math.PI;
  while (r < -Math.PI) r += 2 * Math.PI;
  return r;
};
