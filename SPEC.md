# CHROME GOD: Spec

**Reading the status columns.** *Implemented* means code exists. *Verified* means it was checked in a real browser
or by a unit test, with the evidence named. Anything else is unverified, including things that are implemented.
Update the ledger when behavior changes, not the prose around it.

Unless stated otherwise, "Brave" below means Brave 1.98.60 (Chromium 156) on an Apple M1 Pro (macOS), driven
headlessly by Playwright with a temporary profile and Chromium's synthetic camera (a moving test pattern with no
hands or face in it).

## Vision

A premium interactive installation in a browser tab. One liquid-chrome organism floats in a dark, reflective
space and reacts to your body through the webcam. It should feel like futuristic CGI that happens to be reacting
to you, not a filter on your video.

## Principles

- **One creature, not an effect.** It has momentum, memory and idle motion of its own. Input steers forces; it is
  never a direct mapping of tracking points to pixels.
- **Chrome is the material.** Color lives in reflections, not in the UI.
- **Latency over fidelity.** Lower resolution and quality before responsiveness.
- **Private by default.** Video and landmarks stay on the device.

## Behavior ledger

| ID | Behavior | Implemented | Verified |
| -- | -------- | ----------- | -------- |
| F0 | Capability report (in the debug panel) | Yes | Brave: listed in the debug panel |
| C1 | Camera start, with clear states for denied, no device, in use, disconnected; full release on stop | Yes | Unit tests with mocked devices; Brave: fake camera reached `active` at 640×480, 20 fps; after `V` every track was stopped |
| V1 | Hand and face landmarking in a module worker, latest-frame policy, real timing stats | Yes | Brave, dev and production builds: GPU delegate, 15–18 results/s from the 20 fps camera, inference 40–55 ms, capture-to-result 56–67 ms, render steady at 60 fps |
| T1 | Hand attraction, pinch grab and stretch, fast-pinch impulse, push, flick, wrist roll | Yes | Unit tests for pinch hysteresis, loss handling and mapping. Not yet with a real hand |
| T2 | Two-hand expansion, compression, twist, shear, clap, burst | Yes | Unit tests (clap fires on the frame the hands meet). Not yet with real hands |
| T3 | Expressions: jaw → energy pulse, brows → intensity | Yes | Not yet with a real face |
| T4 | Blinks: single, double, long, wink; noise and hysteresis rejected | Yes | Unit tests. Not yet with a real face |
| T5 | Gaze: 7-feature ridge regression, 9-point calibration, hold-to-form | Yes | Unit test recovers a known mapping. Not yet with a real face |
| T6 | Head pose drives environment rotation, vertical bias, roll and parallax | Yes | Not yet with a real face; sign conventions unverified |
| R1 | Raymarched liquid-chrome organism with PMREM studio reflections, Fresnel, four materials | Yes | Brave: WebGPU and WebGL2 screenshots; normals checked with a debug view |
| R2 | GPU fluid (stable fluids) and GPU particles; disintegration and reconstruction | Yes | Brave: grab, shockwave, material and disintegration screenshots |
| R3 | WebGL2 fallback and a clear error when neither backend starts | Yes | Brave with `?webgl`: same scene at 60 fps (medium tier). Error path not exercised |
| A1 | Procedural audio, off by default | Yes | Brave: AudioContext `running` after `S`; worklet loaded in the production build. Not listened to |
| P1 | Adaptive resolution and quality, aware of tracking load; 60 fps cap on high-refresh screens | Yes | Unit tests; Brave on the M1 Pro's own 120 Hz Retina display (pixel ratio 2): before, tracking fell to ~4.5 results/s at ~200 ms; after, rendering holds 60 fps at pixel ratio 0.85–1 and tracking 15–20 results/s at 45–60 ms |
| T7 | Hand calibration: right-hand label, pinch range, comfortable reach | Yes | Unit tests (flow, thresholds, reach mapping, storage); Brave: step 1 completed with an injected synthetic hand. Not yet with a real hand |
| U1 | Intro, HUD with live values only, help, calibration, debug, hide UI, keyboard control | Yes | Brave screenshots at 1440×900 and 390×844; no horizontal overflow |
| U2 | Tracking view: mirrored camera, body skeleton, coloured hand skeleton, face overlay, live checklist of every signal and gesture | Yes | Brave at 1728×1000 (pixel ratio 2) and 390×844 with the synthetic camera plus injected synthetic hand and body landmarks: skeletons, labels, pinch event and checklist render. Production build: the body model is fetched only when the view opens, tracking holds 18 results/s at 31 ms with it on, all requests same-origin. Not yet with a real person |

## Manual checks still needed (need a real person in front of a camera)

1. **Hand sides.** Hand calibration (`T`, then `K`) measures this. Without it, raise only your right hand: the
   tracking view must label it RIGHT. If it says LEFT, set `config.hands.swapLabels = false`.
2. **Head pose signs.** Turn your head to your right, look up, tilt clockwise; the debug panel's yaw, pitch and roll
   should all go positive. Flip the matching entry in `HEAD_SIGNS` (`src/input/face.ts`) if not.
3. **Blink sides.** Wink your left eye: in the tracking view your left eye's outline must turn red and
   "Left eye closed" must rise.
4. **Thresholds.** Pinch, push, flick, clap and blink thresholds in `src/app/config.ts` are first guesses.
5. **Gaze.** Calibrate, then check the debug gaze marker follows your eyes within roughly a tenth of the screen.

## Acceptance criteria

| # | Criterion | Status |
| - | --------- | ------ |
| 1 | p95 frame time ≤ 20 ms at 1080p with tracking running on an M1 Pro-class laptop | Partly measured: 16.7 ms average (vsync-locked) at 1440×900, WebGPU, tracking a synthetic camera. p95 and a real face not measured |
| 2 | Median camera-frame-to-visible-reaction ≤ 120 ms | Partly measured: capture to result 56–67 ms; render and display time not included |
| 3 | Tracking loss eases to idle within 500 ms, no snapping or stuck forces; reacquire without a jump | Unit-tested: grab released on loss; confidence fades over 350 ms after a 160 ms hold; filters reset after 600 ms |
| 4 | ≥ 18 of 20 deliberate blinks register; spontaneous ones do not trigger the major event | Not measured |
| 5 | Camera denied, no camera, no WebGPU each show a clear message | Denied and no camera unit-tested; no WebGPU falls back to WebGL2 |
| 6 | No network request carries frames or landmarks; no third-party hosts at runtime | Production build in Brave: every request was same-origin, none failed |
| 7 | First interactive frame within 5 s of granting camera permission | Not measured precisely; models loaded within the 9 s test window |
| 8 | 30-minute session: no memory growth over 10%, no tracking degradation | Not measured |

## Decided product questions

- The user's video is never shown, except as a small preview in the debug panel.
- No microphone. Audio follows tracking and the organism's state.
- Two people in frame: the two most confident hands and the first face are used.
- There is a start screen; the organism waits dissolved as particles until you start.
