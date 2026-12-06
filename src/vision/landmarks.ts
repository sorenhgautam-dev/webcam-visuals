// MediaPipe landmark indices and blendshape names used by this project.

export const HAND = {
  WRIST: 0,
  THUMB_TIP: 4,
  INDEX_MCP: 5,
  INDEX_TIP: 8,
  MIDDLE_MCP: 9,
  MIDDLE_TIP: 12,
  RING_MCP: 13,
  RING_TIP: 16,
  PINKY_MCP: 17,
  PINKY_TIP: 20,
} as const;

export const HAND_LANDMARK_COUNT = 21;

export const HAND_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20], [0, 17],
];

// Body (pose) landmarks, named from the subject's point of view.
export const POSE = {
  NOSE: 0,
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
  LEFT_HIP: 23,
  RIGHT_HIP: 24,
} as const;

export const POSE_LANDMARK_COUNT = 33;

/** Limb connections, grouped by the subject's side (the torso centre line is drawn separately). */
export const POSE_LIMBS: { left: ReadonlyArray<readonly [number, number]>; right: ReadonlyArray<readonly [number, number]>; across: ReadonlyArray<readonly [number, number]> } = {
  left: [[11, 13], [13, 15], [15, 19], [11, 23], [23, 25], [25, 27], [27, 29], [29, 31]],
  right: [[12, 14], [14, 16], [16, 20], [12, 24], [24, 26], [26, 28], [28, 30], [30, 32]],
  across: [[11, 12], [23, 24]],
};

// Face mesh indices, named from the subject's point of view. In the raw
// (unmirrored) camera image the subject's right eye appears on the left.
export const FACE = {
  RIGHT_EYE: { outer: 33, inner: 133, top: 159, bottom: 145, iris: 468 },
  LEFT_EYE: { inner: 362, outer: 263, top: 386, bottom: 374, iris: 473 },
  NOSE_TIP: 1,
} as const;

export const FACE_LANDMARK_COUNT = 478;

// The 52 blendshape categories MediaPipe's Face Landmarker emits, in its order.
export const BLENDSHAPES = [
  '_neutral', 'browDownLeft', 'browDownRight', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight',
  'cheekPuff', 'cheekSquintLeft', 'cheekSquintRight', 'eyeBlinkLeft', 'eyeBlinkRight',
  'eyeLookDownLeft', 'eyeLookDownRight', 'eyeLookInLeft', 'eyeLookInRight', 'eyeLookOutLeft',
  'eyeLookOutRight', 'eyeLookUpLeft', 'eyeLookUpRight', 'eyeSquintLeft', 'eyeSquintRight',
  'eyeWideLeft', 'eyeWideRight', 'jawForward', 'jawLeft', 'jawOpen', 'jawRight', 'mouthClose',
  'mouthDimpleLeft', 'mouthDimpleRight', 'mouthFrownLeft', 'mouthFrownRight', 'mouthFunnel',
  'mouthLeft', 'mouthLowerDownLeft', 'mouthLowerDownRight', 'mouthPressLeft', 'mouthPressRight',
  'mouthPucker', 'mouthRight', 'mouthRollLower', 'mouthRollUpper', 'mouthShrugLower',
  'mouthShrugUpper', 'mouthSmileLeft', 'mouthSmileRight', 'mouthStretchLeft', 'mouthStretchRight',
  'mouthUpperUpLeft', 'mouthUpperUpRight', 'noseSneerLeft', 'noseSneerRight',
] as const;

export type BlendshapeName = (typeof BLENDSHAPES)[number];

export const BS: Readonly<Record<BlendshapeName, number>> = Object.fromEntries(
  BLENDSHAPES.map((name, i) => [name, i]),
) as Record<BlendshapeName, number>;
