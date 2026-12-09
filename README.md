# CHROME GOD

A real-time webcam experience in the browser. A living mass of liquid chrome answers your hands, your gaze, your
blinks, your expressions and your head. Hand and face tracking run on your device; no video or landmarks leave
the browser.

See [SPEC.md](SPEC.md) for what is implemented and what has actually been verified, and the
[interaction map](docs/interaction-map.md) for every gesture and what it does.

## Requirements

- Node.js `^20.19.0` or `>=22.12.0` (Vite 8). Node 20 is past end of life, so prefer 22 or newer.
- A desktop browser with WebGPU (current Chrome, Edge or Brave). Without WebGPU it falls back to WebGL2
  automatically. A webcam is optional: mouse mode works without one.

## Quick start

```sh
npm install
npm run dev        # http://localhost:5173
```

The camera only works on `localhost` or HTTPS. Click **Enable camera**, or **Use mouse instead**.
Append `?webgl` to the URL to force the WebGL2 fallback, `?hands=1` to track hands in one worker instead of two
(for slower machines), or `?gpu` to run tracking on the GPU delegate (usually slower here: it competes with
the renderer).

**First time with the camera:** press `T` for the tracking view. It shows your mirrored camera with your
tracked body, hands and face drawn over it (`B` turns the body skeleton off), and a live checklist of every gesture: what is detected right now, what
has fired and what hasn't. Press `K` there to calibrate your hands (about 15 seconds): it learns which hand
is your right, your pinch range and the area you can comfortably reach. If you calibrated before this
version, press `K` again: pinch is now measured in 3D, so the old pinch range was reset.

## Controls

| Input | Effect |
| ----- | ------ |
| Move a hand | The organism leans toward it |
| Pinch and pull | Grab and stretch the surface; release to let it snap back. A quick pinch gives a sharp impulse |
| Pinch and pull far | A droplet tears off and follows your fingers. Let go to throw it: it floats, drifts home and merges back |
| Pinch a loose droplet | Pick it up again; drop it onto the body to merge it straight away |
| Open hand, then a fast fist | Burst: the body splits into droplets that fly apart and come back one by one |
| Push a palm toward the camera | Shove the surface away |
| Rotate a wrist | Twist |
| Two hands apart / together / twisting | Expand / compress / spiral |
| Clap | Inward collapse; rebuilds it after disintegration |
| Blink, then burst both hands apart | Disintegrate |
| Hold your gaze on it | Crystalline formation where you look (best after calibration) |
| Blink / double blink / long blink | Shockwave / next metal / studio ↔ night (or rebuild) |
| Jaw / brows | Energy / intensity |
| Turn, nod, tilt your head | Rotates the reflections, raises it, rolls it |
| Mouse | Move to attract, drag to grab (drag far to tear off a droplet), wheel to expand, double-click for a shockwave |

Keys: `T` tracking view · `K` calibrate hands · `C` calibrate gaze · `Space` shockwave · `F` burst · `M` metal ·
`D` disintegrate · `N` night · `G` debug · `Q` quality · `S` sound · `V` camera · `R` reset · `H` hide UI ·
`?` help.

## Commands

| Command             | What it does                                    |
| ------------------- | ----------------------------------------------- |
| `npm run dev`       | Vite dev server with hot reload                 |
| `npm run typecheck` | Strict TypeScript check, no emit                |
| `npm test`          | Unit tests (Vitest)                             |
| `npm run build`     | Typecheck, then production build into `dist/`   |
| `npm run preview`   | Serve the production build locally              |

## Where things are

```
src/
  app/          App lifecycle and frame loop, tunables (config.ts), adaptive quality
  camera/       Camera permission, device states, frame pump (requestVideoFrameCallback)
  vision/       MediaPipe in module workers (two for hands, one for face and body); the pool client; landmark indices
  input/        Signal conditioning: One Euro filter, hands, two-hand gestures, face, blinks, gaze, pointer
  interaction/  The shared interaction state and every gesture-to-response rule
  simulation/   CPU body (lobes + tendrils), GPU fluid (render passes), GPU particles (compute)
  rendering/    Renderer and post chain, raymarched chrome organism, procedural environments, materials
  audio/        Procedural audio: modal-resonator AudioWorklet, drone, shimmer
  ui/           Intro, HUD, help, calibration, debug panel
tests/          Unit tests
public/models/  MediaPipe model files (see the README there for source, checksums and licence)
```

Tunables (thresholds, filter settings, sizes) are in `src/app/config.ts`.

## Privacy

Camera frames go from the camera to Web Workers in this tab and nowhere else. The models and WASM are served
from this project, not from a CDN. Hand and gaze calibration are stored in this browser's `localStorage` and
can be cleared from the tracking view and the gaze calibration screen. Sound is off until you turn it on.

## Known limitations

- Tracking was verified with synthetic cameras: Chromium's test pattern, and drawn hands and a face that
  MediaPipe detects. Detection quality with a real person, the left/right hand mapping, head-pose signs and blink sides still need a manual
  check (listed in SPEC.md).
- Gaze from a webcam is approximate. Calibration helps; expect a few percent of the screen of error at best.
- Measured on one machine (Apple M1 Pro). Other GPUs, Safari and Firefox are untested.
