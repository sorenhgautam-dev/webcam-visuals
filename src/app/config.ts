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
    /**
     * Pinch distance (thumb tip to index tip, divided by hand size, in 3D) that
     * starts a pinch. MediaPipe reads a real pinch at 0.35-0.49 and an open
     * hand near 1.0, so 0.3 missed most pinches. Hand calibration (K)
     * replaces this with your own measured range.
     */
    pinchEnter: 0.5,
    /** Pinch distance that ends it. The gap between the two is the hysteresis band. */
    pinchExit: 0.7,
    /**
     * Index fingertip to wrist, in hand sizes. A fist curls it to about 0.7; a
     * pinch or an open hand keeps it at 1.4-2.0. Below this, thumb on index is
     * a fist (no pinch starts, and a pinch in progress lets go) and the hand
     * can count as a fist; above it, pointing never fires the fist burst.
     */
    curledIndexReach: 1.15,
    /**
     * Closing speed (normalized distance per second, negative = closing) that
     * marks a fast pinch. A pinch closed over half a second peaks near -2.3, a
     * snap over 0.15 s passes -4.2.
     */
    fastPinchVelocity: -3.2,
    /** Keep the last hand pose this long after the hand disappears. */
    holdMs: 160,
    /** Then fade its influence to zero over this long. */
    fadeMs: 350,
    /**
     * Hand-size growth rate (fraction per second) that counts as a push toward
     * the screen. Drifting 25% closer over a second peaks near 0.7; a push that
     * grows the hand 35% in 0.3 s passes 1.5.
     */
    pushDepthVelocity: 1.1,
    pushCooldownMs: 500,
    /**
     * Palm speed in world units per second that counts as a flick (the view is
     * about 9 units wide). An ordinary move, 40% of the frame in 0.8 s, peaks
     * near 7; a quick swipe, half the frame in 0.5 s, passes 11.
     */
    flickSpeed: 9,
    flickCooldownMs: 400,
    /** Seconds for a reacquired hand to ramp back to full influence. */
    rampSeconds: 0.2,
    /**
     * Between tracking results, carry each hand forward along its recent motion
     * by this fraction of the time since its frame was captured (0 = off). This
     * moves the organism at the display rate and hides part of the delay.
     */
    predictGain: 0.5,
    /** Never predict further ahead than this, ms. */
    predictMaxMs: 60,
    /** Time constant for the motion estimate used to predict, seconds. */
    predictSmoothing: 0.05,
    /** Fist burst: the hand must close from open (above this openness, 0 fist .. 1 open)… */
    fistFromOpenness: 0.55,
    /** …to a fist (below this, with the index curled in)… */
    fistOpenness: 0.25,
    /** …within this many ms. A hand that was never open, or closes slowly, does nothing. */
    fistWindowMs: 900,
    fistCooldownMs: 1200,
  },
  body: {
    /**
     * How far a grab must pull (target minus anchor, world units) before the
     * nearest lobe tears off as a droplet. The target moves 1.3x the hand, so
     * this is about 0.9 units of hand travel, roughly a tenth of the view width.
     */
    tearDistance: 1.2,
    /** Seconds a thrown droplet floats freely before drifting home. */
    floatSeconds: 2.2,
    /** A free droplet this close to its place in the body merges back. */
    mergeDistance: 0.45,
    /** Outward speed of droplets in a fist burst, world units per second. */
    burstSpeed: 6,
  },
  play: {
    /**
     * Magnet pull: once a pinching hand is off the body, the grab's offset
     * melts at this rate (1/s), so the grabbed surface stretches out to the
     * fingers. Far enough away, the pull passes tearDistance and a droplet
     * snaps into the hand.
     */
    magnetRate: 3.5,
    /**
     * Pinched from a distance, the surface reaches out this fraction of
     * tearDistance toward the fingers, and no further until the hand pulls
     * away from the body (1.5 units of reach per unit pulled).
     */
    magnetReach: 0.75,
    /** Pet mode: an open hand (openness above this)… */
    petOpenness: 0.65,
    /** …moving slower than this (world units per second)… */
    petStillSpeed: 2.5,
    /** …for this long calls the body over to follow the palm. */
    petHoldSeconds: 0.9,
    /** Moving faster than this while petting throws it off the hand. */
    petLetGoSpeed: 9,
    /** Fingertip reach beyond a lobe's radius where poking starts pushing it, world units. */
    pokeRadius: 0.18,
    /** Push strength of a poking fingertip. */
    pokeForce: 60,
    /** At most one poke ripple per this many seconds. */
    pokeRippleGap: 0.15,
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
    // Chosen by simulation (15 and 30 results/s, 60 ms delay, landmark noise
    // 0.3–0.5% of the frame, with the prediction above): about 6% less lag behind
    // a moving hand than 1.2 / 6 had before the derivative fix, at the same jitter.
    handPosition: { minCutoff: 1.0, beta: 14, dCutoff: 1.0 },
    // Pinch, hand size and roll. beta 1.0 starts a pinch 40–57 ms after the
    // fingers close at 30 results/s (it was 61–63 ms).
    handScalar: { minCutoff: 2.0, beta: 1.0, dCutoff: 2.5 },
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
