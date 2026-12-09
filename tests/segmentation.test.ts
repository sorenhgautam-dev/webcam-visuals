import { Vector3, Vector4 } from 'three';
import { describe, expect, it } from 'vitest';
import { HandSlot, type HandEvent } from '../src/input/hands';
import { InteractionEngine } from '../src/interaction/InteractionEngine';
import { BodySim, CULL_COUNT, type BodyEvent } from '../src/simulation/BodySim';
import { VIEW, makeHand } from './helpers';

function world(): { body: BodySim; engine: InteractionEngine } {
  const engine = new InteractionEngine();
  engine.state.bounds.set(4.3, 2.5);
  const body = new BodySim();
  for (let i = 0; i < 60; i++) body.step(1 / 60, engine.state);
  return { body, engine };
}

function run(body: BodySim, engine: InteractionEngine, seconds: number, each?: (i: number) => void): BodyEvent[] {
  const events: BodyEvent[] = [];
  for (let i = 0; i < Math.round(seconds * 60); i++) {
    each?.(i);
    body.step(1 / 60, engine.state);
    events.push(...body.events);
  }
  return events;
}

/** Start a grab at the body's right side and pull it `pull` units further right over `seconds`. */
function pullRight(body: BodySim, engine: InteractionEngine, pull: number, seconds: number): BodyEvent[] {
  const g = engine.state.grabs[0]!;
  g.active = true;
  g.id += 1;
  g.anchor.set(0.9, 0, 0);
  g.handStart.set(1.1, 0, 0.3);
  g.hand.copy(g.handStart);
  g.target.copy(g.anchor);
  g.strength = 1;
  const n = Math.round(seconds * 60);
  // As in the engine: the target moves 1.3x as far as the hand.
  return run(body, engine, seconds, (i) => {
    const d = (pull * (i + 1)) / n;
    g.target.set(0.9 + d, 0, 0);
    g.hand.set(1.1 + d / 1.3, 0, 0.3);
  });
}

describe('pinch segmentation', () => {
  it('stretches without tearing for a short pull', () => {
    const { body, engine } = world();
    const events = pullRight(body, engine, 0.5, 0.6);
    expect(events.some((e) => e.type === 'tear')).toBe(false);
    expect(body.lobes.every((l) => !l.detached)).toBe(true);
  });

  it('tears a lobe off a long pull and carries it with the grab', () => {
    const { body, engine } = world();
    const events = pullRight(body, engine, 2.2, 1.0);
    run(body, engine, 0.6);
    expect(events.filter((e) => e.type === 'tear')).toHaveLength(1);
    const torn = body.lobes.filter((l) => l.detached);
    expect(torn).toHaveLength(1);
    expect(torn[0]!.pos.x).toBeGreaterThan(1.9);
    // The rest of the body springs back instead of following.
    const core = body.lobes[0]!;
    expect(core.pos.distanceTo(body.center)).toBeLessThan(0.5);
    expect(body.center.length()).toBeLessThan(0.8);
  });

  it('never tears off the core', () => {
    const { body, engine } = world();
    pullRight(body, engine, 2.2, 1.0);
    expect(body.lobes[0]!.detached).toBe(false);
  });

  it('lets a released droplet drift home and merge back', () => {
    const { body, engine } = world();
    pullRight(body, engine, 2.2, 1.0);
    engine.state.grabs[0]!.active = false;
    const events = run(body, engine, 9);
    expect(events.some((e) => e.type === 'merge')).toBe(true);
    expect(body.lobes.every((l) => !l.detached)).toBe(true);
  });

  it('grabs a loose droplet directly instead of the body', () => {
    const { body, engine } = world();
    pullRight(body, engine, 2.2, 1.0);
    const g = engine.state.grabs[0]!;
    g.active = false;
    run(body, engine, 0.3);
    const drop = body.lobes.find((l) => l.detached)!;
    // Pinch on the droplet and move it up.
    g.active = true;
    g.id += 1;
    g.handStart.copy(drop.pos);
    g.hand.copy(drop.pos);
    g.anchor.copy(drop.pos);
    g.target.copy(drop.pos);
    const start = drop.pos.clone();
    const events = run(body, engine, 0.8, () => {
      g.hand.set(start.x, start.y + 1, start.z);
      g.target.set(start.x, start.y + 1.3, start.z);
    });
    expect(events.some((e) => e.type === 'tear')).toBe(false);
    expect(drop.pos.y).toBeGreaterThan(start.y + 0.7);
  });
});

describe('fist burst', () => {
  it('fires a fist event when an open hand closes quickly, once', () => {
    const slot = new HandSlot('right');
    const out: HandEvent[] = [];
    let t = 0;
    for (let i = 0; i < 12; i++, t += 33) slot.ingest(makeHand(), t, 1, VIEW, out);
    for (let i = 0; i < 20; i++, t += 33) slot.ingest(makeHand({ fist: true }), t, 1, VIEW, out);
    expect(out.filter((e) => e.type === 'fist')).toHaveLength(1);
    expect(out.some((e) => e.type === 'pinch-start')).toBe(false);
  });

  it('does not fire for a hand that was never open', () => {
    const slot = new HandSlot('right');
    const out: HandEvent[] = [];
    for (let i = 0; i < 30; i++) slot.ingest(makeHand({ fist: true }), i * 33, 1, VIEW, out);
    expect(out.some((e) => e.type === 'fist')).toBe(false);
  });

  it('bursts the blob into droplets that fly out and then reassemble', () => {
    const { body, engine } = world();
    const rest = body.lobes.slice(1).reduce((m, l) => m + l.pos.distanceTo(body.center), 0) / 7;
    engine.state.blobBurst = 1;
    body.step(1 / 60, engine.state);
    engine.state.blobBurst = 0;
    run(body, engine, 0.45);
    expect(body.lobes.slice(1).every((l) => l.detached)).toBe(true);
    const spread = body.lobes.slice(1).reduce((m, l) => m + l.pos.distanceTo(body.center), 0) / 7;
    expect(spread).toBeGreaterThan(rest + 0.8);
    const events = run(body, engine, 12);
    expect(events.filter((e) => e.type === 'merge').length).toBeGreaterThanOrEqual(7);
    expect(body.lobes.every((l) => !l.detached)).toBe(true);
    for (const l of body.lobes) {
      expect(Number.isFinite(l.pos.x + l.pos.y + l.pos.z)).toBe(true);
      expect(Math.abs(l.pos.x)).toBeLessThan(4.3);
      expect(Math.abs(l.pos.y)).toBeLessThan(2.5);
    }
  });

  it('turns a fist event into a blob burst in the engine', () => {
    const engine = new InteractionEngine();
    engine.awaken();
    const left = new HandSlot('left').state;
    const right = new HandSlot('right').state;
    const pointer = { active: false, u: 0.5, v: 0.5, down: false, expansion: 0, lastMove: -Infinity };
    engine.update(1 / 60, 0, {
      left,
      right,
      two: { active: false, distance: 0, distanceVelocity: 0, expansion: 0, twist: 0, shear: 0, midpoint: new Vector3() },
      face: { present: false, confidence: 0, yaw: 0, pitch: 0, roll: 0, jaw: 0, brow: 0, smile: 0, closureLeft: 0, closureRight: 0, eyeOpen: 1, lastSeen: -Infinity, features: null, landmarks: null },
      gaze: { valid: false, u: 0.5, v: 0.5, confidence: 0, calibrated: false, holdness: 0, speed: 0 },
      pointer,
      pointerEnabled: false,
      view: VIEW,
      handEvents: [{ type: 'fist', side: 'right', strength: 1 }],
      twoEvents: [],
      faceEvents: [],
      pointerSignals: [],
    });
    expect(engine.state.blobBurst).toBeGreaterThan(0);
    expect(engine.events.some((e) => e.type === 'blob-burst')).toBe(true);
  });
});

describe('render culling', () => {
  /** Every lobe and tendril point, with room for the shader's displacement, sits inside some cull sphere. */
  function expectCovered(body: BodySim): void {
    const spheres = Array.from({ length: CULL_COUNT }, () => new Vector4());
    body.writeCullSpheres(spheres);
    const inside = (p: Vector3, r: number): boolean => spheres.some((s) => p.distanceTo(new Vector3(s.x, s.y, s.z)) + r + 0.35 <= s.w);
    for (const l of body.lobes) expect(inside(l.pos, l.radius)).toBe(true);
    for (const td of body.tendrils) for (const p of td.pts) expect(inside(p, td.r0)).toBe(true);
    // The rasterized proxy contains every cull sphere.
    const bound = body.boundRadius();
    for (const s of spheres) expect(new Vector3(s.x, s.y, s.z).distanceTo(body.center) + s.w).toBeLessThanOrEqual(bound + 1e-6);
  }

  it('covers the body at rest, mid-pull and mid-burst', () => {
    const { body, engine } = world();
    expectCovered(body);
    pullRight(body, engine, 2.2, 1.0);
    expectCovered(body);
    engine.state.grabs[0]!.active = false;
    engine.state.blobBurst = 1;
    body.step(1 / 60, engine.state);
    engine.state.blobBurst = 0;
    for (let i = 0; i < 40; i++) {
      run(body, engine, 0.05);
      expectCovered(body);
    }
  });
});
