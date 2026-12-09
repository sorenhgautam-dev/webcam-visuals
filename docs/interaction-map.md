# Interaction map

What each body signal does, as implemented. Every rule lives in `src/interaction/InteractionEngine.ts`; signal
extraction is in `src/input/`; thresholds are in `src/app/config.ts`. One gesture drives every system at once: body
forces, surface displacement, fluid, particles, audio and UI.

## Signals to responses

| Input | Derived from | Visual response | Audio |
| ----- | ------------ | --------------- | ----- |
| Hand position | Palm centre (wrist + four MCPs), mirrored; depth from hand size against a slow baseline | Attractor pulls lobes, tendrils and particles; the body drifts toward it; fluid follows hand velocity | Shimmer follows hand speed |
| Pinch | Thumb–index distance / hand size, in 3D, hysteresis 0.30 / 0.45 | Grab: the nearest surface is pulled toward the pinch point, weighted by distance; release springs back | Struck note, pitch from screen position |
| Fast pinch | Pinch distance velocity below −3.2 per second | Radial impulse and fluid splat | Bright strike |
| Pinch and pull far | Grab pull (target − anchor, 1.3× hand travel) past `tearDistance` 1.2 | The nearest outer lobe tears off as a droplet and follows the fingers; the body springs back. On release it keeps the throw, floats 2.2 s, drifts home and merges | Glass strike on tear, bell on merge |
| Pinch on a loose droplet | Pinch starts within 0.55 of a free droplet's edge (on screen) | Picks it up; dropping it on the body merges it at once | Struck note |
| Fist | Openness above 0.6, then below 0.2 within 700 ms (1.2 s cooldown) | Releases any grab, bursts every outer lobe into droplets that fly apart, bounce off the view edges and come back one by one | Low thud and a falling glass cascade |
| Push | Open palm with depth velocity above 1.1 per second | Surface shoved away from the camera | Strike |
| Flick | Hand speed above 9 world units per second (about a view width per second) | Particle burst | n/a |
| Wrist roll | Angle from index MCP to pinky MCP, unwrapped | Swirl around the attractor; lingering twist | Drone detune |
| Two hands: distance | Smoothed distance against 2.0 neutral | Expansion −0.8 to 1.2 | n/a |
| Two hands: twist and shear | Mean roll change; opposite vertical motion | Spiral twist; shear | n/a |
| Clap | Raw distance < 0.45 while closing faster than 2.0 per second | Inward shockwave; rebuilds after disintegration | Low bell |
| Burst | Separating faster than 3.2 per second | Particle burst; disintegrates within 1.2 s of a blink | n/a |
| Gaze | 7 features (iris offsets, head yaw and pitch, look blendshapes) fed to a ridge regression | Attraction where you look on the body; holding still for 1.2 s grows crystalline spikes there | Drone level and filter |
| Blink | Both eyes closed 50–450 ms (65% blendshape, 35% eye aspect ratio) | Shockwave from the gaze point | Bell |
| Double blink | Second blink within 650 ms | Next material (silver, dark chrome, iridescent, warm metal) | Glass chord |
| Long blink | Closed ≥ 750 ms | Swaps studio and night lighting, or rebuilds if disintegrated | Low swell |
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
- **Mood**: long blink or `N`, a cross-fade between the studio and night environments.
- **Segmentation**: a torn-off or burst droplet blends with a narrow smooth-min (0.045 instead of 0.42), eased
  so necks thin and snap and re-form instead of popping. Free droplets are merged when back in place or dropped
  onto the body. `F` bursts; `R` merges everything.

## Conditioning

- Hand calibration (tracking view, `K`) replaces three defaults with measured values: which MediaPipe
  handedness label means your right hand, the pinch thresholds (22% and 40% of the way from your pinched to your
  open thumb–index distance) and the reach box (your comfortable sweep, stretched to the whole screen). Speeds
  and clap distances stay in camera units, so their thresholds keep their physical meaning.

- Hands: confidence ramps in over 0.2 s; held 160 ms after loss, then faded over 350 ms; filters reset after
  600 ms away; a grab always releases on loss.
- Hand shape (pinch ratio, openness) is measured on MediaPipe's 3D world landmarks, so turning a hand toward
  the camera doesn't fake a fist or a pinch.
- Between tracking results each hand is carried forward along its recent motion (half the time since capture,
  at most 60 ms), so the organism moves at the display rate.
- Speeds (hand, depth, pinch, roll) are One Euro derivatives of the raw samples: they read the same at 15, 30
  or 40 results per second. Filter settings are in `config.filters`; how they were chosen is in
  `docs/technical-decisions.md` (16).
- Gaze holds its last estimate through blinks and loses confidence with closed eyes.
- Every signal has a safe "not tracked" value, and every force has a cap. The body resets any lobe that goes
  non-finite or out of range.
