# Technical decisions

Only choices that were weighed. Exact versions live in `package.json` and `package-lock.json`.
"Hands-on" means checked on this machine (Apple M1 Pro, Brave 1.98 / Chromium 156, macOS).

## Architecture

```
camera (rVFC) ──ImageBitmap──▶ vision workers: 2 × hands (alternate frames), 1 × face + pose (CPU)
                                   │ typed arrays, capture timestamps
                                   ▼
main thread: input conditioning (One Euro, blink FSM, gaze model, gestures)
          ──▶ InteractionEngine (one shared state + events)
          ──▶ BodySim (CPU, 120 Hz substeps) ──uniforms──▶ GPU: fluid passes, particle compute,
                                                             raymarched organism, post chain
          ──▶ AudioEngine (worklet + Web Audio graph)
```

Rendering never waits for inference: the workers answer asynchronously and each frame consumes the newest
results. Each worker has at most one camera frame in flight; a frame no worker is free for is skipped, not
queued.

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
   GPU-to-CPU readback for audio and UI. The fluid (128² velocity, 256² dye, 20 Jacobi iterations) and 16 000
   particles run on the GPU, and nothing is ever read back.
5. **Tracking: `@mediapipe/tasks-vision` in a module worker.** The package's `vision_wasm_module_internal` loader
   works in a module worker: its `importScripts` attempt fails and it falls back to `import()` (hands-on). Models
   run on the CPU (XNNPACK) by default; `?gpu` gives each worker the GPU delegate on its own `OffscreenCanvas`,
   falling back to CPU if that fails (see 15). Handedness labels assume a mirrored image, so raw frames swap them
   (`config.hands.swapLabels`).
6. **Models and WASM are served from this project.** No CDN at runtime (SPEC acceptance 6).
7. **The body skeleton is for the tracking view only.** No gesture uses it, so the pose model (lite) loads the
   first time the view opens and runs only while it is open, in the face worker on every other face frame, so
   the hand workers never wait for it. (In the single-worker design, running it on every frame cut tracking from
   ~14 to ~10 results/s, hands-on.) `B` turns it off. MediaPipe
   clears its global `ModuleFactory` after creating each model, and a module worker's cached `import()` never
   restores it, so the worker restores it from the loader's export before creating another model.
8. **Gestures derived from landmarks, not GestureRecognizer.** That is one model fewer, and pinch, push and roll
   need continuous values anyway.
9. **Signal conditioning.** One Euro filters on every continuous signal. Hand-position `beta` is large (14 per
   screen-width per second; see 16): with the original 0.04, the filtered distance lagged a real clap by about
   330 ms. Fast events (claps) use unfiltered palm positions. Tracking loss holds for 160 ms, then fades
   confidence over 350 ms.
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
    (Tracking now runs on the CPU in a worker pool; see 15 for current numbers.)
14. **Droplets are lobes, culled per ray.** Segmentation reuses the 8 lobes: a detached lobe gets its own
    physics (held, thrown, homing) and a narrow smooth-min, so no new SDF primitives are needed. Spreading them
    across the screen made the raymarch bound cover every pixel and doubled frame time during a burst. Now each
    pixel first intersects 12 small spheres (one per lobe, one per tendril, each padded for displacement) and is
    discarded if it misses them all; the rest march only the span the spheres cover. Merge ripples are limited
    to one per 0.6 s, since every active shockwave costs every pixel on every step.
15. **A tracking worker pool on the CPU.** One worker running hands, face and pose in turn gave the hands
    8–11 results/s at 67–219 ms. Now two hand workers take alternate camera frames and a third runs the face
    (at most one frame per 30 ms) and, when the tracking view shows the body, pose on every other face frame.
    The CPU (XNNPACK) delegate is the default because the GPU delegate competes with the renderer: hand inference
    took 46–129 ms on the GPU against 44 ms on the CPU while rendering (hands-on). `?gpu` opts back in; `?hands=1`
    uses one hand worker. The worker count is fixed at two because Brave randomises
    `navigator.hardwareConcurrency`; sizing the pool from it gave a single hand worker here. The camera asks
    for 60 fps. Hands-on,
    synthetic camera, organism rendering at 60 fps: hands 30–33 results/s from a 30 fps camera (39–44 from
    60 fps), inference 44–46 ms, about 51 ms from capture to result; face 30 results/s at 18 ms; a hand's movement reaches the position that drives the
    organism 106–110 ms after the camera frame is drawn (206–218 ms before), fitted against a moving synthetic
    hand; display scan-out not included.
16. **Hand signals: 3D shape, prediction, honest speeds.**
    - Pinch ratio and openness come from MediaPipe's world landmarks (metres), so a hand turned toward the camera
      no longer reads as a fist or a pinch. Hand calibration storage is v2: a v1 calibration keeps its hand
      label and reach, and its pinch thresholds return to defaults until `K` re-measures them.
    - Between results each hand is carried forward along its recent motion by half the time since its frame
      was captured, at most 60 ms ahead. More (gain 0.7–1.0) cut lag further but overshot a stopping hand by
      55–140 px on a 1440 px screen, which reads as a fling.
    - The One Euro filter took its derivative against the previous *filtered* value. That value lags, and the
      lag divided by the sample interval made every speed read 1.5–2× high, and higher the more results arrived.
      At 30 results/s an ordinary move fired about 20 flicks in 12 s and drifting closer counted as a push.
      It now differentiates raw samples, as the reference implementation does, and reads the same speed at 15,
      30 and 40 results/s (unit-tested).
    - Thresholds were then set by simulating ordinary and deliberate gestures (minimum-jerk moves, landmark noise)
      at 15, 30 and 40 results/s: flick 9 world units per second (an ordinary move peaks near 7, a quick swipe
      passes 11), push 1.1 (drifting closer peaks near 0.7, a thrust passes 1.5), fast pinch −3.2 (a half-second
      pinch peaks near −2.3, a 0.15 s snap passes −4.2). Hand-position filter 1.0 / 14: about 6% less lag than
      before at the same jitter. Scalar `beta` 1.0 starts a pinch 40–57 ms after the fingers close (61–63 ms
      before). The fluid splat gain went up 1.45× so the fluid's push stays as it was.
17. **Pinch and fist thresholds from real MediaPipe shapes.** Emoji hands (pinching hand, OK sign, fist, pointing,
    open palm, some rotated) shown to the real models through a fake camera gave these 3D ratios:

    | Shape | Thumb–index | Index tip to wrist | Openness |
    | ----- | ----------- | ------------------ | -------- |
    | Open palm | 0.97–1.17 | 1.96 | 0.85–0.96 |
    | Pinching hand | 0.47–0.49 | 1.78–1.80 | 0 |
    | OK sign | 0.33–0.35 | 1.39–1.42 | 0.79–0.84 |
    | Fist | 0.37–0.44 | 0.68–0.76 | 0 |
    | Pointing | 1.24 | 1.85 | 0 |

    A pinch enter of 0.3 missed nearly every real pinch, while a fist (thumb across the curled index) sat inside
    the pinch range, and pointing closed openness to 0 like a fist. The fix: pinch at 0.50 / 0.70, and the index
    fingertip's reach from the wrist separates the two. Under 1.15 hand sizes no pinch starts, a pinch in
    progress lets go, and only then can a hand count as a fist.
18. **Playing with it.** Four additions, each driven by the same interaction state as everything else:
    - A hand cursor (ring, fingertip dots, pinch line, tether, pet arc) on a 2D canvas over the scene, projected
      through the scene camera at the body's depth, since that is where poking and grabbing compare positions.
      It answers "where is my hand" and "how close is my pinch" without opening the tracking view.
    - Poking pushes lobes from up to ten fingertips in the body simulation, and the two index fingertips also
      press a dimple into the SDF (two extra Gaussians per evaluation, front half only). A ripple per fingertip
      entry, rate-limited, because every live shockwave costs every pixel on every raymarch step.
    - Magnet pull: a grab keeps an offset from the hand that melts once the hand is off the body, with the reach
      capped short of a tear until the hand pulls away. Without the cap, any pinch from across the screen would
      tear on its own.
    - Pet mode moves the body's centre target to the palm, kept on screen. It waits 0.9 s of an open, still
      hand, and the cursor shows it charging, so a resting hand doesn't take the body by surprise.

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
