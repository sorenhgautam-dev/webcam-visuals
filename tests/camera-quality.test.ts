import { describe, expect, it, vi } from 'vitest';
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
});
