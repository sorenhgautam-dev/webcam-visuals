/// <reference lib="webworker" />
// Runs MediaPipe hand and face landmarking off the main thread. The main
// thread sends one ImageBitmap at a time (latest-frame policy: it never queues
// a second frame while one is in flight), and gets compact typed arrays back.
// Nothing here touches the network except loading the local model files.

import { FaceLandmarker, HandLandmarker, type FaceLandmarkerResult, type HandLandmarkerResult } from '@mediapipe/tasks-vision';
import { BLENDSHAPES, FACE_LANDMARK_COUNT, HAND_LANDMARK_COUNT } from './landmarks';
import type { Delegate, RawFace, RawHand, VisionAssets, VisionPacket, WorkerIn, WorkerOut } from './types';

declare const self: DedicatedWorkerGlobalScope;

let hands: HandLandmarker | null = null;
let face: FaceLandmarker | null = null;
let ready = false;
let busy = false;
let lastTimestamp = 0;

const post = (msg: WorkerOut, transfer: Transferable[] = []): void => self.postMessage(msg, transfer);

async function create(assets: VisionAssets, delegate: Delegate): Promise<void> {
  const fileset = { wasmLoaderPath: assets.wasmLoaderPath, wasmBinaryPath: assets.wasmBinaryPath };
  // The GPU delegate needs a WebGL context; in a worker that has to be an OffscreenCanvas.
  const canvas = (): OffscreenCanvas | undefined => (delegate === 'GPU' ? new OffscreenCanvas(1, 1) : undefined);
  const [h, f] = await Promise.all([
    HandLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: assets.handModelPath, delegate },
      runningMode: 'VIDEO',
      numHands: 2,
      minHandDetectionConfidence: 0.6,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
      canvas: canvas(),
    }),
    FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: assets.faceModelPath, delegate },
      runningMode: 'VIDEO',
      numFaces: 1,
      minFaceDetectionConfidence: 0.5,
      minFacePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
      canvas: canvas(),
    }),
  ]);
  hands = h;
  face = f;
}

async function init(assets: VisionAssets, preferGpu: boolean): Promise<void> {
  let delegate: Delegate = preferGpu && typeof OffscreenCanvas !== 'undefined' ? 'GPU' : 'CPU';
  try {
    await create(assets, delegate);
  } catch (err) {
    if (delegate !== 'GPU') throw err;
    // Some GPUs or drivers can't run the GPU delegate in a worker. CPU (XNNPACK) still runs in real time.
    disposeModels();
    delegate = 'CPU';
    await create(assets, delegate);
  }
  ready = true;
  post({ type: 'ready', delegate });
}

function convertHands(r: HandLandmarkerResult): RawHand[] {
  const out: RawHand[] = [];
  r.landmarks.forEach((lm, i) => {
    if (lm.length < HAND_LANDMARK_COUNT) return;
    const arr = new Float32Array(HAND_LANDMARK_COUNT * 3);
    for (let j = 0; j < HAND_LANDMARK_COUNT; j++) {
      const p = lm[j]!;
      arr[j * 3] = p.x;
      arr[j * 3 + 1] = p.y;
      arr[j * 3 + 2] = p.z;
    }
    const cat = r.handedness[i]?.[0];
    out.push({ landmarks: arr, label: cat?.categoryName === 'Left' ? 'Left' : 'Right', score: cat?.score ?? 0 });
  });
  return out;
}

function convertFace(r: FaceLandmarkerResult): RawFace | null {
  const lm = r.faceLandmarks[0];
  if (!lm || lm.length < FACE_LANDMARK_COUNT) return null;
  const landmarks = new Float32Array(FACE_LANDMARK_COUNT * 3);
  for (let j = 0; j < FACE_LANDMARK_COUNT; j++) {
    const p = lm[j]!;
    landmarks[j * 3] = p.x;
    landmarks[j * 3 + 1] = p.y;
    landmarks[j * 3 + 2] = p.z;
  }
  const blendshapes = new Float32Array(BLENDSHAPES.length);
  for (const c of r.faceBlendshapes[0]?.categories ?? []) {
    if (c.index >= 0 && c.index < blendshapes.length) blendshapes[c.index] = c.score;
  }
  const m = r.facialTransformationMatrixes[0];
  const matrix = m && m.data.length === 16 ? Float32Array.from(m.data) : null;
  return { landmarks, blendshapes, matrix };
}

function process(msg: Extract<WorkerIn, { type: 'frame' }>): void {
  const { bitmap, frameId, captureTime } = msg;
  if (!ready || busy || !hands || !face) {
    bitmap.close();
    post({ type: 'skipped', frameId });
    return;
  }
  busy = true;
  try {
    // MediaPipe requires strictly increasing timestamps per task.
    const ts = Math.max(lastTimestamp + 1, Math.round(captureTime));
    lastTimestamp = ts;
    const t0 = performance.now();
    const hr = hands.detectForVideo(bitmap, ts);
    const fr = face.detectForVideo(bitmap, ts);
    const packet: VisionPacket = {
      frameId,
      captureTime,
      inferenceMs: performance.now() - t0,
      width: bitmap.width,
      height: bitmap.height,
      hands: convertHands(hr),
      face: convertFace(fr),
    };
    const transfer: Transferable[] = packet.hands.map((h) => h.landmarks.buffer);
    if (packet.face) {
      transfer.push(packet.face.landmarks.buffer, packet.face.blendshapes.buffer);
      if (packet.face.matrix) transfer.push(packet.face.matrix.buffer);
    }
    post({ type: 'result', packet }, transfer);
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err), fatal: false });
  } finally {
    bitmap.close();
    busy = false;
  }
}

function disposeModels(): void {
  try {
    hands?.close();
    face?.close();
  } catch {
    /* already closed */
  }
  hands = null;
  face = null;
  ready = false;
}

self.onmessage = (e: MessageEvent<WorkerIn>): void => {
  const msg = e.data;
  switch (msg.type) {
    case 'init':
      init(msg.assets, msg.preferGpu).catch((err: unknown) => {
        post({ type: 'error', message: err instanceof Error ? err.message : String(err), fatal: true });
      });
      break;
    case 'frame':
      process(msg);
      break;
    case 'dispose':
      disposeModels();
      self.close();
      break;
  }
};
