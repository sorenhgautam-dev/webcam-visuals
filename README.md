<div align="center">

# 🪩 CHROME GOD

**a blob of liquid chrome that lives in your browser and does what your hands tell it to**

<img src="docs/images/hero.jpg" width="760" alt="The chrome blob floating in a cloud of particles">

![WebGPU](https://img.shields.io/badge/WebGPU-on-111111)
![three.js](https://img.shields.io/badge/three.js-r187-111111?logo=threedotjs)
![MediaPipe](https://img.shields.io/badge/MediaPipe-hands%20%2B%20face-111111)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-111111?logo=typescript)

</div>

Move your hand and it leans toward you. Pinch and pull to stretch it, pull hard enough and a droplet rips right
off. Open your hand and snap it shut into a fist and the whole thing bursts apart. It watches your face too:
blinks send shockwaves through it, opening your jaw gives it energy, and turning your head swings the
reflections around.

Everything runs on your machine. The camera feed goes to MediaPipe in web workers in the same tab and never gets
uploaded anywhere.

It's a side project and still rough in places, see [what's not done yet](#-whats-not-done-yet).

| 🤏 pinch and pull far | ✊ open hand, then fist | 😑 double blink |
| :---: | :---: | :---: |
| <img src="docs/images/tear.jpg" alt="A droplet torn off the blob" width="260"> | <img src="docs/images/burst.jpg" alt="The blob burst into droplets" width="260"> | <img src="docs/images/dark-chrome.jpg" alt="The blob in dark chrome" width="260"> |
| a droplet rips off and follows your fingers | the blob bursts, then pulls itself back together | swaps the metal (this one's dark chrome) |

## 🚀 Running it

You need Node 20.19+ or 22.12+ (22 is better, 20 is end of life) and a browser with WebGPU. I use Brave, Chrome
and Edge should work too. If your browser doesn't have WebGPU it falls back to WebGL2 by itself.

```sh
npm install
npm run dev
```

Open http://localhost:5173 and hit **Enable camera**. No webcam, or you don't feel like turning it on? **Use
mouse instead** works fine. (The camera only works on localhost or https, browsers block it otherwise.)

A few URL flags I use while testing:

- `?webgl` forces the WebGL2 fallback
- `?hands=1` uses one hand tracking worker instead of two, try it if your machine is struggling
- `?gpu` runs tracking on the GPU. On my laptop that's actually slower because it fights the renderer for the
  GPU, but yours might be different

## 🎯 First time? Calibrate

Press <kbd>T</kbd> to open the tracking view. You see yourself mirrored with the skeleton drawn over your hands,
face and body (<kbd>B</kbd> hides the body), plus a checklist that lights up as each gesture gets picked up.
It's the easiest way to see what's actually working.

While you're there, press <kbd>K</kbd> to calibrate your hands. Takes about 15 seconds. It works out which hand
is your right one (MediaPipe's left/right labels can come out swapped), how far your pinch goes, and how far
you can comfortably reach, so you don't have to stretch to get to the edges of the screen.

If you calibrated on an older version, do it again. Pinch is measured in 3D now, so the old pinch values got
reset.

## 🕹️ What you can do

### 🖐️ One hand

- move it around and the blob leans toward it
- pinch and pull to stretch it, let go and it snaps back. A quick, snappy pinch gives it a smack
- pinch and pull far to tear off a droplet. It follows your fingers, let go to throw it. It floats around for a
  bit, then drifts home and merges back in
- pinch a loose droplet to pick it up again, drop it on the body to merge it straight away
- open hand, then close it into a fist quickly: the blob bursts into droplets that fly apart and come back one
  by one
- push your palm toward the camera to shove the surface away
- rotate your wrist to twist it

### 🙌 Two hands

- pull them apart to expand it, bring them together to squash it, twist them for a spiral
- clap for an inward collapse
- blink, then throw both hands apart, and it disintegrates 💥 Clap or do a long blink to bring it back (it also
  rebuilds itself after about 7 seconds)

### 😶 Face

- blink for a shockwave
- double blink to switch metal (silver, dark chrome, iridescent, warm metal)
- long blink to flip between studio and night lighting
- open your jaw for energy, raise your brows for intensity
- turn, nod or tilt your head and the reflections follow
- stare at one spot for a second or so and crystal spikes grow there. This works a lot better after gaze
  calibration (<kbd>C</kbd>)

### 🖱️ Mouse

Move to attract, drag to grab (drag far to tear off a droplet), scroll to expand, double click for a
shockwave.

### ⌨️ Keys

| Key | Does | Key | Does |
| :---: | --- | :---: | --- |
| <kbd>T</kbd> | tracking view | <kbd>D</kbd> | disintegrate |
| <kbd>K</kbd> | calibrate hands | <kbd>N</kbd> | night lighting |
| <kbd>C</kbd> | calibrate gaze | <kbd>S</kbd> | sound on/off |
| <kbd>Space</kbd> | shockwave | <kbd>V</kbd> | camera on/off |
| <kbd>F</kbd> | burst into droplets | <kbd>R</kbd> | reset |
| <kbd>M</kbd> | next metal | <kbd>H</kbd> | hide the UI |
| <kbd>G</kbd> | debug panel | <kbd>Q</kbd> | quality |
| <kbd>?</kbd> | help | | |

The full list with the exact thresholds is in [docs/interaction-map.md](docs/interaction-map.md).

## 🔧 How it works (short version)

- Three.js with the WebGPU renderer and TSL shaders. The blob isn't a mesh, it's a raymarched SDF: 8 lobes
  blended together plus a few tendrils, with the physics running on the CPU. The fluid and particles run on the
  GPU.
- Hand tracking runs in two web workers that take turns on camera frames, and a third one handles your face (and
  your body while the tracking view is open). They all run on the CPU, which turned out faster than the GPU
  because the GPU is busy rendering.
- Hand positions get smoothed with One Euro filters and pushed a little ahead between frames, so the blob keeps
  up with you even though tracking only runs about 30 times a second.
- All the sound is synthesized (an AudioWorklet full of resonators, no samples). It's off until you press
  <kbd>S</kbd> 🔊

On my M1 Pro it holds 60 fps with hands tracked about 30 times a second, and it's roughly a tenth of a second
from moving your hand to the blob reacting.

Why things ended up the way they did: [docs/technical-decisions.md](docs/technical-decisions.md).
What's built vs. what's actually been checked: [SPEC.md](SPEC.md).

## 🗂️ Project layout

```
src/
  app/          main loop, config.ts (every tunable lives here), adaptive quality
  camera/       webcam setup and the frame pump
  vision/       MediaPipe workers
  input/        filtering and gesture detection for hands, face, blinks, gaze, mouse
  interaction/  what each gesture actually does to the blob
  simulation/   blob physics (CPU), fluid and particles (GPU)
  rendering/    renderer, chrome shader, environments, materials
  audio/        procedural sound
  ui/           HUD, help, calibration screens, debug panel
tests/          vitest tests
public/models/  MediaPipe models (where they're from and their licence is in the README there)
```

If something feels too sensitive or not sensitive enough, the thresholds are all in `src/app/config.ts`.

## 📜 Scripts

- `npm run dev` dev server with hot reload
- `npm test` run the tests
- `npm run typecheck` TypeScript check only
- `npm run build` typecheck, then build into `dist/`
- `npm run preview` serve the build locally

## 🔒 Privacy

Nothing gets uploaded. Frames go from your camera to workers in the same tab and that's it. The models and the
WASM files ship with the project, so there's no CDN either. Your hand and gaze calibration are saved in the
browser's localStorage, and you can clear them from the tracking view and the gaze calibration screen.

## 🚧 What's not done yet

- I've mostly tested tracking with fake camera input (drawn hands and faces that MediaPipe picks up), so the
  gesture thresholds still need tuning with real hands. A few things, like which way head tilt goes and which
  eye is which for winks, haven't been checked on a real face yet. SPEC.md has the full list.
- Webcam gaze tracking is never going to be precise. Even after calibrating, expect it to be off by a few
  percent of the screen.
- I've only run it on my M1 Pro. Safari, Firefox and other GPUs are untested.

<div align="center">

go poke the blob 🫠

</div>
