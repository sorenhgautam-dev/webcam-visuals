# CHROME GOD

A blob of liquid chrome in the browser that you push around with your hands through the webcam.

![The chrome blob floating in a cloud of particles](docs/images/hero.jpg)

Hand and face tracking run locally with MediaPipe, in web workers in the same tab, so the video never leaves
your computer.

## Running it

You need Node 20.19+ or 22.12+ and a browser with WebGPU. I use Brave, and Chrome and Edge should work too.
Without WebGPU it drops to WebGL2 on its own.

```sh
npm install
npm run dev
```

Then open http://localhost:5173 and click **Turn on camera**, or **Use the mouse** if you'd rather not. Browsers
only allow the camera on localhost or https.

If it stutters, add `?hands=1` to the URL to run hand tracking in one worker instead of two. `?webgl` forces
the WebGL2 renderer, and `?gpu` moves tracking onto the GPU, which was slower on my laptop because it competes
with the rendering.

`npm test` runs the tests and `npm run build` makes a production build in `dist/`.

## Calibrating

Press `T` for the tracking view. It shows the camera mirrored with your hands, face and body tracked on top,
plus a checklist that lights up as each gesture is detected. It's the quickest way to find out why something
isn't reacting. `B` hides the body skeleton.

From there, `K` calibrates your hands in about 15 seconds. It checks which hand MediaPipe thinks is your right
(the labels sometimes come out swapped), measures your pinch, and maps the area you can comfortably reach to
the whole screen. If you calibrated on an older version, run it again: pinch is measured in 3D now, so the old
values were reset. Calibration is kept in localStorage and can be cleared from the same screen.

## What you can do

The ring and dots that follow your hand are what the camera sees. The ring is your palm and it shrinks as you
close your hand; the dots are your fingertips. As you start a pinch, a line joins your thumb and index finger
and firms up as they close, then turns into a solid dot when the pinch catches. If a gesture isn't working,
watch those first.

Moving a hand pulls the blob toward it, and poking it with a fingertip dents the surface and sends a ripple
across it. Pinch and pull to stretch the surface; it snaps back when you let go, and a quick pinch hits it
harder. Keep pulling and a droplet tears off and follows your fingers. Let go and it flies off, floats for a
couple of seconds and finds its way back. Loose droplets can be pinched and picked up again.

You don't have to reach the blob to grab it. Pinch from across the screen and it stretches out toward your
fingers; pull back and a droplet rips off into your hand.

Hold an open hand still for about a second and the ring around your palm fills up. Then the blob comes over
and follows your hand around like a pet. Close your hand, pinch or flick to let it go.

Open your hand and close it into a fist quickly and the whole blob bursts into droplets, which come back one at
a time. Pushing a palm toward the camera shoves the surface away, and rotating your wrist twists it.

<img src="docs/images/tear.jpg" width="49%" alt="A droplet torn off the blob"> <img src="docs/images/burst.jpg" width="49%" alt="The blob burst into droplets">

With two hands you can stretch it apart, squash it or twist it into a spiral. Clapping collapses it inward.
Blink and then throw both hands apart and it disintegrates; a clap or a long blink rebuilds it, and it rebuilds
itself after about 7 seconds anyway.

Your face does the rest. A blink sends a shockwave through it, a double blink changes the metal (silver, dark
chrome, iridescent, warm metal) and a long blink switches between studio and night lighting. Opening your jaw
gives it energy and raising your brows makes it more intense. Turning your head moves the reflections. If you
stare at one spot for a second or so, crystal spikes grow there, although that works much better after gaze
calibration (`C`).

With the mouse: move to attract, drag to grab (drag far to tear off a droplet), scroll to expand, double-click
for a shockwave.

Keys: `T` tracking view, `K` hand calibration, `C` gaze calibration, `Space` shockwave, `F` burst, `M` next
metal, `D` disintegrate, `N` night, `S` sound, `V` camera, `R` reset, `H` hide UI, `G` debug, `Q` quality, `?`
help.

The exact thresholds for every gesture are in [docs/interaction-map.md](docs/interaction-map.md).

## How it works

The renderer is three.js with WebGPU and TSL shaders. The blob is a raymarched signed distance field rather
than a mesh: eight lobes blended together plus four tendrils, simulated on the CPU at 120 Hz. The fluid and the
particles run on the GPU.

Hand tracking runs in two web workers that take alternate camera frames, and a third worker handles the face
(and the body skeleton while the tracking view is open). They all use MediaPipe's CPU delegate. The GPU
delegate was slower here, since the renderer already keeps the GPU busy. Hand positions go through One Euro
filters and are extrapolated a little between frames, so the blob moves smoothly even though tracking only
updates about 30 times a second.

On my M1 Pro it renders at 60 fps, and a hand movement shows up in the blob about a tenth of a second later.
The sound is synthesized in an AudioWorklet, with no samples, and stays off until you press `S`.

[docs/technical-decisions.md](docs/technical-decisions.md) explains why things are built this way, and
[SPEC.md](SPEC.md) lists what has been verified and what hasn't.

## Code layout

```
src/
  app/          main loop, config.ts (all the tunables), adaptive quality
  camera/       webcam setup and the frame pump
  vision/       MediaPipe workers
  input/        filtering and gesture detection for hands, face, blinks, gaze, mouse
  interaction/  what each gesture does to the blob
  simulation/   blob physics (CPU), fluid and particles (GPU)
  rendering/    renderer, chrome shader, environments, materials
  audio/        procedural sound
  ui/           intro, HUD, help, calibration screens, debug panel
tests/          vitest tests
public/models/  MediaPipe models (source and licence in the README there)
```

If a gesture feels too sensitive or not sensitive enough, its threshold is in `src/app/config.ts`.

## Not done yet

I've mostly tested tracking with a fake camera that shows emoji hands and faces to the real MediaPipe models.
That's how I found that a real pinch measures 0.35 to 0.5 hand sizes between thumb and index (the old
threshold was 0.3, so most pinches never fired) and that a fist was reading as a pinch. The thresholds still
need tuning with real hands. A few things haven't been checked on a real face at all, like the direction
of head tilt and which eye counts as left for winks. SPEC.md has the full list.

Webcam gaze tracking is rough. Even after calibrating, expect it to be off by a few percent of the screen.

It has only been run on an M1 Pro. Safari, Firefox and other GPUs are untested.
