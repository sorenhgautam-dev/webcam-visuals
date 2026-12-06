import wasmBinaryUrl from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url';
import wasmLoaderUrl from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url';
import type { Delegate, PoseStatus, VisionAssets, VisionPacket, WorkerIn, WorkerOut } from './types';

// Main-thread side of the vision pipeline. Owns the worker, enforces the
// latest-frame policy (at most one frame in flight; newer frames simply wait
// for the next camera callback instead of queueing), and keeps real timing
// statistics for the diagnostics panel.

export type VisionStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface VisionStats {
  sent: number;
  received: number;
  /** Camera frames not sent because the previous frame was still being processed. */
  dropped: number;
  /** Frames the worker rejected or lost to the watchdog. */
  lost: number;
  /** Inference time inside the worker, ms (smoothed). */
  inferenceMs: number;
  /** Camera capture to result arrival on the main thread, ms (smoothed). */
  latencyMs: number;
  /** Results per second (smoothed). */
  rate: number;
}

const absolute = (path: string): string => new URL(path, self.location.href).href;

export class VisionClient {
  status: VisionStatus = 'idle';
  delegate: Delegate | null = null;
  error: string | null = null;
  /** Body model state; it only loads and runs while requested (the tracking view). */
  poseStatus: PoseStatus = 'off';
  poseError: string | null = null;
  private poseWanted = false;
  readonly stats: VisionStats = { sent: 0, received: 0, dropped: 0, lost: 0, inferenceMs: 0, latencyMs: 0, rate: 0 };
  onResult: ((packet: VisionPacket, receivedAt: number) => void) | null = null;
  onStatus: ((status: VisionStatus) => void) | null = null;
  private worker: Worker | null = null;
  private inFlight = false;
  private inFlightSince = 0;
  private lastResultAt = 0;
  private frameId = 0;

  init(preferGpu = true): Promise<Delegate> {
    if (this.worker) this.dispose();
    this.setStatus('loading');
    const worker = new Worker(new URL('./vision.worker.ts', import.meta.url), { type: 'module', name: 'vision' });
    this.worker = worker;
    const base = import.meta.env.BASE_URL;
    const assets: VisionAssets = {
      wasmLoaderPath: absolute(wasmLoaderUrl),
      wasmBinaryPath: absolute(wasmBinaryUrl),
      handModelPath: absolute(`${base}models/hand_landmarker.task`),
      faceModelPath: absolute(`${base}models/face_landmarker.task`),
      poseModelPath: absolute(`${base}models/pose_landmarker_lite.task`),
    };
    return new Promise<Delegate>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<WorkerOut>) => {
        const msg = e.data;
        switch (msg.type) {
          case 'ready':
            this.delegate = msg.delegate;
            this.setStatus('ready');
            if (this.poseWanted) worker.postMessage({ type: 'pose', enabled: true } satisfies WorkerIn);
            resolve(msg.delegate);
            break;
          case 'pose-status':
            this.poseStatus = msg.status;
            this.poseError = msg.message ?? null;
            if (msg.status === 'error') console.warn('[vision] body model failed to load:', msg.message);
            break;
          case 'result':
            this.handleResult(msg.packet);
            break;
          case 'skipped':
            this.inFlight = false;
            this.stats.lost += 1;
            break;
          case 'error':
            if (msg.fatal) {
              this.error = msg.message;
              this.setStatus('error');
              reject(new Error(msg.message));
            } else {
              this.inFlight = false;
              this.stats.lost += 1;
              console.warn('[vision]', msg.message);
            }
            break;
        }
      };
      worker.onerror = (e) => {
        this.error = e.message || 'Vision worker failed to start';
        this.setStatus('error');
        reject(new Error(this.error));
      };
      worker.postMessage({ type: 'init', assets, preferGpu } satisfies WorkerIn);
    });
  }

  /** Turn the body model on or off. It loads on first use (about 6 MB, served locally). */
  setPose(enabled: boolean): void {
    this.poseWanted = enabled;
    if (this.worker && this.status === 'ready') this.worker.postMessage({ type: 'pose', enabled } satisfies WorkerIn);
  }

  /** True when a frame can be submitted right now. */
  get idle(): boolean {
    return this.status === 'ready' && !this.inFlight;
  }

  /**
   * Offer a camera frame. Returns false (and counts a drop) when the previous
   * frame is still being processed: the newest frame always wins, nothing queues.
   */
  submit(video: HTMLVideoElement, captureTime: number): boolean {
    const worker = this.worker;
    if (!worker || this.status !== 'ready') return false;
    const now = performance.now();
    if (this.inFlight) {
      // Watchdog: if the worker lost a frame without answering, don't stall forever.
      if (now - this.inFlightSince > 2000) {
        this.inFlight = false;
        this.stats.lost += 1;
      } else {
        this.stats.dropped += 1;
        return false;
      }
    }
    if (video.readyState < 2 || video.videoWidth === 0) return false;
    this.inFlight = true;
    this.inFlightSince = now;
    const frameId = ++this.frameId;
    createImageBitmap(video)
      .then((bitmap) => {
        if (this.worker !== worker) {
          bitmap.close();
          return;
        }
        this.stats.sent += 1;
        worker.postMessage({ type: 'frame', frameId, captureTime, bitmap } satisfies WorkerIn, [bitmap]);
      })
      .catch(() => {
        this.inFlight = false;
        this.stats.lost += 1;
      });
    return true;
  }

  private handleResult(packet: VisionPacket): void {
    const now = performance.now();
    this.inFlight = false;
    const s = this.stats;
    s.received += 1;
    const k = 0.15;
    s.inferenceMs += (packet.inferenceMs - s.inferenceMs) * (s.received === 1 ? 1 : k);
    s.latencyMs += (now - packet.captureTime - s.latencyMs) * (s.received === 1 ? 1 : k);
    if (this.lastResultAt > 0) {
      const inst = 1000 / Math.max(1, now - this.lastResultAt);
      s.rate += (inst - s.rate) * 0.1;
    }
    this.lastResultAt = now;
    this.onResult?.(packet, now);
  }

  private setStatus(status: VisionStatus): void {
    this.status = status;
    this.onStatus?.(status);
  }

  dispose(): void {
    if (this.worker) {
      this.worker.postMessage({ type: 'dispose' } satisfies WorkerIn);
      // Give it a moment to close the models cleanly, then make sure it's gone.
      const w = this.worker;
      setTimeout(() => w.terminate(), 500);
    }
    this.worker = null;
    this.inFlight = false;
    this.delegate = null;
    this.poseStatus = 'off';
    this.setStatus('idle');
  }
}
