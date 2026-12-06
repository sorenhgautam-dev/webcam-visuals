# CHROME GOD: Spec

**Reading the status columns.** *Intended* is the design target. *Implemented* means code exists. *Verified* means
it was checked on real hardware or a real browser, with the evidence named. Anything not verified is unverified,
including things that are implemented. Update the ledger when behavior changes, not the prose around it.

## Vision

A premium interactive installation in a browser tab. One liquid-chrome organism floats in a dark, reflective
space. It reacts to your body through the webcam: it follows and stretches toward your hands, glances where you
look, flinches or ripples when you blink, changes mood with your expression, and the world tilts as you turn your
head. It should feel like a piece of futuristic CGI that happens to be reacting to you, not a filter on your video.

## Principles

- **One creature, not an effect.** It has momentum, memory and idle behavior of its own. Input steers it; it is
  never a direct mapping of tracking points to pixels.
- **Chrome is the material.** The reflective environment matters as much as the shape. Color lives in reflections,
  not in the UI.
- **Latency over fidelity.** Reduce visual quality before reducing responsiveness.
- **The body is the interface.** No controls on screen during the experience beyond a way to quit and a way to see
  why tracking is lost.
- **Private by default.** Video and landmarks stay on the device.

## Scope

In: one user, one webcam, desktop browser with WebGPU, fullscreen, generated audio.
Out for the first version: multiple users, recording or export, mobile, accounts, any server.

Input signals and their mappings are in [docs/interaction-map.md](docs/interaction-map.md). Technology choices are
in [docs/technical-decisions.md](docs/technical-decisions.md).

## Behavior ledger

| ID | Behavior | Implemented | Verified |
| -- | -------- | ----------- | -------- |
| F0 | Capability report for the current browser | Yes | Chrome 158 on an Apple M1 Pro (driven by Playwright): WebGPU, WebGL2, OffscreenCanvas, module worker and AudioWorklet reported present. Not checked on Safari, Firefox or any other GPU. |
| C1 | Start the camera, with clear states for prompt, denied, no device and in use elsewhere | No | No |
| T1 | Track hands and map position to organism attraction | No | No |
| T2 | Recognize pinch, open palm and fist | No | No |
| T3 | Read facial expression (jaw, smile, brows, pucker) | No | No |
| T4 | Detect deliberate blinks, ignoring spontaneous ones | No | No |
| T5 | Approximate gaze as an attention bias (not a pointer) | No | No |
| T6 | Head orientation drives the environment and camera | No | No |
| R1 | Liquid-chrome organism rendering | No | No |
| R2 | GPU simulation that deforms and sheds the organism | No | No |
| R3 | Clear message and graceful path when WebGPU is unavailable | No | No |
| A1 | Generated audio that follows the organism's state | No | No |

## Acceptance criteria

All of these are targets. None is measured yet.

1. **Frame pacing.** p95 frame time at or under 20 ms (about 50 fps or better) at 1080p with tracking running, on
   an Apple M1 Pro-class laptop.
2. **Responsiveness.** Median delay from camera frame to a visible organism reaction at or under 120 ms,
   measured with timestamped frames or a high-speed capture, not estimated.
3. **Tracking loss.** When a hand or face disappears, the organism eases to idle within 500 ms with no snapping,
   NaNs or stuck forces, and reacquires without a jump.
4. **Blinks.** At least 18 of 20 deliberate blinks register; spontaneous blinks do not trigger the major event.
5. **Failure states.** Camera denied, no camera, and no WebGPU each show a clear message and never leave a blank or
   frozen page.
6. **Privacy.** No network request carries camera frames or landmarks, and no model or script loads from a
   third-party host at runtime. Check in the network panel.
7. **Start-up.** First interactive frame within 5 s of granting camera permission on broadband, including model
   load.
8. **Stability.** A 30-minute session shows no memory growth over 10% and no tracking degradation.

## Open product questions

- Is the user's video ever visible (faint silhouette in reflections, or never)?
- Does audio react to the microphone, or only to tracking? The current plan assumes no microphone.
- What happens with two people in frame: ignore the second, or let them share the organism?
- Is there a start screen, and what does the idle state look like before any input?
