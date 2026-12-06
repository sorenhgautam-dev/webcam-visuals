# Interaction map

How body signals become visual and audio responses. Everything here is **proposed**; none of it is built or
tuned. Signal names refer to MediaPipe Tasks Vision outputs (HandLandmarker: 21 landmarks per hand;
FaceLandmarker: 478 landmarks including iris, 52 blendshapes, and an optional facial transformation matrix).

## Signals to responses

| Input | Source | Derived signal | Visual response | Audio response | Risk |
| ----- | ------ | -------------- | --------------- | -------------- | ---- |
| Hand position | Hand landmarks (palm center) | Normalized x, y, depth proxy from hand size; mirrored | Organism is pulled toward the hand; a second hand makes a second attractor | Filter cutoff follows hand height | Depth from a 2D camera is a rough proxy |
| Hand speed | Frame-to-frame palm delta | Speed and direction | Wake, ripples, droplets shed on a fast flick | Filtered-noise swell scaled by speed | Needs smoothing or jitter reads as speed |
| Pinch | Thumb-tip to index-tip distance, divided by palm size | 0 to 1 pinch amount | Pinch pulls a tendril out of the surface; release snaps it back | Pitched tone, pitch from pinch amount | Hand rotation distorts the distance |
| Open palm and fist | Finger curl from landmarks, or the GestureRecognizer's `Open_Palm` and `Closed_Fist` | Inflate vs condense, 0 to 1 | Open expands and smooths; fist contracts and sharpens | Low pad opens or closes | Choose recognizer vs hand-rolled curl (see decisions) |
| Gaze | Eye-look blendshapes (`eyeLookIn/Out/Up/Down`, left and right) | Coarse look direction relative to the head | Organism turns toward where you look; a highlight slides across it | None | Uncalibrated, not a screen pointer. Use as attention bias only |
| Blink | `eyeBlinkLeft` and `eyeBlinkRight` with hysteresis | Blink event with duration | Short blink: faint pulse. Long deliberate blink (over about 400 ms): shockwave and momentary liquefaction | Soft transient; deliberate blink gets a larger one | Spontaneous blinks every few seconds must not fire the big event |
| Mouth open | `jawOpen` | 0 to 1 | Organism opens, hollows or ruptures along a seam | Swell | Talking triggers it constantly |
| Smile | `mouthSmileLeft` and `mouthSmileRight` | 0 to 1 | Surface calms and brightens; reflections warm | Harmonic shift | Threshold varies by face |
| Brow raise | `browInnerUp` | 0 to 1 | Surface tension rises; tiny spikes | High shimmer | Often fires with surprise and with glasses glare |
| Head orientation | Facial transformation matrix (yaw, pitch, roll) | Euler angles, smoothed | Environment reflections rotate; camera parallax | Subtle stereo pan | Matrix output must be enabled and checked for sign and mirroring |

## Signal conditioning (applies to every continuous signal)

- Mirror horizontally so the organism moves like a reflection of the user.
- Gate by detection confidence, and hold the last value briefly before decaying to idle.
- Smooth with an adaptive low-pass filter (the One Euro filter is the usual choice) so slow motion stays smooth and
  fast motion stays responsive.
- Treat blinks, flicks and pinch-releases as discrete events with debounce; everything else is continuous.
- Every signal needs a defined value for "not tracked", and that value must be safe (no NaN, no stuck force).

## Open questions

- Gesture recognition: use MediaPipe's GestureRecognizer or derive gestures from landmarks.
- Which expressions are worth mapping at all. Fewer, stronger mappings will read better than all of them.
- Whether audio is driven by tracking signals directly or by the organism's simulated state (the plan prefers the
  state, so audio stays coherent when tracking drops).
