// Contract between the camera, the vision worker and the main thread.
// All landmark coordinates are MediaPipe image space (x right, y down, [0, 1],
// not mirrored). Times are main-thread performance.now() milliseconds.

export interface RawHand {
  /** 21 landmarks as x, y, z triples. */
  landmarks: Float32Array;
  /**
   * The same 21 landmarks in metres around the hand's centre (MediaPipe world
   * landmarks): true 3D shape, unaffected by distance or foreshortening.
   */
  world?: Float32Array;
  /** MediaPipe's label. It assumes a mirrored input, so for raw frames it is swapped. */
  label: 'Left' | 'Right';
  score: number;
}

export interface RawFace {
  /** 478 landmarks as x, y, z triples (468 mesh points + 10 iris points). */
  landmarks: Float32Array;
  /** 52 scores in BLENDSHAPES order. */
  blendshapes: Float32Array;
  /** 4x4 column-major facial transformation matrix, if the model returned one. */
  matrix: Float32Array | null;
}

export interface RawPose {
  /** 33 body landmarks as x, y, z, visibility quadruples. */
  landmarks: Float32Array;
}

/** The body model only runs while the tracking view is open. */
export type PoseStatus = 'off' | 'loading' | 'on' | 'error';

/**
 * Tracking runs in a small pool of workers with one job each: hand workers
 * (taking turns on alternate camera frames) and a face worker that also runs
 * the body model. Each sends its own result.
 */
export type WorkerRole = 'hands' | 'face';

export interface HandPacket {
  kind: 'hands';
  frameId: number;
  /** When the frame was captured, main-thread clock. */
  captureTime: number;
  /** Time spent inside the worker, ms. */
  inferenceMs: number;
  width: number;
  height: number;
  hands: RawHand[];
}

export interface FacePacket {
  kind: 'face';
  frameId: number;
  captureTime: number;
  inferenceMs: number;
  /** Face and body model time, ms (body 0 when it did not run). */
  faceMs: number;
  poseMs: number;
  width: number;
  height: number;
  face: RawFace | null;
  /** True when the body model ran on this frame (every other frame while enabled). */
  poseRan: boolean;
  /** The body, when poseRan and a person was found. */
  pose: RawPose | null;
}

export type VisionPacket = HandPacket | FacePacket;

export interface VisionAssets {
  wasmLoaderPath: string;
  wasmBinaryPath: string;
  handModelPath: string;
  faceModelPath: string;
  poseModelPath: string;
}

export type Delegate = 'GPU' | 'CPU';

export type WorkerIn =
  | { type: 'init'; role: WorkerRole; assets: VisionAssets; preferGpu: boolean }
  | { type: 'frame'; frameId: number; captureTime: number; bitmap: ImageBitmap }
  | { type: 'pose'; enabled: boolean }
  | { type: 'dispose' };

export type WorkerOut =
  | { type: 'ready'; delegate: Delegate }
  | { type: 'result'; packet: VisionPacket }
  | { type: 'skipped'; frameId: number }
  | { type: 'pose-status'; status: PoseStatus; message?: string }
  | { type: 'error'; message: string; fatal: boolean };
