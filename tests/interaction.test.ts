import { describe, expect, it } from 'vitest';
import { config } from '../src/app/config';
import { FaceTracker, type FaceEvent } from '../src/input/face';
import { GazeEstimator } from '../src/input/gaze';
import { HandSlot, type HandEvent } from '../src/input/hands';
import type { PointerSignal, PointerState } from '../src/input/pointer';
import { TwoHandTracker, type TwoHandEvent } from '../src/input/twoHands';
import { GRAB_SLOTS, InteractionEngine, type EngineInputs } from '../src/interaction/InteractionEngine';
import { MATERIAL_PRESETS, MaterialController } from '../src/rendering/materials';
import { BodySim } from '../src/simulation/BodySim';
import { VIEW, makeHand } from './helpers';

function inputs(over: Partial<EngineInputs> = {}): EngineInputs {
  const pointer: PointerState = { active: false, u: 0.5, v: 0.5, down: false, expansion: 0, lastMove: -Infinity };
  return {
    left: new HandSlot('left').state,
    right: new HandSlot('right').state,
    two: new TwoHandTracker().state,
    face: new FaceTracker().state,
    gaze: new GazeEstimator().state,
    pointer,
    pointerEnabled: false,
    view: VIEW,
    handEvents: [] as HandEvent[],
    twoEvents: [] as TwoHandEvent[],
    faceEvents: [] as FaceEvent[],
    pointerSignals: [] as PointerSignal[],
    ...over,
  };
}

describe('InteractionEngine', () => {
  it('starts a grab on pinch and releases it when the hand is lost', () => {
    const engine = new InteractionEngine();
    const slot = new HandSlot('left');
    slot.ingest(makeHand({ cx: 0.6 }), 0, 1, VIEW, []);
    engine.update(1 / 60, 0, inputs({ left: slot.state, handEvents: [{ type: 'pinch-start', side: 'left', fast: false, strength: 0.5 }] }));
    const grab = engine.state.grabs[GRAB_SLOTS.left]!;
    expect(grab.active).toBe(true);
    expect(engine.events.some((e) => e.type === 'pinch')).toBe(true);
    engine.update(1 / 60, 16, inputs({ left: slot.state, handEvents: [{ type: 'lost', side: 'left' }] }));
    expect(grab.active).toBe(false);
    expect(engine.events).toContainEqual({ type: 'release', side: 'left' });
  });

  it('turns a blink into a shockwave and a double blink into the next material', () => {
    const engine = new InteractionEngine();
    engine.update(1 / 60, 0, inputs({ faceEvents: [{ type: 'blink', durationMs: 150 }] }));
    expect(engine.state.shockwaves.some((w) => w.amplitude > 0)).toBe(true);
    const before = engine.materials.index;
    engine.update(1 / 60, 16, inputs({ faceEvents: [{ type: 'double-blink' }] }));
    expect(engine.materials.index).toBe((before + 1) % MATERIAL_PRESETS.length);
  });

  it('disintegrates on blink plus burst and reconstructs on a clap', () => {
    const engine = new InteractionEngine();
    engine.awaken();
    for (let i = 0; i < 600; i++) engine.update(1 / 60, i * 16, inputs());
    expect(engine.state.dissolve).toBeLessThan(0.01);
    engine.update(1 / 60, 10000, inputs({ faceEvents: [{ type: 'blink', durationMs: 150 }] }));
    engine.update(1 / 60, 10200, inputs({ twoEvents: [{ type: 'burst', strength: 0.8 }] }));
    expect(engine.disintegrated).toBe(true);
    expect(engine.events).toContainEqual({ type: 'disintegrate' });
    for (let i = 0; i < 60; i++) engine.update(1 / 60, 10200 + i * 16, inputs());
    expect(engine.state.dissolve).toBeGreaterThan(0.9);
    const clap = { type: 'clap' as const, strength: 0.8, position: engine.state.gazePoint.clone() };
    engine.update(1 / 60, 12000, inputs({ twoEvents: [clap] }));
    expect(engine.disintegrated).toBe(false);
    expect(engine.events).toContainEqual({ type: 'reconstruct' });
  });

  it('uses a ring buffer of shockwaves', () => {
    const engine = new InteractionEngine();
    for (let i = 0; i < 6; i++) engine.triggerShockwave();
    expect(engine.state.shockwaves).toHaveLength(4);
    expect(engine.state.shockwaves.every((w) => w.amplitude !== 0)).toBe(true);
  });

  it('ignores pointer grabs when the pointer is disabled', () => {
    const engine = new InteractionEngine();
    engine.update(1 / 60, 0, inputs({ pointerSignals: [{ type: 'grab-start' }] }));
    expect(engine.state.grabs[GRAB_SLOTS.pointer]!.active).toBe(false);
    const pressed: PointerState = { active: true, u: 0.6, v: 0.5, down: true, expansion: 0, lastMove: 0 };
    engine.update(1 / 60, 16, inputs({ pointer: pressed, pointerEnabled: true, pointerSignals: [{ type: 'grab-start' }] }));
    expect(engine.state.grabs[GRAB_SLOTS.pointer]!.active).toBe(true);
  });
});

describe('MaterialController', () => {
  it('blends to the next preset and settles', () => {
    const m = new MaterialController();
    m.next();
    expect(m.transition).toBe(0);
    for (let i = 0; i < 120; i++) m.update(1 / 60);
    expect(m.transition).toBe(1);
    expect(m.current.roughness).toBeCloseTo(MATERIAL_PRESETS[1]!.roughness, 6);
    m.goTo(-1);
    expect(m.index).toBe(MATERIAL_PRESETS.length - 1);
  });
});

describe('BodySim', () => {
  it('stays finite and bounded under sustained, chaotic input', () => {
    const engine = new InteractionEngine();
    const body = new BodySim();
    engine.awaken();
    let seed = 3;
    const rand = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    for (let i = 0; i < 1200; i++) {
      const s = engine.state;
      s.attractors.forEach((a) => {
        a.pos.set(rand() * 4, rand() * 3, rand());
        a.strength = rand();
        a.swirl = rand();
      });
      if (i % 90 === 0) engine.triggerShockwave();
      if (i % 50 === 0) s.impulses.push({ pos: s.gazePoint.clone(), dir: s.gazePoint.clone().set(rand(), rand(), rand()).normalize(), strength: 3, radius: 1 });
      s.expansion = rand();
      s.twist = rand() * 2.5;
      body.step(rand() > 0.9 ? 0.1 : 1 / 60, s);
    }
    for (const l of body.lobes) expect(Number.isFinite(l.pos.x + l.pos.y + l.pos.z)).toBe(true);
    expect(body.extent()).toBeLessThan(8);
  });

  it('stretches the grabbed region toward a target short of the tear distance', () => {
    const engine = new InteractionEngine();
    const body = new BodySim();
    for (let i = 0; i < 120; i++) body.step(1 / 60, engine.state);
    const g = engine.state.grabs[0]!;
    g.active = true;
    g.id = 1;
    g.anchor.set(0.9, 0, 0);
    g.target.set(0.9 + config.body.tearDistance * 0.75, 0, 0);
    g.strength = 1;
    const before = Math.max(...body.lobes.map((l) => l.pos.x));
    for (let i = 0; i < 60; i++) body.step(1 / 60, engine.state);
    const after = Math.max(...body.lobes.map((l) => l.pos.x));
    expect(after).toBeGreaterThan(before + 0.3);
    expect(body.lobes.some((l) => l.detached)).toBe(false);
  });
});
