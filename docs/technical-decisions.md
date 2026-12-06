# Technical decisions

Only choices that were weighed. Exact versions live in `package.json` and `package-lock.json`.
"Hands-on" means checked on this machine (Apple M1 Pro, Brave 1.98 / Chromium 156, macOS).

## Architecture

```
camera (rVFC) ──ImageBitmap──▶ vision worker (MediaPipe hand + face, GPU delegate)
                                   │ typed arrays, capture timestamps
                                   ▼
main thread: input conditioning (One Euro, blink FSM, gaze model, gestures)
          ──▶ InteractionEngine (one shared state + events)
          ──▶ BodySim (CPU, 120 Hz substeps) ──uniforms──▶ GPU: fluid passes, particle compute,
                                                             raymarched organism, post chain
          ──▶ AudioEngine (worklet + Web Audio graph)
```

Rendering never waits for inference: the worker answers asynchronously and each frame consumes the newest
result. Only one camera frame is in flight at a time; frames that arrive meanwhile are skipped, not queued.

## Decided

1. **Tooling: npm, Vite, strict TypeScript, Vitest.** `npm run build` typechecks first.
2. **Rendering: Three.js `WebGPURenderer` with TSL, WebGPU first, WebGL2 fallback.** The fallback runs the same
   node materials, and three.js runs the particle compute through transform feedback (hands-on: same scene at
   60 fps with `?webgl`). `RenderPipeline` (not the deprecated `PostProcessing`) with bloom, chromatic aberration
   and film grain.
3. **The organism is a raymarched SDF, not a mesh.** Smooth-min lobes and tapered tendril capsules come from a
   small CPU simulation (8 lobes and 20 tendril points, sent as uniforms). Per-pixel detail (breathing ripples,
   shockwave rings, gaze spikes, the disintegration carve) is analytic displacement. It writes real depth, so
   particles sort against it correctly.
4. **CPU for the body, GPU for the rest.** The body has too few elements to benefit from compute and would need a
   GPU→CPU readback for audio and UI. The fluid (128² velocity, 256² dye, 20 Jacobi iterations) and 16 000
   particles run on the GPU, and nothing is ever read back.
5. **Tracking: `@mediapipe/tasks-vision` in a module worker.** The package's `vision_wasm_module_internal` loader
   works in a module worker: its `importScripts` attempt fails and it falls back to `import()` (hands-on). The GPU
   delegate gets its own `OffscreenCanvas` and falls back to CPU if that fails. Handedness labels assume a mirrored
   image, so raw frames swap them (`config.hands.swapLabels`).
6. **Models and WASM are served from this project.** No CDN at runtime (SPEC acceptance 6).
7. **The body skeleton is for the tracking view only.** No gesture uses it, so the pose model (lite) loads the
   first time the view opens and runs only while it is open, on every other frame. Running it on every frame cut
   tracking from ~14 to ~10 results/s (hands-on); every other frame keeps 14–18. `B` turns it off. MediaPipe
   clears its global `ModuleFactory` after creating each model, and a module worker's cached `import()` never
   restores it, so the worker restores it from the loader's export before creating another model.
8. **Gestures derived from landmarks, not GestureRecognizer.** That is one model fewer, and pinch, push and roll
   need continuous values anyway.
9. **Signal conditioning.** One Euro filters on every continuous signal. Hand-position `beta` is large (0.8 per
   screen-width per second): with the original 0.04, the filtered distance lagged a real clap by about 330 ms. Fast
   events (claps) use unfiltered palm positions. Tracking loss holds for 160 ms, then fades confidence over 350 ms.
10. **Audio: AudioWorklet modal synthesis plus a small Web Audio graph.** Struck-metal events come from damped
   resonators with inharmonic partials. A synthetic impulse response gives the room. No samples, no Tone.js.
11. **Adaptive quality.** It watches the real frame interval. Sustained slow frames lower the render scale, then
    the tier (raymarch steps, particle count, bloom). Sustained headroom climbs back, but not above the scale that
    proved too slow.
12. **No cross-origin isolation.** Nothing needs `SharedArrayBuffer`.
13. **Rendering leaves GPU headroom for tracking.** MediaPipe's GPU delegate shares the GPU with the renderer, and
    even its CPU delegate uploads frames through WebGL. On the M1 Pro's own display (Retina, 120 Hz) the first
    build rendered at pixel ratio 2 on every 8.3 ms frame: up to 8× the work it had been tested with. Rendering
    stayed near 60 fps, but tracking fell to ~4.5 results/s at ~200 ms (hands-on, both delegates). Three fixes:
    the pixel ratio is capped at 1 (0.85 and 0.7 on lower tiers); rendering is capped near 60 fps on
    high-refresh screens (`FramePacer`); and adaptive quality also steps down when tracking inference exceeds
    75 ms, ignoring tracking once a step fails to speed it up (slow for another reason). Result: 60 fps at pixel
    ratio 0.85–1 with tracking at 15–20 results/s and 45–60 ms. The tracking view pauses the organism entirely.

## TSL lessons (three.js r187)

- **Layout functions can't read uniforms.** `Fn(..., layout)` functions are cached across shaders, so their
  bodies must depend only on their inputs. The SDF is therefore expanded inline.
- **Snapshot arguments with `.toVar()` before loops.** An inline expression that refers to an outer `Loop` index
  is re-evaluated inside inner loops, where the generated code shadows that index. This produced faceted normals
  until the SDF argument was snapshotted.
- **`smoothstep` edges must be ordered** (`edge0 < edge1`). Reversed edges are undefined on the GPU.
- **`toVar()`, `Loop` and `If` need an active stack.** Build them inside `Fn(() => ...)()`.
- **Pass an explicit center to `chromaticAberration`**: `null` throws while the node builds.

## Alternatives considered

| Option | Why not |
| ------ | ------- |
| Marching-cubes mesh from a GPU density field | More passes and readback-free meshing is complex; raymarching gives smoother chrome for one object |
| Raw WebGPU + WGSL | Reimplements scene, environment prefiltering and the post chain; loses the WebGL2 fallback |
| MediaPipe on the main thread | Inference (40–55 ms here) would stall rendering |
| Rendering in a worker (OffscreenCanvas) | Not needed: the main thread is light once inference is off it |
| Tone.js | Native Web Audio and one worklet cover everything used |

## Still open

1. Safari 26 and Firefox WebGPU are untested.
2. Real-person tuning of every threshold in `src/app/config.ts` (see SPEC, manual checks).
3. Node 20 is past end of life; move to 22 or newer.
