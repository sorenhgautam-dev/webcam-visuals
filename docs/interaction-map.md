# Interaction map

What each body signal does, as implemented. Every rule lives in `src/interaction/InteractionEngine.ts`; signal
extraction is in `src/input/`; thresholds are in `src/app/config.ts`. One gesture drives every system at once: body
forces, surface displacement, fluid, particles, audio and UI.

## Signals to responses

| Input | Derived from | Visual response | Audio |
| ----- | ------------ | --------------- | ----- |
| Hand position | Palm centre (wrist + four MCPs), mirrored; depth from hand size against a slow baseline | Attractor pulls lobes, tendrils and particles; the body drifts toward it; fluid follows hand velocity | Shimmer follows hand speed |
| Pinch | Thumb–index distance / hand size, hysteresis 0.30 / 0.45 | Grab: the nearest surface is pulled toward the pinch point, weighted by distance; release springs back | Struck note, pitch from screen position |
| Fast pinch | Pinch distance velocity below −2.2 per second | Radial impulse and fluid splat | Bright strike |
| Push | Open palm with depth velocity above 1.4 | Surface shoved away from the camera | Strike |
| Flick | Hand speed above 2.8 world units per second | Particle burst | n/a |
| Wrist roll | Index MCP → pinky MCP angle, unwrapped | Swirl around the attractor; lingering twist | Drone detune |
| Two hands: distance | Smoothed distance against 2.0 neutral | Expansion −0.8 to 1.2 | n/a |
| Two hands: twist and shear | Mean roll change; opposite vertical motion | Spiral twist; shear | n/a |
| Clap | Raw distance < 0.45 while closing faster than 2.0 per second | Inward shockwave; rebuilds after disintegration | Low bell |
| Burst | Separating faster than 3.2 per second | Particle burst; disintegrates within 1.2 s of a blink | n/a |
| Gaze | 7 features (iris offsets, head yaw and pitch, look blendshapes) → ridge regression | Attraction where you look on the body; holding still for 1.2 s grows crystalline spikes there | Drone level and filter |
| Blink | Both eyes closed 50–450 ms (65% blendshape, 35% eye aspect ratio) | Shockwave from the gaze point | Bell |
| Double blink | Second blink within 650 ms | Next material (silver, dark chrome, iridescent, warm metal) | Glass chord |
| Long blink | Closed ≥ 750 ms | Studio ↔ night lighting, or rebuild if disintegrated | Low swell |
| Wink | One eye 140–700 ms | Small side ripple | n/a |
| Jaw | `jawOpen` | Energy: faster, deeper ripples; pulse on opening past 0.6 | Drone opens |
| Brows | Inner and outer up minus down | Intensity of secondary motion and rim light | Resonance |
| Head yaw, pitch, roll | Facial transformation matrix vs. neutral (first 30 samples; `R` re-centres) | Environment rotation, vertical bias, twist, camera parallax | n/a |
| Mouse | Move, drag, wheel, double-click | Attract, grab, expand, shockwave (demo mode, or alongside the camera) | Same as hands |

## Events

- **Awakening**: on start (mouse) or when you first appear (camera), scattered particles converge into the body.
- **Disintegration**: blink plus burst, or `D`. The surface is carved away and particles fly out. It rebuilds on a
  clap, a long blink, `D`, or by itself after 7 s.
- **Material transformation**: double blink or `M`, a 1.4 s blend.
- **Mood**: long blink or `N`, a studio ↔ night environment cross-fade.

## Conditioning

- Hand calibration (tracking view, `K`) replaces three defaults with measured values: which MediaPipe
  handedness label means your right hand, the pinch thresholds (22% and 40% of the way from your pinched to your
  open thumb–index distance) and the reach box (your comfortable sweep, stretched to the whole screen). Speeds
  and clap distances stay in camera units, so their thresholds keep their physical meaning.

- Hands: confidence ramps in over 0.2 s; held 160 ms after loss, then faded over 350 ms; filters reset after
  600 ms away; a grab always releases on loss.
- Gaze holds its last estimate through blinks and loses confidence with closed eyes.
- Every signal has a safe "not tracked" value, and every force has a cap. The body resets any lobe that goes
  non-finite or out of range.
