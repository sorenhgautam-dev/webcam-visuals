/// <reference lib="webworker" />
// Runs MediaPipe landmarking off the main thread. Each worker has one job (its
// role): 'hands' runs the hand model; 'face' runs the face model, plus the body
// model while the tracking view asks for it. The main thread runs several of
// these side by side (see VisionClient) and sends each one ImageBitmap at a time
// (latest-frame policy: never a second frame while one is in flight); results
// come back as compact typed arrays. Nothing here touches the network except
// loading the local model files.

import { FaceLandmarker, HandLandmarker, PoseLandmarker, type FaceLandmarkerResult, type HandLandmarkerResult, type PoseLandmarkerResult } from '@mediapipe/tasks-vision';
import { BLENDSHAPES, FACE_LANDMARK_COUNT, HAND_LANDMARK_COUNT, POSE_LANDMARK_COUNT } from './landmarks';
import type { Delegate, FacePacket, HandPacket, RawFace, RawHand, RawPose, VisionAssets, WorkerIn, WorkerOut, WorkerRole } from './types';

declare const self: DedicatedWorkerGlobalScope;

let role: WorkerRole = 'hands';
let hands: HandLandmarker | null = null;
let face: FaceLandmarker | null = null;
// The body model is optional: loaded the first time the tracking view asks for
// it, and run only while it is enabled (face worker only).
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

const fileset = (a: VisionAssets): { wasmLoaderPath: string; wasmBinaryPath: string } => ({ wasmLoaderPath: a.wasmLoaderPath, wasmBinaryPath: a.wasmBinaryPath });
// The GPU delegate needs a WebGL context; in a worker that has to be an OffscreenCanvas.
const canvasFor = (delegate: Delegate): OffscreenCanvas | undefined => (delegate === 'GPU' ? new OffscreenCanvas(1, 1) : undefined);

async function create(assets: VisionAssets, delegate: Delegate): Promise<void> {
  await ensureModuleFactory(assets.wasmLoaderPath);
  if (role === 'hands') {
    hands = await HandLandmarker.createFromOptions(fileset(assets), {
      baseOptions: { modelAssetPath: assets.handModelPath, delegate },
      runningMode: 'VIDEO',
      numHands: 2,
      minHandDetectionConfidence: 0.6,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
      canvas: canvasFor(delegate),
    });
  } else {
    face = await FaceLandmarker.createFromOptions(fileset(assets), {
      baseOptions: { modelAssetPath: assets.faceModelPath, delegate },
      runningMode: 'VIDEO',
      numFaces: 1,
      minFaceDetectionConfidence: 0.5,
      minFacePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
      canvas: canvasFor(delegate),
    });
  }
}

async function init(r: WorkerRole, assets: VisionAssets, preferGpu: boolean): Promise<void> {
  role = r;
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
  return PoseLandmarker.createFromOptions(fileset(assets), {
    baseOptions: { modelAssetPath: assets.poseModelPath, delegate },
    runningMode: 'VIDEO',
    numPoses: 1,
    minPoseDetectionConfidence: 0.5,
    minPosePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
    outputSegmentationMasks: false,
    canvas: canvasFor(delegate),
  });
}

async function loadPose(): Promise<void> {
  if (role !== 'face' || pose || poseLoading || !assetsInUse) return;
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
  if (!ready) return;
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
    const wl = r.worldLandmarks[i];
    let world: Float32Array | undefined;
    if (wl && wl.length >= HAND_LANDMARK_COUNT) {
      world = new Float32Array(HAND_LANDMARK_COUNT * 3);
      for (let j = 0; j < HAND_LANDMARK_COUNT; j++) {
        const p = wl[j]!;
        world[j * 3] = p.x;
        world[j * 3 + 1] = p.y;
        world[j * 3 + 2] = p.z;
      }
    }
    const cat = r.handedness[i]?.[0];
    out.push({ landmarks: arr, world, label: cat?.categoryName === 'Left' ? 'Left' : 'Right', score: cat?.score ?? 0 });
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

function processHands(bitmap: ImageBitmap, frameId: number, captureTime: number, ts: number): void {
  const t0 = performance.now();
  const result = convertHands(hands!.detectForVideo(bitmap, ts));
  const packet: HandPacket = { kind: 'hands', frameId, captureTime, inferenceMs: performance.now() - t0, width: bitmap.width, height: bitmap.height, hands: result };
  const transfer: Transferable[] = [];
  for (const h of result) {
    transfer.push(h.landmarks.buffer);
    if (h.world) transfer.push(h.world.buffer);
  }
  post({ type: 'result', packet }, transfer);
}

function processFace(bitmap: ImageBitmap, frameId: number, captureTime: number, ts: number): void {
  const t0 = performance.now();
  const fr = convertFace(face!.detectForVideo(bitmap, ts));
  const t1 = performance.now();
  // Every other frame: a body moves slower than a face, and this halves the
  // body model's cost to face tracking.
  const runPose = poseWanted && pose !== null && poseTick++ % 2 === 0;
  const pr = runPose ? convertPose(pose!.detectForVideo(bitmap, ts)) : null;
  const t2 = performance.now();
  const packet: FacePacket = {
    kind: 'face',
    frameId,
    captureTime,
    inferenceMs: t2 - t0,
    faceMs: t1 - t0,
    poseMs: runPose ? t2 - t1 : 0,
    width: bitmap.width,
    height: bitmap.height,
    face: fr,
    poseRan: runPose,
    pose: pr,
  };
  const transfer: Transferable[] = [];
  if (fr) {
    transfer.push(fr.landmarks.buffer, fr.blendshapes.buffer);
    if (fr.matrix) transfer.push(fr.matrix.buffer);
  }
  if (pr) transfer.push(pr.landmarks.buffer);
  post({ type: 'result', packet }, transfer);
}

function process(msg: Extract<WorkerIn, { type: 'frame' }>): void {
  const { bitmap, frameId, captureTime } = msg;
  if (!ready || busy || (role === 'hands' ? !hands : !face)) {
    bitmap.close();
    post({ type: 'skipped', frameId });
    return;
  }
  busy = true;
  try {
    // MediaPipe requires strictly increasing timestamps per task.
    const ts = Math.max(lastTimestamp + 1, Math.round(captureTime));
    lastTimestamp = ts;
    if (role === 'hands') processHands(bitmap, frameId, captureTime, ts);
    else processFace(bitmap, frameId, captureTime, ts);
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
      init(msg.role, msg.assets, msg.preferGpu).catch((err: unknown) => {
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
