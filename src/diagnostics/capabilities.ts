// Feature detection only. A "yes" here means the API exists and answered; it
// says nothing about performance, camera permission, or visual correctness.

export type Status = 'yes' | 'no' | 'unknown';

export interface Capability {
  id: string;
  label: string;
  status: Status;
  detail: string;
}

const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function secureContext(): Capability {
  return {
    id: 'secure-context',
    label: 'Secure context',
    status: window.isSecureContext ? 'yes' : 'no',
    detail: `${location.origin} (camera access requires https or localhost)`,
  };
}

function camera(): Capability {
  const present = typeof navigator.mediaDevices?.getUserMedia === 'function';
  return {
    id: 'camera-api',
    label: 'Camera API',
    status: present ? 'yes' : 'no',
    detail: present
      ? 'getUserMedia present; permission, device and frame rate not tested'
      : 'navigator.mediaDevices.getUserMedia is unavailable',
  };
}

async function webgpu(): Promise<Capability> {
  const base = { id: 'webgpu', label: 'WebGPU' };
  if (!('gpu' in navigator)) {
    return { ...base, status: 'no', detail: 'navigator.gpu is missing' };
  }
  try {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return { ...base, status: 'no', detail: 'requestAdapter() returned null' };
    const { vendor, architecture, description } = adapter.info;
    const who = [vendor, architecture, description].filter(Boolean).join(' / ') || 'adapter info hidden';
    const flags = ['shader-f16', 'timestamp-query']
      .map((f) => `${f} ${adapter.features.has(f as GPUFeatureName) ? 'yes' : 'no'}`)
      .join(', ');
    const maxStorage = adapter.limits.maxStorageBufferBindingSize;
    return { ...base, status: 'yes', detail: `${who}; ${flags}; maxStorageBufferBindingSize ${maxStorage}` };
  } catch (e) {
    return { ...base, status: 'no', detail: errorMessage(e) };
  }
}

function webgl2(): Capability {
  const base = { id: 'webgl2', label: 'WebGL2' };
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2');
  if (!gl) return { ...base, status: 'no', detail: 'webgl2 context unavailable' };
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = String(gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  const floatTargets = gl.getExtension('EXT_color_buffer_float') !== null;
  const maxTexture = String(gl.getParameter(gl.MAX_TEXTURE_SIZE));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return {
    ...base,
    status: 'yes',
    detail: `${renderer}; float render targets ${floatTargets ? 'yes' : 'no'}; max texture ${maxTexture}`,
  };
}

function offscreenCanvas(): Capability {
  const base = { id: 'offscreen-canvas', label: 'OffscreenCanvas (WebGL2)' };
  if (typeof OffscreenCanvas === 'undefined') {
    return { ...base, status: 'no', detail: 'OffscreenCanvas is undefined' };
  }
  const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
  return gl
    ? { ...base, status: 'yes', detail: 'webgl2 context created on an OffscreenCanvas' }
    : { ...base, status: 'no', detail: 'OffscreenCanvas exists but webgl2 context is unavailable' };
}

function moduleWorker(): Promise<Capability> {
  const base = { id: 'module-worker', label: 'Module Web Worker' };
  return new Promise((resolve) => {
    const url = URL.createObjectURL(new Blob(['self.postMessage("ok")'], { type: 'text/javascript' }));
    let worker: Worker | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = (status: Status, detail: string): void => {
      clearTimeout(timer);
      worker?.terminate();
      URL.revokeObjectURL(url);
      resolve({ ...base, status, detail });
    };
    timer = setTimeout(() => done('unknown', 'no reply within 2s'), 2000);
    try {
      worker = new Worker(url, { type: 'module' });
      worker.onmessage = () => done('yes', 'worker started and replied');
      worker.onerror = () => done('no', 'worker failed to start');
    } catch (e) {
      done('no', errorMessage(e));
    }
  });
}

function audioWorklet(): Capability {
  const present =
    typeof AudioContext !== 'undefined' &&
    typeof AudioWorkletNode !== 'undefined' &&
    'audioWorklet' in AudioContext.prototype;
  return {
    id: 'audio-worklet',
    label: 'AudioWorklet',
    status: present ? 'yes' : 'no',
    detail: present
      ? 'API present; AudioContext still needs a user gesture to start'
      : 'AudioWorklet is unavailable',
  };
}

function isolation(): Capability {
  return {
    id: 'cross-origin-isolated',
    label: 'Cross-origin isolated',
    status: window.crossOriginIsolated ? 'yes' : 'no',
    detail: 'Needed for SharedArrayBuffer; nothing in the project requires it yet',
  };
}

export async function probeCapabilities(): Promise<Capability[]> {
  return Promise.all([
    secureContext(),
    camera(),
    webgpu(),
    webgl2(),
    offscreenCanvas(),
    moduleWorker(),
    audioWorklet(),
    isolation(),
  ]);
}
