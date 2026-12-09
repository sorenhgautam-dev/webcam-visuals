import wasmBinaryUrl from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url';
import wasmLoaderUrl from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url';
import type { Delegate, PoseStatus, VisionAssets, VisionPacket, WorkerIn, WorkerOut, WorkerRole } from './types';

// Main-thread side of the vision pipeline: a small pool of workers, each with
// one job, running side by side on separate cores.
//
//   hands × N  take turns on alternate camera frames, so hands update at the
//              camera's rate even though one inference takes longer than a
//              camera frame
//   face       the face model (and the body model while the tracking view asks)
//
// MediaPipe's WASM runs single-threaded, so this is how tracking uses more than
// one core. By default the models run on the CPU (XNNPACK): measured with the
// organism rendering, the GPU delegate has to share the GPU with the renderer
// and took 2–4× longer per inference. Each worker keeps the latest-frame
// policy: at most one frame in flight, newer frames are dropped, nothing queues.

export type VisionStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface StreamStats {
  /** Results per second (smoothed). */
  rate: number;
  /** Inference time inside the worker, ms (smoothed). */
  inferenceMs: number;
  /** Camera capture to result arrival on the main thread, ms (smoothed). */
  latencyMs: number;
  received: number;
}

export interface VisionStats {
  sent: number;
  /** Hand results received (the primary stream). */
  received: number;
  /** Camera frames no worker could take because all were still busy. */
  dropped: number;
  /** Frames a worker rejected or lost to the watchdog. */
  lost: number;
  /** Hand stream: results per second, inference and latency. */
  rate: number;
  inferenceMs: number;
  latencyMs: number;
  face: StreamStats;
  /** Per-model time inside the workers, ms (smoothed). */
  timings: { hands: number; face: number; pose: number };
}

export interface VisionOptions {
  /** Use the GPU delegate instead of the CPU. */
  gpu: boolean;
  /** Hand workers taking turns (1 or 2). */
  handWorkers: number;
}

interface Slot {
  role: WorkerRole;
  worker: Worker;
  ready: boolean;
  inFlight: boolean;
  inFlightSince: number;
}

const absolute = (path: string): string => new URL(path, self.location.href).href;

/** Faces and blinks need no more than ~30 updates a second; on a 60 fps camera this halves the face worker's load. */
const FACE_MIN_INTERVAL_MS = 30;

/**
 * Two hand workers by default. The core count can't decide this: Brave's
 * fingerprinting protection reports a random navigator.hardwareConcurrency
 * between 2 and the real value. Any machine that runs the organism's raymarch
 * has the cores; ?hands=1 opts down.
 */
export function defaultHandWorkers(): number {
  return 2;
}

const emptyStream = (): StreamStats => ({ rate: 0, inferenceMs: 0, latencyMs: 0, received: 0 });

export class VisionClient {
  status: VisionStatus = 'idle';
  /** GPU if any worker runs on the GPU, else CPU. */
  delegate: Delegate | null = null;
  error: string | null = null;
  /** Body model state; it only loads and runs while requested (the tracking view). */
  poseStatus: PoseStatus = 'off';
  poseError: string | null = null;
  private poseWanted = false;
  readonly stats: VisionStats = {
    sent: 0,
    received: 0,
    dropped: 0,
    lost: 0,
    rate: 0,
    inferenceMs: 0,
    latencyMs: 0,
    face: emptyStream(),
    timings: { hands: 0, face: 0, pose: 0 },
  };
  onResult: ((packet: VisionPacket, receivedAt: number) => void) | null = null;
  onStatus: ((status: VisionStatus) => void) | null = null;
  private slots: Slot[] = [];
  private nextHand = 0;
  private frameId = 0;
  private readonly hand = emptyStream();
  private handLastAt = 0;
  private faceLastAt = 0;
  private faceSentAt = 0;
  private generation = 0;

  /** Worker count by role, for display. */
  get workers(): { hands: number; face: number } {
    return { hands: this.slots.filter((s) => s.role === 'hands').length, face: this.slots.filter((s) => s.role === 'face').length };
  }

  init(options: VisionOptions): Promise<Delegate> {
    if (this.slots.length) this.dispose();
    this.setStatus('loading');
    const generation = ++this.generation;
    const base = import.meta.env.BASE_URL;
    const assets: VisionAssets = {
      wasmLoaderPath: absolute(wasmLoaderUrl),
      wasmBinaryPath: absolute(wasmBinaryUrl),
      handModelPath: absolute(`${base}models/hand_landmarker.task`),
      faceModelPath: absolute(`${base}models/face_landmarker.task`),
      poseModelPath: absolute(`${base}models/pose_landmarker_lite.task`),
    };
    const handCount = Math.max(1, Math.min(2, Math.round(options.handWorkers)));
    const roles: WorkerRole[] = [...Array.from({ length: handCount }, (): WorkerRole => 'hands'), 'face'];
    const started = roles.map((role, i) => this.spawn(role, i, assets, options.gpu, generation));
    return Promise.all(started)
      .then((delegates) => {
        if (generation !== this.generation) throw new Error('Tracking was restarted');
        this.delegate = delegates.includes('GPU') ? 'GPU' : 'CPU';
        this.setStatus('ready');
        if (this.poseWanted) this.sendPose(true);
        return this.delegate;
      })
      .catch((err: unknown) => {
        if (generation === this.generation) {
          this.error = err instanceof Error ? err.message : String(err);
          this.disposeWorkers();
          this.setStatus('error');
        }
        throw err;
      });
  }

  private spawn(role: WorkerRole, index: number, assets: VisionAssets, gpu: boolean, generation: number): Promise<Delegate> {
    const worker = new Worker(new URL('./vision.worker.ts', import.meta.url), { type: 'module', name: `vision-${role}-${index}` });
    const slot: Slot = { role, worker, ready: false, inFlight: false, inFlightSince: 0 };
    this.slots.push(slot);
    return new Promise<Delegate>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<WorkerOut>) => {
        if (generation !== this.generation) return;
        const msg = e.data;
        switch (msg.type) {
          case 'ready':
            slot.ready = true;
            resolve(msg.delegate);
            break;
          case 'pose-status':
            this.poseStatus = msg.status;
            this.poseError = msg.message ?? null;
            if (msg.status === 'error') console.warn('[vision] body model failed to load:', msg.message);
            break;
          case 'result':
            this.handleResult(slot, msg.packet);
            break;
          case 'skipped':
            slot.inFlight = false;
            this.stats.lost += 1;
            break;
          case 'error':
            if (msg.fatal) reject(new Error(msg.message));
            else {
              slot.inFlight = false;
              this.stats.lost += 1;
              console.warn(`[vision:${role}]`, msg.message);
            }
            break;
        }
      };
      worker.onerror = (e) => reject(new Error(e.message || 'A tracking worker failed to start'));
      worker.postMessage({ type: 'init', role, assets, preferGpu: gpu } satisfies WorkerIn);
    });
  }

  /** Turn the body model on or off. It loads on first use (about 6 MB, served locally). */
  setPose(enabled: boolean): void {
    this.poseWanted = enabled;
    if (this.status === 'ready') this.sendPose(enabled);
  }

  private sendPose(enabled: boolean): void {
    for (const s of this.slots) if (s.role === 'face') s.worker.postMessage({ type: 'pose', enabled } satisfies WorkerIn);
  }

  /** True when some worker could take a frame right now. */
  get idle(): boolean {
    return this.status === 'ready' && this.slots.some((s) => s.ready && !s.inFlight);
  }

  /**
   * Offer a camera frame. Each idle worker that wants it gets it: the next hand
   * worker in turn, and the face worker. Returns false (and counts a drop) when
   * every worker is still busy: the newest frame always wins, nothing queues.
   */
  submit(video: HTMLVideoElement, captureTime: number): boolean {
    if (this.status !== 'ready') return false;
    if (video.readyState < 2 || video.videoWidth === 0) return false;
    const now = performance.now();
    for (const s of this.slots) {
      // Watchdog: if a worker lost a frame without answering, don't stall forever.
      if (s.inFlight && now - s.inFlightSince > 2000) {
        s.inFlight = false;
        this.stats.lost += 1;
      }
    }
    const targets: Slot[] = [];
    const hands = this.slots.filter((s) => s.role === 'hands');
    for (let k = 0; k < hands.length; k++) {
      const i = (this.nextHand + k) % hands.length;
      const s = hands[i]!;
      if (s.ready && !s.inFlight) {
        targets.push(s);
        this.nextHand = (i + 1) % hands.length;
        break;
      }
    }
    if (now - this.faceSentAt >= FACE_MIN_INTERVAL_MS) {
      for (const s of this.slots) {
        if (s.role === 'face' && s.ready && !s.inFlight) {
          targets.push(s);
          this.faceSentAt = now;
        }
      }
    }
    if (!targets.length) {
      this.stats.dropped += 1;
      return false;
    }
    const frameId = ++this.frameId;
    for (const s of targets) this.send(s, video, frameId, captureTime, now);
    return true;
  }

  private send(slot: Slot, video: HTMLVideoElement, frameId: number, captureTime: number, now: number): void {
    slot.inFlight = true;
    slot.inFlightSince = now;
    const generation = this.generation;
    createImageBitmap(video)
      .then((bitmap) => {
        if (generation !== this.generation) {
          bitmap.close();
          return;
        }
        this.stats.sent += 1;
        slot.worker.postMessage({ type: 'frame', frameId, captureTime, bitmap } satisfies WorkerIn, [bitmap]);
      })
      .catch(() => {
        slot.inFlight = false;
        this.stats.lost += 1;
      });
  }

  private handleResult(slot: Slot, packet: VisionPacket): void {
    const now = performance.now();
    slot.inFlight = false;
    const s = this.stats;
    const k = 0.15;
    const stream = packet.kind === 'hands' ? this.hand : s.face;
    stream.received += 1;
    const first = stream.received === 1;
    const ease = (from: number, to: number): number => from + (to - from) * (first ? 1 : k);
    stream.inferenceMs = ease(stream.inferenceMs, packet.inferenceMs);
    stream.latencyMs = ease(stream.latencyMs, now - packet.captureTime);
    // Rate: results of this kind per second, across every worker of that kind.
    const prevAt = packet.kind === 'hands' ? this.handLastAt : this.faceLastAt;
    if (prevAt > 0) stream.rate += (1000 / Math.max(1, now - prevAt) - stream.rate) * 0.1;
    if (packet.kind === 'hands') {
      this.handLastAt = now;
      s.received = stream.received;
      s.rate = stream.rate;
      s.inferenceMs = stream.inferenceMs;
      s.latencyMs = stream.latencyMs;
      s.timings.hands = stream.inferenceMs;
    } else {
      this.faceLastAt = now;
      s.timings.face = ease(s.timings.face, packet.faceMs);
      if (packet.poseRan) s.timings.pose += (packet.poseMs - s.timings.pose) * (s.timings.pose === 0 ? 1 : k);
    }
    this.onResult?.(packet, now);
  }

  /**
   * Call every frame: rates are averaged per result, so without this they
   * would keep showing the last good value after results stop arriving.
   */
  tick(now: number): void {
    const fall = (rate: number, lastAt: number): number => (lastAt > 0 && now - lastAt > 1500 / Math.max(rate, 1) ? Math.min(rate, 1000 / (now - lastAt)) : rate);
    this.hand.rate = this.stats.rate = fall(this.hand.rate, this.handLastAt);
    this.stats.face.rate = fall(this.stats.face.rate, this.faceLastAt);
  }

  private setStatus(status: VisionStatus): void {
    this.status = status;
    this.onStatus?.(status);
  }

  private disposeWorkers(): void {
    for (const s of this.slots) {
      s.worker.postMessage({ type: 'dispose' } satisfies WorkerIn);
      // Give it a moment to close the models cleanly, then make sure it's gone.
      const w = s.worker;
      setTimeout(() => w.terminate(), 500);
    }
    this.slots = [];
  }

  dispose(): void {
    this.generation += 1;
    this.disposeWorkers();
    this.delegate = null;
    this.poseStatus = 'off';
    this.handLastAt = 0;
    this.faceLastAt = 0;
    this.faceSentAt = 0;
    this.hand.rate = this.stats.rate = this.stats.face.rate = 0;
    this.setStatus('idle');
  }
}
