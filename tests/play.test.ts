import { describe, expect, it } from 'vitest';
import { config } from '../src/app/config';
import { FaceTracker } from '../src/input/face';
import { GazeEstimator } from '../src/input/gaze';
import { HandSlot, type HandEvent } from '../src/input/hands';
import { TwoHandTracker } from '../src/input/twoHands';
import { GRAB_SLOTS, InteractionEngine, type EngineEvent } from '../src/interaction/InteractionEngine';
import { BodySim, type BodyEvent } from '../src/simulation/BodySim';
import { VIEW, makeHand } from './helpers';

type Shape = Parameters<typeof makeHand>[0];

/**
 * The whole loop with one right hand: tracking at 30 Hz, the engine and body
 * at 60 Hz, as in the app.
 */
function playground() {
  const engine = new InteractionEngine();
  engine.awaken();
  engine.state.bounds.set(VIEW.halfWidth, VIEW.halfHeight);
  const body = new BodySim();
  for (let i = 0; i < 90; i++) body.step(1 / 60, engine.state);
  const slot = new HandSlot('right');
  const left = new HandSlot('left');
  const two = new TwoHandTracker();
  const face = new FaceTracker();
  const gaze = new GazeEstimator();
  const events: EngineEvent[] = [];
  const bodyEvents: BodyEvent[] = [];
  const handEvents: HandEvent[] = [];
  let t = 0;
  const step = (shape: Shape): void => {
    const ev: HandEvent[] = [];
    slot.ingest(makeHand(shape), t, 1, VIEW, ev);
    handEvents.push(...ev);
    for (let k = 0; k < 2; k++) {
      engine.update(1 / 60, t, {
        left: left.state,
        right: slot.state,
        two: two.state,
        face: face.state,
        gaze: gaze.state,
        pointer: { active: false, u: 0.5, v: 0.5, down: false, expansion: 0, lastMove: -Infinity },
        pointerEnabled: false,
        view: VIEW,
        handEvents: k === 0 ? ev : [],
        twoEvents: [],
        faceEvents: [],
        pointerSignals: [],
      });
      events.push(...engine.events);
      body.step(1 / 60, engine.state);
      bodyEvents.push(...body.events);
      engine.handleBodyEvents(body.events, VIEW);
      events.push(...engine.events);
      t += 1000 / 60;
    }
  };
  /** Hold a shape for some seconds. */
  const hold = (shape: Shape, seconds: number): void => {
    for (let i = 0; i < Math.round(seconds * 30); i++) step(shape);
  };
  /** Move from one shape to another (cx, cy interpolated) over some seconds. */
  const move = (a: Shape, b: Shape, seconds: number): void => {
    const n = Math.round(seconds * 30);
    for (let i = 1; i <= n; i++) {
      const k = i / n;
      step({ ...a, ...b, cx: lerp(a?.cx ?? 0.5, b?.cx ?? 0.5, k), cy: lerp(a?.cy ?? 0.5, b?.cy ?? 0.5, k) });
    }
  };
  return { engine, body, slot, events, bodyEvents, handEvents, hold, move };
}

const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;
/** Image x of a world x (the hand view is mirrored). */
const cxAt = (x: number): number => 1 - (x / VIEW.halfWidth + 1) / 2;
const cyAt = (y: number): number => (1 - y / VIEW.halfHeight) / 2;

describe('magnet pull', () => {
  it('reaches toward a pinch made away from the body, without tearing on its own', () => {
    const p = playground();
    const at = { cx: cxAt(2.5), cy: cyAt(0) };
    p.hold({ ...at }, 0.2);
    const before = Math.max(...p.body.lobes.map((l) => l.pos.x));
    p.hold({ ...at, pinch: 0.3 }, 1.2);
    const g = p.engine.state.grabs[GRAB_SLOTS.right]!;
    expect(g.active).toBe(true);
    const reach = g.target.clone().sub(g.anchor);
    // Most of the way to a tear, pointing at the fingers.
    expect(reach.length()).toBeGreaterThan(0.6 * config.body.tearDistance);
    expect(reach.x).toBeGreaterThan(0.5);
    expect(p.bodyEvents.some((e) => e.type === 'tear')).toBe(false);
    // The near side of the body has stretched out toward the hand.
    expect(Math.max(...p.body.lobes.map((l) => l.pos.x))).toBeGreaterThan(before + 0.35);
  });

  it('tears a droplet into the hand when it pulls away', () => {
    const p = playground();
    const at = { cx: cxAt(2.2), cy: cyAt(0) };
    p.hold({ ...at }, 0.2);
    p.hold({ ...at, pinch: 0.3 }, 0.8);
    p.move({ ...at, pinch: 0.3 }, { cx: cxAt(3.0), cy: cyAt(0), pinch: 0.3 }, 0.3);
    p.hold({ cx: cxAt(3.0), cy: cyAt(0), pinch: 0.3 }, 0.6);
    expect(p.bodyEvents.filter((e) => e.type === 'tear')).toHaveLength(1);
    const held = p.body.lobes.find((l) => l.heldBy === GRAB_SLOTS.right);
    expect(held).toBeDefined();
    expect(held!.pos.x).toBeGreaterThan(2.2);
  });

  it('still pulls relative to the hand when the pinch starts over the body', () => {
    const p = playground();
    const at = { cx: cxAt(0.4), cy: cyAt(0.1) };
    p.hold({ ...at }, 0.2);
    p.hold({ ...at, pinch: 0.3 }, 0.4);
    const g = p.engine.state.grabs[GRAB_SLOTS.right]!;
    expect(g.target.distanceTo(g.anchor)).toBeLessThan(0.1);
    p.move({ ...at, pinch: 0.3 }, { cx: cxAt(0.7), cy: cyAt(0.1), pinch: 0.3 }, 0.3);
    expect(g.target.x - g.anchor.x).toBeGreaterThan(0.2);
    expect(p.bodyEvents.some((e) => e.type === 'tear')).toBe(false);
  });
});

describe('pet mode', () => {
  it('an open hand held still calls the body over, and it follows the palm', () => {
    const p = playground();
    const at = { cx: cxAt(1.8), cy: cyAt(0.6) };
    p.hold(at, 0.4);
    expect(p.events.some((e) => e.type === 'pet')).toBe(false);
    p.hold(at, 1.6);
    expect(p.events).toContainEqual(expect.objectContaining({ type: 'pet', on: true }));
    expect(p.body.center.x).toBeGreaterThan(1.2);
    expect(p.body.center.y).toBeGreaterThan(0.3);
    // Carry it slowly to the other side.
    p.move(at, { cx: cxAt(-1.6), cy: cyAt(0.2) }, 2.5);
    p.hold({ cx: cxAt(-1.6), cy: cyAt(0.2) }, 1.2);
    expect(p.body.center.x).toBeLessThan(-0.9);
    expect(p.events.filter((e) => e.type === 'pet' && !e.on)).toHaveLength(0);
  });

  it('a hand that keeps moving never pets', () => {
    const p = playground();
    for (let i = 0; i < 4; i++) {
      p.move({ cx: cxAt(-1.5) }, { cx: cxAt(1.5) }, 0.5);
      p.move({ cx: cxAt(1.5) }, { cx: cxAt(-1.5) }, 0.5);
    }
    expect(p.events.some((e) => e.type === 'pet')).toBe(false);
  });

  it('closing into a fist lets go, and bursts it', () => {
    const p = playground();
    const at = { cx: cxAt(1.5), cy: cyAt(0) };
    p.hold(at, 1.5);
    expect(p.engine.state.pet).toBeGreaterThan(0.5);
    p.hold({ ...at, fist: true }, 0.3);
    expect(p.events).toContainEqual(expect.objectContaining({ type: 'pet', on: false }));
    expect(p.events.some((e) => e.type === 'blob-burst')).toBe(true);
    p.hold({ ...at, fist: true }, 1.5);
    expect(p.engine.state.pet).toBeLessThan(0.2);
  });
});

describe('poking', () => {
  it('a fingertip moving into the body pokes it: a ripple and a push', () => {
    const p = playground();
    // Index fingertip (1.2 hand sizes above the palm in the image) slides in from the right.
    const from = { cx: cxAt(3.0), cy: cyAt(-0.9) };
    const to = { cx: cxAt(0.2), cy: cyAt(-0.9) };
    p.hold(from, 0.2);
    const zBefore = Math.min(...p.body.lobes.map((l) => l.pos.z));
    p.move(from, to, 0.4);
    p.hold(to, 0.2);
    expect(p.bodyEvents.some((e) => e.type === 'poke')).toBe(true);
    expect(p.events.some((e) => e.type === 'poke')).toBe(true);
    expect(p.engine.state.shockwaves.some((w) => w.amplitude > 0)).toBe(true);
    // Pressed back into the screen under the finger.
    expect(Math.min(...p.body.lobes.map((l) => l.pos.z))).toBeLessThan(zBefore - 0.05);
  });

  it('a pinching hand does not poke', () => {
    const p = playground();
    const from = { cx: cxAt(3.0), cy: cyAt(-0.9), pinch: 0.3 };
    p.hold(from, 0.3);
    p.move(from, { cx: cxAt(0.2), cy: cyAt(-0.9), pinch: 0.3 }, 0.4);
    expect(p.bodyEvents.some((e) => e.type === 'poke')).toBe(false);
  });
});
