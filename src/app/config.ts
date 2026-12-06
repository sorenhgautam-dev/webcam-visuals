// Every tunable threshold in one place. Units are noted per value; "normalized"
// means relative to hand size or screen size as described next to it.

export const config = {
  hands: {
    /**
     * MediaPipe's handedness label is documented as assuming a mirrored
     * (selfie) image. We feed raw camera frames, so by default its "Left" is
     * the user's right hand. If the debug overlay shows L and R swapped on
     * your setup, set this to false.
     */
    swapLabels: true,
    /** Pinch distance (thumb tip to index tip, divided by hand size) that starts a pinch. */
    pinchEnter: 0.3,
    /** Pinch distance that ends it. The gap between the two is the hysteresis band. */
    pinchExit: 0.45,
    /** Closing speed (normalized distance per second, negative = closing) that marks a fast pinch. */
    fastPinchVelocity: -2.2,
    /** Keep the last hand pose this long after the hand disappears. */
    holdMs: 160,
    /** Then fade its influence to zero over this long. */
    fadeMs: 350,
    /** Hand-size growth rate (fraction per second) that counts as a push toward the screen. */
    pushDepthVelocity: 1.4,
    pushCooldownMs: 500,
    /** Palm speed in world units per second that counts as a flick. */
    flickSpeed: 2.8,
    flickCooldownMs: 400,
    /** Seconds for a reacquired hand to ramp back to full influence. */
    rampSeconds: 0.2,
  },
  twoHands: {
    /** World-space hand distance treated as neutral (no expansion or compression). */
    neutralDistance: 2.0,
    clapDistance: 0.45,
    /** World units per second of closing speed needed for a clap. */
    clapClosingSpeed: 2.0,
    /** World units per second of separation speed needed for a burst. */
    burstSpeed: 3.2,
    cooldownMs: 900,
  },
  blink: {
    /** Eye-closure score (0 open, 1 closed) above which an eye counts as closed. */
    closeThreshold: 0.5,
    /** Score below which it counts as open again. */
    openThreshold: 0.3,
    /** Closures shorter than this are noise. */
    minMs: 50,
    /** Longest closure that still counts as a single blink. */
    maxSingleMs: 450,
    /** Closure that triggers a long blink, fired once while the eyes are still closed. */
    longMs: 750,
    /** A second blink within this window of the first becomes a double blink. */
    doubleWindowMs: 650,
    /** Both eyes must close within this window to count as one blink. */
    syncMs: 90,
    winkMinMs: 140,
    winkMaxMs: 700,
    cooldownMs: 200,
  },
  gaze: {
    /** Gaze speed (screen fractions per second) below which the gaze counts as held. */
    holdSpeed: 0.3,
    holdSeconds: 1.2,
    minConfidence: 0.3,
    uncalibratedConfidence: 0.35,
    ridgeLambda: 0.02,
  },
  face: {
    jawPulseThreshold: 0.6,
    jawCooldownMs: 1200,
    neutralSamples: 30,
  },
  filters: {
    // beta is per screen-width-per-second: large enough that fast moves track tightly.
    handPosition: { minCutoff: 1.6, beta: 0.8, dCutoff: 1.0 },
    handScalar: { minCutoff: 2.0, beta: 0.3, dCutoff: 2.5 },
    gaze: { minCutoff: 0.5, beta: 0.35, dCutoff: 1.0 },
    head: { minCutoff: 0.8, beta: 0.1, dCutoff: 1.0 },
    expression: { minCutoff: 1.5, beta: 0.2, dCutoff: 1.0 },
  },
  sim: {
    substepHz: 120,
    maxSubsteps: 6,
    /** World-space half size of the 2D fluid domain (it spans -h..h in x and y). */
    fluidHalfSize: 4.4,
    bodyRadius: 0.95,
  },
  camera: {
    fov: 35,
    distance: 8,
  },
};

export type Config = typeof config;
