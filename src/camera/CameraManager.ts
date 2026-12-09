// Camera lifecycle: permission, device choice, the frame pump and cleanup.
// Frames are pumped with requestVideoFrameCallback when available, so we see
// each new camera frame exactly once with its real presentation timestamp,
// independent of the display's refresh rate.

export type CameraStatus = 'idle' | 'requesting' | 'active' | 'denied' | 'unavailable' | 'disconnected' | 'error' | 'stopped';

export type FrameCallback = (video: HTMLVideoElement, captureTime: number) => void;

export interface CameraDeps {
  mediaDevices: Pick<MediaDevices, 'getUserMedia' | 'enumerateDevices' | 'addEventListener' | 'removeEventListener'> | undefined;
  createVideo: () => HTMLVideoElement;
}

const defaultDeps = (): CameraDeps => ({
  mediaDevices: typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined,
  createVideo: () => document.createElement('video'),
});

export class CameraManager {
  status: CameraStatus = 'idle';
  error: string | null = null;
  label = '';
  deviceId: string | null = null;
  width = 0;
  height = 0;
  /** Measured camera frames per second (smoothed). */
  fps = 0;
  readonly video: HTMLVideoElement;
  onStatus: ((status: CameraStatus) => void) | null = null;
  private stream: MediaStream | null = null;
  private frameCb: FrameCallback | null = null;
  private rvfcHandle = 0;
  private rafHandle = 0;
  private lastFrameAt = 0;
  private lastVideoTime = -1;
  private readonly deps: CameraDeps;
  private readonly onDeviceChange = (): void => {
    if (this.status === 'disconnected') void this.start(this.deviceId ?? undefined).catch(() => undefined);
  };

  constructor(deps: Partial<CameraDeps> = {}) {
    this.deps = { ...defaultDeps(), ...deps };
    this.video = this.deps.createVideo();
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.setAttribute('playsinline', '');
    this.video.autoplay = false;
    this.deps.mediaDevices?.addEventListener?.('devicechange', this.onDeviceChange);
  }

  get supported(): boolean {
    return typeof this.deps.mediaDevices?.getUserMedia === 'function';
  }

  get active(): boolean {
    return this.status === 'active';
  }

  onFrame(cb: FrameCallback | null): void {
    this.frameCb = cb;
  }

  async start(deviceId?: string): Promise<void> {
    if (!this.supported) {
      this.setStatus('unavailable', 'This browser does not expose a camera API (it needs HTTPS or localhost).');
      throw new Error(this.error ?? 'unavailable');
    }
    this.stopStream();
    this.setStatus('requesting');
    const video: MediaTrackConstraints = {
      width: { ideal: 640 },
      height: { ideal: 480 },
      // 60 where the camera can: shorter exposures blur fast hands less, and the
      // hand workers get fresher frames. Cameras that can't simply give 30.
      frameRate: { ideal: 60, max: 60 },
      ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: 'user' }),
    };
    let stream: MediaStream;
    try {
      stream = await this.deps.mediaDevices!.getUserMedia({ video, audio: false });
    } catch (err) {
      const name = err instanceof DOMException || err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        this.setStatus('denied', 'Camera permission was denied. Allow it in the browser’s site settings, or use mouse mode.');
      } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
        this.setStatus('unavailable', 'No camera was found.');
      } else if (name === 'NotReadableError' || name === 'AbortError') {
        this.setStatus('error', 'The camera is in use by another app, or failed to start.');
      } else {
        this.setStatus('error', err instanceof Error ? err.message : String(err));
      }
      throw err;
    }
    this.stream = stream;
    const track = stream.getVideoTracks()[0];
    if (track) {
      const settings = track.getSettings();
      this.label = track.label;
      this.deviceId = settings.deviceId ?? deviceId ?? null;
      track.addEventListener('ended', () => {
        if (this.stream !== stream) return;
        this.stopStream();
        this.setStatus('disconnected', 'The camera was disconnected. It will reconnect when it is available again.');
      });
    }
    this.video.srcObject = stream;
    try {
      await this.video.play();
    } catch (err) {
      this.stopStream();
      this.setStatus('error', 'The camera stream could not be played.');
      throw err;
    }
    this.width = this.video.videoWidth;
    this.height = this.video.videoHeight;
    this.setStatus('active');
    this.pump();
  }

  async listDevices(): Promise<MediaDeviceInfo[]> {
    try {
      const all = (await this.deps.mediaDevices?.enumerateDevices()) ?? [];
      return all.filter((d) => d.kind === 'videoinput');
    } catch {
      return [];
    }
  }

  private pump(): void {
    const v = this.video;
    if (typeof v.requestVideoFrameCallback === 'function') {
      const loop = (now: number, meta: VideoFrameCallbackMetadata): void => {
        if (!this.stream) return;
        this.tickFps(now);
        if (v.videoWidth !== this.width) {
          this.width = v.videoWidth;
          this.height = v.videoHeight;
        }
        // captureTime is in the same timebase as performance.now(); it's only reported for some sources.
        this.frameCb?.(v, meta.captureTime ?? now);
        this.rvfcHandle = v.requestVideoFrameCallback(loop);
      };
      this.rvfcHandle = v.requestVideoFrameCallback(loop);
    } else {
      // Fallback: poll on animation frames and forward only when the video advanced.
      const loop = (): void => {
        if (!this.stream) return;
        const now = performance.now();
        if (v.currentTime !== this.lastVideoTime) {
          this.lastVideoTime = v.currentTime;
          this.tickFps(now);
          this.frameCb?.(v, now);
        }
        this.rafHandle = requestAnimationFrame(loop);
      };
      this.rafHandle = requestAnimationFrame(loop);
    }
  }

  private tickFps(now: number): void {
    if (this.lastFrameAt > 0) {
      const inst = 1000 / Math.max(1, now - this.lastFrameAt);
      this.fps += (inst - this.fps) * 0.1;
    }
    this.lastFrameAt = now;
  }

  private stopStream(): void {
    if (this.rvfcHandle && typeof this.video.cancelVideoFrameCallback === 'function') {
      this.video.cancelVideoFrameCallback(this.rvfcHandle);
    }
    if (this.rafHandle) cancelAnimationFrame(this.rafHandle);
    this.rvfcHandle = 0;
    this.rafHandle = 0;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.pause();
    this.video.srcObject = null;
    this.fps = 0;
    this.lastFrameAt = 0;
  }

  /** Stop the camera and release the device (the browser's camera indicator turns off). */
  stop(): void {
    this.stopStream();
    this.setStatus('stopped');
  }

  dispose(): void {
    this.stopStream();
    this.deps.mediaDevices?.removeEventListener?.('devicechange', this.onDeviceChange);
    this.frameCb = null;
    this.status = 'stopped';
  }

  private setStatus(status: CameraStatus, error: string | null = null): void {
    this.status = status;
    this.error = error;
    this.onStatus?.(status);
  }
}
