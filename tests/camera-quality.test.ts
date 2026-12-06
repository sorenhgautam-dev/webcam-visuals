import { describe, expect, it, vi } from 'vitest';
import { FramePacer } from '../src/app/FramePacer';
import { QualityManager } from '../src/app/QualityManager';
import { CameraManager, type CameraDeps } from '../src/camera/CameraManager';

class FakeTrack extends EventTarget {
  readyState: 'live' | 'ended' = 'live';
  label = 'Test camera';
  stop = vi.fn(() => {
    this.readyState = 'ended';
  });
  getSettings(): MediaTrackSettings {
    return { deviceId: 'cam-1', width: 640, height: 480 };
  }
}

function fakeStream(track: FakeTrack): MediaStream {
  return { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream;
}

function fakeVideo(): HTMLVideoElement {
  const v = {
    muted: false,
    playsInline: false,
    autoplay: true,
    srcObject: null as MediaStream | null,
    videoWidth: 640,
    videoHeight: 480,
    readyState: 4,
    currentTime: 0,
    setAttribute: vi.fn(),
    play: vi.fn(async () => undefined),
    pause: vi.fn(),
    requestVideoFrameCallback: vi.fn(() => 1),
    cancelVideoFrameCallback: vi.fn(),
  };
  return v as unknown as HTMLVideoElement;
}

function deps(getUserMedia: () => Promise<MediaStream>): Partial<CameraDeps> {
  return {
    mediaDevices: {
      getUserMedia: vi.fn(getUserMedia),
      enumerateDevices: vi.fn(async () => []),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as CameraDeps['mediaDevices'],
    createVideo: fakeVideo,
  };
}

describe('CameraManager', () => {
  it('starts, pumps frames and fully releases the device on stop', async () => {
    const track = new FakeTrack();
    const cam = new CameraManager(deps(async () => fakeStream(track)));
    await cam.start();
    expect(cam.status).toBe('active');
    expect(cam.width).toBe(640);
    expect(cam.label).toBe('Test camera');
    expect(cam.video.requestVideoFrameCallback).toHaveBeenCalled();
    cam.stop();
    expect(track.stop).toHaveBeenCalled();
    expect(cam.video.srcObject).toBeNull();
    expect(cam.video.cancelVideoFrameCallback).toHaveBeenCalled();
    expect(cam.status).toBe('stopped');
  });

  it('reports a denied permission without throwing away the app', async () => {
    const err = Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    const cam = new CameraManager(deps(async () => Promise.reject(err)));
    await expect(cam.start()).rejects.toThrow();
    expect(cam.status).toBe('denied');
    expect(cam.error).toMatch(/denied/i);
  });

  it('reports a missing camera', async () => {
    const err = Object.assign(new Error('none'), { name: 'NotFoundError' });
    const cam = new CameraManager(deps(async () => Promise.reject(err)));
    await expect(cam.start()).rejects.toThrow();
    expect(cam.status).toBe('unavailable');
  });

  it('marks the camera disconnected when its track ends', async () => {
    const track = new FakeTrack();
    const cam = new CameraManager(deps(async () => fakeStream(track)));
    await cam.start();
    track.dispatchEvent(new Event('ended'));
    expect(cam.status).toBe('disconnected');
    expect(track.stop).toHaveBeenCalled();
  });

  it('is unavailable without a camera API', async () => {
    const cam = new CameraManager({ mediaDevices: undefined, createVideo: fakeVideo });
    expect(cam.supported).toBe(false);
    await expect(cam.start()).rejects.toThrow();
    expect(cam.status).toBe('unavailable');
  });
});

describe('QualityManager', () => {
  it('lowers resolution, then tier, under sustained slow frames', () => {
    const q = new QualityManager('high');
    q.setMode('auto');
    let changes = 0;
    for (let i = 0; i < 60 * 30; i++) {
      if (q.sample(33, 1 / 30).changed) changes++;
    }
    expect(changes).toBeGreaterThan(1);
    expect(q.scale < 1 || q.tier !== 'high').toBe(true);
    expect(q.tier).not.toBe('high');
  });

  it('climbs back with headroom but not above the ceiling it hit', () => {
    const q = new QualityManager('high');
    q.setMode('auto');
    for (let i = 0; i < 60 * 3; i++) q.sample(30, 1 / 30);
    const lowered = q.scale;
    expect(lowered).toBeLessThan(1);
    for (let i = 0; i < 60 * 60; i++) q.sample(16.6, 1 / 60);
    expect(q.scale).toBeGreaterThanOrEqual(lowered);
    expect(q.scale).toBeLessThan(1);
  });

  it('pins the tier in manual modes', () => {
    const q = new QualityManager('high');
    q.setMode('low');
    for (let i = 0; i < 600; i++) q.sample(40, 1 / 25);
    expect(q.tier).toBe('low');
    expect(q.scale).toBe(1);
  });

  it('ignores long gaps like tab switches', () => {
    const q = new QualityManager('high');
    const before = q.frameMs;
    q.sample(5000, 5);
    expect(q.frameMs).toBe(before);
  });

  it('steps down when tracking is starved even though frames look fine', () => {
    const q = new QualityManager('high');
    q.setMode('auto');
    for (let i = 0; i < 60 * 6; i++) q.sample(16.7, 1 / 60, 180);
    expect(q.scale).toBeLessThan(1);
  });

  it('stops blaming the renderer when lowering quality does not speed tracking up', () => {
    const q = new QualityManager('high');
    q.setMode('auto');
    // Tracking slow for another reason (CPU-bound): it never improves.
    for (let i = 0; i < 60 * 60; i++) q.sample(16.7, 1 / 60, 120);
    expect(q.tier).toBe('high');
    expect(q.scale).toBeGreaterThanOrEqual(0.95);
  });

  it('leaves healthy tracking alone', () => {
    const q = new QualityManager('high');
    q.setMode('auto');
    for (let i = 0; i < 60 * 30; i++) q.sample(16.7, 1 / 60, 40);
    expect(q.scale).toBe(1);
    expect(q.tier).toBe('high');
  });

  it('treats a frame rate stuck just under 60 fps as slow', () => {
    const q = new QualityManager('high');
    q.setMode('auto');
    for (let i = 0; i < 60 * 6; i++) q.sample(19, 1 / 60);
    expect(q.scale).toBeLessThan(1);
  });
});

describe('FramePacer', () => {
  const run = (hz: number, seconds: number): number => {
    const p = new FramePacer();
    let accepted = 0;
    for (let i = 0; i < hz * seconds; i++) if (p.accept((i * 1000) / hz) !== null) accepted++;
    return accepted / seconds;
  };

  it('halves a 120 Hz display to 60 renders per second', () => {
    expect(run(120, 4)).toBeCloseTo(60, -1);
  });

  it('renders every frame on 60 Hz and 90 Hz displays', () => {
    expect(run(60, 4)).toBeCloseTo(60, -1);
    expect(run(90, 4)).toBeCloseTo(90, -1);
  });

  it('reports the interval since the last rendered frame', () => {
    const p = new FramePacer();
    p.accept(0);
    expect(p.accept(8.33)).toBeNull();
    expect(p.accept(16.67)).toBeCloseTo(16.67, 2);
  });
});
