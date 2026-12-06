# Technical decisions

Only choices that were weighed. Exact versions live in `package.json` and `package-lock.json`, not here.
"Hands-on" means checked on this machine (Apple M1 Pro, Chrome 158, macOS) during setup. Everything else
comes from documentation and search results read on 2026-12-06 and should be re-checked before relying on it.

## Decided

1. **Tooling: npm, Vite, strict TypeScript.** Vite transpiles without type-checking, so `npm run build` runs
   `tsc --noEmit` first. TypeScript is the 7.x native compiler; `tsc --noEmit` and the Vite build both work
   (hands-on). Tools that import the TypeScript API, such as some lint plugins, may lag; none are installed.
2. **Rendering: Three.js `WebGPURenderer` with TSL, WebGPU-first.** The simulation wants compute shaders and
   storage buffers, which only the WebGPU backend runs. In the pinned version the `three/webgpu` and `three/tsl`
   entry points exist, the renderer exposes `compute` and `computeAsync`, and a `forceWebGL` option exists
   (hands-on, from the installed package and its types; nothing has been rendered). WebGPU is available on this
   machine, with `shader-f16` and `timestamp-query` (hands-on, via the capability report).
3. **One graphics engine.** No second engine and no React or React Three Fiber layer. The HUD is plain DOM.
4. **Tracking: `@mediapipe/tasks-vision`, pinned exactly, started on the main thread.** Moving it to a worker is an
   optimization to earn, not a starting assumption (see unresolved 2).
5. **Audio: native Web Audio.** Add an AudioWorklet only for processing that needs sample-level control.
6. **No test runner, linter or formatter yet.** Add a test runner when the first real logic lands; signal
   conditioning (filters, blink events) is the obvious first candidate.

## Alternatives considered

| Option | Why not (for now) |
| ------ | ----------------- |
| Raw WebGPU + WGSL | Reimplements scene, camera, environment maps and loaders. Revisit only if TSL becomes the bottleneck. |
| Three.js WebGL2 + GLSL | Works almost everywhere but has no compute. Particle simulation would need texture ping-pong. Kept as the possible fallback path. |
| Babylon.js, PlayCanvas, regl or OGL | A second engine for no gain over Three.js. |
| React Three Fiber | Adds a framework to a project with almost no UI. |
| Rendering inside a worker via OffscreenCanvas | Premature. Tracking and rendering share one GPU, so measure before splitting threads. |

## Browser support (documentation, not hands-on)

WebGPU is reported as shipping in Chrome and Edge 144 and later, Firefox 141 on Windows and 145 on macOS arm64,
and Safari 26. Android and Linux coverage is uneven. The sources are dated November 2025 and May 2026, so
confirm against current data before choosing a support target.

- [WebGPU is now supported in major browsers (web.dev)](https://web.dev/blog/webgpu-supported-major-browsers)
- [WebGPU implementation status (gpuweb wiki)](https://github.com/gpuweb/gpuweb/wiki/Implementation-Status)
- [Three.js WebGPURenderer manual](https://threejs.org/manual/en/webgpurenderer)
- [MediaPipe Tasks Vision (JS API)](https://developers.google.com/edge/api/mediapipe/js/tasks-vision)

## Unresolved

1. **No-WebGPU strategy.** The renderer's WebGL2 backend can draw TSL materials but cannot run compute. Either
   ship WebGPU-only with a clear message (SPEC R3), or build a non-compute simulation path. Decide after a small
   simulation spike shows what the compute path actually costs.
2. **Where MediaPipe runs.** The ESM bundle's loader injects a `<script>` tag when `importScripts` is missing, and
   a module worker has neither `importScripts` nor `document`. The package also ships a
   `vision_wasm_module_internal.js` variant whose purpose is unconfirmed. So a worker needs a spike, possibly a
   classic worker. Per its docs, OffscreenCanvas use with MediaPipe also needs WebGL2.
3. **Hosting models and WASM.** SPEC acceptance 6 forbids third-party hosts at runtime, so the `.task` model files
   and the WASM files must be served from this project. Nothing is downloaded or copied yet.
4. **Gestures.** MediaPipe's GestureRecognizer versus gestures derived from landmarks (see the interaction map).
5. **Frame budget.** How rendering and tracking share the GPU, and the resolution-scaling policy when frames slip.
6. **Support target.** Chrome-only to start, or Safari 26 as well. Mobile is out of scope for now.
7. **Typefaces.** Roles are sketched in `docs/visual-direction.html`; families are not chosen or loaded.
8. **Node version.** Node 20 is past end of life but satisfies Vite's range today. Move to 22 or newer when
   convenient.
9. **Cross-origin isolation.** Only needed if `SharedArrayBuffer` is, for example for audio ring buffers. It adds
   hosting constraints, so do not enable it speculatively.
