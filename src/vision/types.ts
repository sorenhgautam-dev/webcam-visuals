// Contract between the camera, the vision worker and the main thread.
// All landmark coordinates are MediaPipe image space (x right, y down, [0, 1],
// not mirrored). Times are main-thread performance.now() milliseconds.

export interface RawHand {
  /** 21 landmarks as x, y, z triples. */
  landmarks: Float32Array;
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

export interface VisionPacket {
  frameId: number;
  /** When the frame was captured on the main thread. */
  captureTime: number;
  /** Time spent inside the worker running both models. */
  inferenceMs: number;
  width: number;
  height: number;
  hands: RawHand[];
  face: RawFace | null;
}

export interface VisionAssets {
  wasmLoaderPath: string;
  wasmBinaryPath: string;
  handModelPath: string;
  faceModelPath: string;
}

export type Delegate = 'GPU' | 'CPU';

export type WorkerIn =
  | { type: 'init'; assets: VisionAssets; preferGpu: boolean }
  | { type: 'frame'; frameId: number; captureTime: number; bitmap: ImageBitmap }
  | { type: 'dispose' };

export type WorkerOut =
  | { type: 'ready'; delegate: Delegate }
  | { type: 'result'; packet: VisionPacket }
  | { type: 'skipped'; frameId: number }
  | { type: 'error'; message: string; fatal: boolean };
