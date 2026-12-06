/// <reference lib="webworker" />
// Runs MediaPipe hand and face landmarking off the main thread. The main
// thread sends one ImageBitmap at a time (latest-frame policy: it never queues
// a second frame while one is in flight), and gets compact typed arrays back.
// Nothing here touches the network except loading the local model files.

import { FaceLandmarker, HandLandmarker, PoseLandmarker, type FaceLandmarkerResult, type HandLandmarkerResult, type PoseLandmarkerResult } from '@mediapipe/tasks-vision';
import { BLENDSHAPES, FACE_LANDMARK_COUNT, HAND_LANDMARK_COUNT, POSE_LANDMARK_COUNT } from './landmarks';
import type { Delegate, RawFace, RawHand, RawPose, VisionAssets, VisionPacket, WorkerIn, WorkerOut } from './types';

declare const self: DedicatedWorkerGlobalScope;

let hands: HandLandmarker | null = null;
let face: FaceLandmarker | null = null;
// The body model is optional: loaded the first time the tracking view asks for
// it, and run only while it is enabled.
let pose: PoseLandmarker | null = null;
let poseWanted = false;
let poseLoading = false;
let poseTick = 0;
let assetsInUse: VisionAssets | null = null;
let delegateInUse: Delegate = 'CPU';
let ready = false;
let busy = false;
let lastTimestamp = 0;

const post = (msg: WorkerOut, transfer: Transferable[] = []): void => self.postMessage(msg, transfer);

/**
 * MediaPipe clears self.ModuleFactory after creating each model, expecting to
 * re-run its loader script for the next one. In a module worker the loader is
 * loaded with import(), which is cached and never re-runs, so a second round of
 * model creation (the body model, or the CPU fallback) would fail with
 * "ModuleFactory not set". Restore it from the loader's default export first.
 */
async function ensureModuleFactory(loaderPath: string): Promise<void> {
  const g = self as unknown as { ModuleFactory?: unknown };
  if (g.ModuleFactory) return;
  const mod = (await import(/* @vite-ignore */ loaderPath)) as { default?: unknown };
  if (mod.default) g.ModuleFactory = mod.default;
}

async function create(assets: VisionAssets, delegate: Delegate): Promise<void> {
  await ensureModuleFactory(assets.wasmLoaderPath);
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
  assetsInUse = assets;
  delegateInUse = delegate;
  ready = true;
  post({ type: 'ready', delegate });
  if (poseWanted) void loadPose();
}

async function createPose(assets: VisionAssets, delegate: Delegate): Promise<PoseLandmarker> {
  await ensureModuleFactory(assets.wasmLoaderPath);
  return PoseLandmarker.createFromOptions(
    { wasmLoaderPath: assets.wasmLoaderPath, wasmBinaryPath: assets.wasmBinaryPath },
    {
      baseOptions: { modelAssetPath: assets.poseModelPath, delegate },
      runningMode: 'VIDEO',
      numPoses: 1,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
      outputSegmentationMasks: false,
      canvas: delegate === 'GPU' ? new OffscreenCanvas(1, 1) : undefined,
    },
  );
}

async function loadPose(): Promise<void> {
  if (pose || poseLoading || !assetsInUse) return;
  poseLoading = true;
  post({ type: 'pose-status', status: 'loading' });
  try {
    try {
      pose = await createPose(assetsInUse, delegateInUse);
    } catch (err) {
      if (delegateInUse !== 'GPU') throw err;
      pose = await createPose(assetsInUse, 'CPU');
    }
    post({ type: 'pose-status', status: poseWanted ? 'on' : 'off' });
  } catch (err) {
    post({ type: 'pose-status', status: 'error', message: err instanceof Error ? err.message : String(err) });
  } finally {
    poseLoading = false;
  }
}

function setPose(enabled: boolean): void {
  poseWanted = enabled;
  if (enabled && !pose) {
    void loadPose();
    return;
  }
  if (!poseLoading) post({ type: 'pose-status', status: enabled ? 'on' : 'off' });
}

function convertPose(r: PoseLandmarkerResult): RawPose | null {
  const lm = r.landmarks[0];
  if (!lm || lm.length < POSE_LANDMARK_COUNT) return null;
  const landmarks = new Float32Array(POSE_LANDMARK_COUNT * 4);
  for (let j = 0; j < POSE_LANDMARK_COUNT; j++) {
    const p = lm[j]!;
    landmarks[j * 4] = p.x;
    landmarks[j * 4 + 1] = p.y;
    landmarks[j * 4 + 2] = p.z;
    landmarks[j * 4 + 3] = p.visibility ?? 0;
  }
  return { landmarks };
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
    // Every other frame: a body moves slower than fingers, and this halves the
    // body model's cost to hand and face tracking.
    const runPose = poseWanted && pose !== null && poseTick++ % 2 === 0;
    const pr = runPose ? pose!.detectForVideo(bitmap, ts) : null;
    const packet: VisionPacket = {
      frameId,
      captureTime,
      inferenceMs: performance.now() - t0,
      width: bitmap.width,
      height: bitmap.height,
      hands: convertHands(hr),
      face: convertFace(fr),
      poseRan: runPose,
      pose: pr ? convertPose(pr) : null,
    };
    const transfer: Transferable[] = packet.hands.map((h) => h.landmarks.buffer);
    if (packet.face) {
      transfer.push(packet.face.landmarks.buffer, packet.face.blendshapes.buffer);
      if (packet.face.matrix) transfer.push(packet.face.matrix.buffer);
    }
    if (packet.pose) transfer.push(packet.pose.landmarks.buffer);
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
    pose?.close();
  } catch {
    /* already closed */
  }
  hands = null;
  face = null;
  pose = null;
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
    case 'pose':
      setPose(msg.enabled);
      break;
    case 'dispose':
      disposeModels();
      self.close();
      break;
  }
};
