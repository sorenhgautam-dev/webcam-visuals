import { AdditiveBlending, Sprite, SpriteNodeMaterial, Vector3, Vector4, type Texture, type WebGPURenderer } from 'three/webgpu';
import {
  Fn,
  If,
  Loop,
  cos,
  dot,
  exp,
  float,
  hash,
  instanceIndex,
  instancedArray,
  length,
  mix,
  normalize,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  uniformArray,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type Node from 'three/src/nodes/core/Node.js';
import type ComputeNode from 'three/src/nodes/gpgpu/ComputeNode.js';
import { config } from '../app/config';
import { ATTRACTOR_COUNT, SHOCKWAVE_COUNT, type InteractionState } from '../interaction/InteractionEngine';

// GPU particles: chrome dust orbiting the organism. Positions and velocities
// live in storage buffers updated by a compute pass each frame (on the WebGL2
// fallback three.js runs the same compute through transform feedback). Forces:
// a spring toward an orbiting home shell, drag toward the fluid velocity,
// the hand/gaze/pointer attractors, shockwave fronts, curl-like turbulence,
// and a radial burst for flicks and disintegration.

const H = config.sim.fluidHalfSize;

export class Particles {
  readonly sprite: Sprite;
  readonly capacity: number;
  private readonly initNode: ComputeNode;
  private readonly updateNode: ComputeNode;
  private readonly attractors = Array.from({ length: ATTRACTOR_COUNT }, () => new Vector4());
  private readonly attractorRadii = Array.from({ length: ATTRACTOR_COUNT }, () => new Vector4(1.6, 0, 0, 0));
  private readonly uDt = uniform(1 / 60);
  private readonly uTime = uniform(0);
  private readonly uCenter = uniform(new Vector3());
  private readonly uExpansion = uniform(0);
  private readonly uDissolve = uniform(1);
  private readonly uIntensity = uniform(0.5);
  private readonly uBurst = uniform(0);
  private readonly uMood = uniform(0);
  private readonly uSize = uniform(1);
  private initialized = false;

  constructor(capacity: number, velocity: Texture, shocks: Vector4[], shockAges: Vector4[]) {
    this.capacity = capacity;
    const positions = instancedArray(capacity, 'vec3');
    const velocities = instancedArray(capacity, 'vec3');
    const uAttr = uniformArray(this.attractors, 'vec4' as const);
    const uAttrR = uniformArray(this.attractorRadii, 'vec4' as const);
    const uShocks = uniformArray(shocks, 'vec4' as const);
    const uShockAges = uniformArray(shockAges, 'vec4' as const);

    const dirOf = (seed: Node<'uint'>): Node<'vec3'> =>
      normalize(vec3(hash(seed).sub(0.5), hash(seed.add(10007)).sub(0.5), hash(seed.add(20011)).sub(0.5)).add(1e-4));

    this.initNode = Fn(() => {
      const i = instanceIndex;
      // Start scattered far out: the awakening pulls them in.
      positions.element(i).assign(dirOf(i).mul(hash(i.add(31)).mul(5).add(4)));
      velocities.element(i).assign(vec3(0));
    })().compute(capacity);

    this.updateNode = Fn(() => {
      const i = instanceIndex;
      const dt = this.uDt;
      const t = this.uTime;
      const pos = positions.element(i).toVar();
      const vel = velocities.element(i).toVar();
      const s1 = hash(i.add(1));
      const s2 = hash(i.add(7919));
      const s3 = hash(i.add(104729));

      // Home: a point on a slowly orbiting shell around the body.
      const d0 = dirOf(i);
      const ang = t.mul(s2.mul(0.22).add(0.06)).add(s1.mul(6.2832));
      const ca = cos(ang);
      const sa = sin(ang);
      const dir = vec3(d0.x.mul(ca).add(d0.z.mul(sa)), d0.y, d0.z.mul(ca).sub(d0.x.mul(sa)));
      const shell = s3.mul(0.9).add(1.2).add(this.uExpansion.mul(0.55)).add(this.uDissolve.mul(s1.mul(2.5).add(1.6)));
      const home = this.uCenter.add(dir.mul(shell));
      const acc = home.sub(pos).mul(float(1.5).mul(float(1).sub(this.uDissolve.mul(0.7)))).toVar();

      // Drag toward the fluid velocity where the particle sits.
      const fuv = pos.xy.div(2 * H).add(0.5);
      const inside = step(0, fuv.x).mul(step(fuv.x, float(1))).mul(step(0, fuv.y)).mul(step(fuv.y, float(1)));
      const fv = texture(velocity, fuv).level(float(0)).xy.mul(2 * H);
      acc.addAssign(vec3(fv.sub(vel.xy).mul(1.8).mul(inside), 0));

      Loop(ATTRACTOR_COUNT, ({ i: k }) => {
        const a = uAttr.element(k);
        const r = uAttrR.element(k).x;
        const d = a.xyz.sub(pos);
        acc.addAssign(normalize(d.add(1e-5)).mul(a.w.mul(7)).mul(exp(dot(d, d).negate().div(r.mul(r)))));
      });

      Loop(SHOCKWAVE_COUNT, ({ i: k }) => {
        const s = uShocks.element(k);
        const age = uShockAges.element(k).x;
        const d = pos.sub(s.xyz);
        const x = length(d).sub(age.mul(3.0));
        acc.addAssign(normalize(d.add(1e-5)).mul(s.w.mul(26).mul(exp(x.mul(x).mul(-5))).mul(exp(age.mul(-1.3)))));
      });

      const turb = vec3(
        sin(pos.y.mul(1.7).add(t.mul(0.7)).add(s1.mul(6))),
        sin(pos.z.mul(1.9).add(t.mul(0.9)).add(s2.mul(6))),
        sin(pos.x.mul(1.5).sub(t.mul(0.6)).add(s3.mul(6))),
      );
      acc.addAssign(turb.mul(this.uIntensity.mul(0.8).add(0.5)));

      vel.addAssign(acc.mul(dt));
      vel.addAssign(normalize(pos.sub(this.uCenter).add(1e-5)).mul(this.uBurst.mul(s1.mul(9).add(5))));
      vel.mulAssign(exp(dt.mul(-1.1)));
      pos.addAssign(vel.mul(dt));
      If(length(pos.sub(this.uCenter)).greaterThan(14), () => {
        pos.assign(home);
        vel.assign(vec3(0));
      });
      positions.element(i).assign(pos);
      velocities.element(i).assign(vel);
    })().compute(capacity);

    const mat = new SpriteNodeMaterial({ transparent: true, depthWrite: false, depthTest: true, blending: AdditiveBlending });
    mat.positionNode = positions.toAttribute();
    const v = velocities.toAttribute();
    const seed = hash(instanceIndex.add(1));
    const speed = length(v);
    const size = seed.mul(0.009).add(0.0035).mul(this.uDissolve.mul(1.4).add(1)).mul(this.uSize);
    mat.scaleNode = vec2(size, size);
    const tint = mix(vec3(1.0, 0.72, 0.56), vec3(0.55, 0.68, 1.0), mix(step(0.5, hash(instanceIndex.add(77))), float(1), this.uMood));
    const base = mix(vec3(0.92, 0.94, 0.98), tint, seed.mul(0.6));
    mat.colorNode = vec4(base.mul(speed.mul(0.22).add(0.42)), 1);
    const r = length(uv().sub(0.5));
    mat.opacityNode = float(1).sub(smoothstep(0.05, 0.5, r)).mul(0.7);

    this.sprite = new Sprite(mat);
    this.sprite.count = capacity;
    this.sprite.frustumCulled = false;
    this.sprite.renderOrder = 2;
  }

  /** How many particles to draw (the simulation always updates all of them). */
  setVisibleCount(n: number): void {
    this.sprite.count = Math.max(0, Math.min(this.capacity, Math.floor(n)));
  }

  update(renderer: WebGPURenderer, dt: number, s: InteractionState, center: Vector3): void {
    if (!this.initialized) {
      void renderer.compute(this.initNode);
      this.initialized = true;
    }
    this.uDt.value = Math.min(dt, 1 / 30);
    this.uTime.value = s.time;
    this.uCenter.value.copy(center);
    this.uExpansion.value = s.expansion;
    this.uDissolve.value = s.dissolve;
    this.uIntensity.value = s.intensity;
    this.uBurst.value = s.burst;
    this.uMood.value = s.mood;
    s.attractors.forEach((a, k) => {
      this.attractors[k]!.set(a.pos.x, a.pos.y, a.pos.z, a.strength);
      this.attractorRadii[k]!.x = a.radius;
    });
    void renderer.compute(this.updateNode);
  }

  dispose(): void {
    this.sprite.material.dispose();
  }
}
