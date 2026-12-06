import {
  ClampToEdgeWrapping,
  HalfFloatType,
  LinearFilter,
  NodeMaterial,
  QuadMesh,
  RenderTarget,
  Vector2,
  Vector4,
  type Texture,
  type WebGPURenderer,
} from 'three/webgpu';
import { Fn, Loop, abs, clamp, dot, exp, float, length, max, mix, normalize, sin, cos, smoothstep, step, texture, uniform, uniformArray, uv, vec2, vec3, vec4 } from 'three/tsl';
import type Node from 'three/src/nodes/core/Node.js';
import { SPLAT_COUNT, type InteractionState } from '../interaction/InteractionEngine';
import { worldToFluidUV } from '../interaction/coords';
import { config } from '../app/config';

// A small stable-fluids solver on the GPU (semi-Lagrangian advection,
// vorticity confinement, Jacobi pressure projection), run as full-screen
// passes into half-float render targets. Velocity is in fluid-uv units per
// second over a square domain that maps to world x, y in [-H, H] on the z = 0
// plane. The particles are advected by it and the backdrop renders its dye.

export interface FluidOptions {
  resolution: number;
  dyeResolution: number;
  jacobiIterations: number;
}

function makeTarget(size: number): RenderTarget {
  const rt = new RenderTarget(size, size, {
    type: HalfFloatType,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    wrapS: ClampToEdgeWrapping,
    wrapT: ClampToEdgeWrapping,
    depthBuffer: false,
    generateMipmaps: false,
  });
  return rt;
}

class Pass {
  readonly quad: QuadMesh;
  private readonly mat: NodeMaterial;
  constructor(node: Node, readonly target: RenderTarget) {
    const mat = new NodeMaterial();
    this.mat = mat;
    mat.fragmentNode = node;
    mat.depthTest = false;
    mat.depthWrite = false;
    this.quad = new QuadMesh(mat);
  }
  run(renderer: WebGPURenderer): void {
    renderer.setRenderTarget(this.target);
    this.quad.render(renderer);
  }
  dispose(): void {
    this.mat.dispose();
  }
}

export class FluidSim {
  readonly velA: RenderTarget;
  private readonly velB: RenderTarget;
  private readonly curlRT: RenderTarget;
  private readonly divRT: RenderTarget;
  private readonly pressA: RenderTarget;
  private readonly pressB: RenderTarget;
  readonly dyeA: RenderTarget;
  private readonly dyeB: RenderTarget;
  private readonly passes: { curl: Pass; advect: Pass; div: Pass; jacobiFirst: Pass; jacobiAB: Pass; jacobiBA: Pass; grad: Pass; dye: Pass; copy: Pass };
  private readonly splatA = Array.from({ length: SPLAT_COUNT }, () => new Vector4());
  private readonly splatB = Array.from({ length: SPLAT_COUNT }, () => new Vector4());
  private readonly uDt = uniform(1 / 60);
  private readonly uTime = uniform(0);
  private readonly uSource = uniform(new Vector2(0.5, 0.5));
  private readonly uSourceAmount = uniform(0.1);
  private readonly uMood = uniform(0);
  jacobiIterations: number;

  constructor(opts: FluidOptions) {
    const N = opts.resolution;
    this.jacobiIterations = opts.jacobiIterations;
    this.velA = makeTarget(N);
    this.velB = makeTarget(N);
    this.curlRT = makeTarget(N);
    this.divRT = makeTarget(N);
    this.pressA = makeTarget(N);
    this.pressB = makeTarget(N);
    this.dyeA = makeTarget(opts.dyeResolution);
    this.dyeB = makeTarget(opts.dyeResolution);

    const h = 1 / N;
    const ox = vec2(h, 0);
    const oy = vec2(0, h);
    const st = uv();
    const sA = uniformArray(this.splatA, 'vec4' as const);
    const sB = uniformArray(this.splatB, 'vec4' as const);
    const dt = this.uDt;
    // Zero velocity at the walls.
    const edge = smoothstep(0, h * 2, st.x)
      .mul(smoothstep(0, h * 2, float(1).sub(st.x)))
      .mul(smoothstep(0, h * 2, st.y))
      .mul(smoothstep(0, h * 2, float(1).sub(st.y)));

    // Curl of the current velocity.
    const vel = (t: Texture, c: Node<'vec2'>): Node<'vec2'> => texture(t, c).xy;
    const curlNode = Fn(() => {
      const vT = this.velA.texture;
      const c = vel(vT, st.add(ox)).y.sub(vel(vT, st.sub(ox)).y).sub(vel(vT, st.add(oy)).x.sub(vel(vT, st.sub(oy)).x)).div(2 * h);
      return vec4(c, 0, 0, 1);
    })();

    // Advect velocity, add vorticity confinement, ambient drift and splats.
    const advectNode = Fn(() => {
      const vT = this.velA.texture;
      const cT = this.curlRT.texture;
      const v0 = vel(vT, st);
      const nv = vel(vT, st.sub(v0.mul(dt))).mul(exp(dt.mul(-0.9))).toVar();
      const cl = texture(cT, st.sub(ox)).x;
      const cr = texture(cT, st.add(ox)).x;
      const cb = texture(cT, st.sub(oy)).x;
      const ct = texture(cT, st.add(oy)).x;
      const cc = texture(cT, st).x;
      const g = vec2(abs(ct).sub(abs(cb)), abs(cr).sub(abs(cl)));
      const force = g.div(length(g).add(1e-5)).mul(cc).mul(vec2(1, -1)).mul(0.012);
      nv.addAssign(force.mul(dt));
      // Ambient drift so the field never goes completely still.
      const tm = this.uTime;
      nv.addAssign(vec2(sin(st.y.mul(6.0).add(tm.mul(0.31))), cos(st.x.mul(5.0).sub(tm.mul(0.27)))).mul(0.012).mul(dt));
      Loop(SPLAT_COUNT, ({ i }) => {
        const a = sA.element(i);
        const b = sB.element(i);
        const d = st.sub(a.xy);
        const w = exp(dot(d, d).negate().div(max(b.y, 1e-5))).mul(b.z);
        const dirMask = step(1e-4, length(a.zw));
        nv.assign(mix(nv, a.zw, w.mul(dirMask).mul(0.85)));
        nv.addAssign(normalize(d.add(1e-6)).mul(b.x).mul(w).mul(0.12));
      });
      return vec4(nv.mul(edge), 0, 1);
    })();

    const divNode = Fn(() => {
      const vT = this.velB.texture;
      const dv = vel(vT, st.add(ox)).x.sub(vel(vT, st.sub(ox)).x).add(vel(vT, st.add(oy)).y.sub(vel(vT, st.sub(oy)).y)).div(2 * h);
      return vec4(dv, 0, 0, 1);
    })();

    const jacobi = (src: Texture, scale: number): Node => {
      const p = (c: Node<'vec2'>): Node<'float'> => texture(src, c).x.mul(scale);
      const div = texture(this.divRT.texture, st).x;
      const pn = p(st.sub(ox)).add(p(st.add(ox))).add(p(st.sub(oy))).add(p(st.add(oy))).sub(div.mul(h * h)).mul(0.25);
      return vec4(pn, 0, 0, 1);
    };

    const gradNode = Fn(() => {
      const pT = this.pressA.texture;
      const p = (c: Node<'vec2'>): Node<'float'> => texture(pT, c).x;
      const g = vec2(p(st.add(ox)).sub(p(st.sub(ox))), p(st.add(oy)).sub(p(st.sub(oy)))).div(2 * h);
      return vec4(vel(this.velB.texture, st).sub(g).mul(edge), 0, 1);
    })();

    const dyeNode = Fn(() => {
      const v0 = vel(this.velA.texture, st);
      const dye = texture(this.dyeA.texture, st.sub(v0.mul(dt))).rgb.mul(exp(dt.mul(-0.7))).toVar();
      const cold = vec3(0.55, 0.66, 0.95);
      const warm = vec3(1.0, 0.72, 0.56);
      Loop(SPLAT_COUNT, ({ i }) => {
        const a = sA.element(i);
        const b = sB.element(i);
        const d = st.sub(a.xy);
        const w = exp(dot(d, d).negate().div(max(b.y, 1e-5))).mul(b.z);
        const amount = length(a.zw).mul(dt).mul(14).add(abs(b.x).mul(0.06)).mul(w);
        dye.addAssign(mix(cold, warm, step(0.0, b.x).mul(step(1e-4, abs(b.x)))).mul(amount));
      });
      // A faint, slow exhalation from the organism keeps the backdrop alive.
      const ds = st.sub(this.uSource);
      const src = exp(dot(ds, ds).negate().div(0.004)).mul(this.uSourceAmount).mul(dt);
      dye.addAssign(mix(vec3(0.5, 0.55, 0.65), vec3(0.35, 0.45, 0.8), this.uMood).mul(src));
      return vec4(clamp(dye, 0, 1.5), 1);
    })();

    const copyNode = vec4(texture(this.dyeB.texture, st).rgb, 1);

    this.passes = {
      curl: new Pass(curlNode, this.curlRT),
      advect: new Pass(advectNode, this.velB),
      div: new Pass(divNode, this.divRT),
      jacobiFirst: new Pass(jacobi(this.pressA.texture, 0.8), this.pressB),
      jacobiAB: new Pass(jacobi(this.pressA.texture, 1), this.pressB),
      jacobiBA: new Pass(jacobi(this.pressB.texture, 1), this.pressA),
      grad: new Pass(gradNode, this.velA),
      dye: new Pass(dyeNode, this.dyeB),
      copy: new Pass(copyNode, this.dyeA),
    };
  }

  get velocityTexture(): Texture {
    return this.velA.texture;
  }

  get dyeTexture(): Texture {
    return this.dyeA.texture;
  }

  step(renderer: WebGPURenderer, dt: number, s: InteractionState, center: { x: number; y: number }): void {
    this.uDt.value = Math.min(dt, 1 / 30);
    this.uTime.value = s.time;
    this.uMood.value = s.mood;
    const src = worldToFluidUV(center.x, center.y, config.sim.fluidHalfSize);
    this.uSource.value.set(src.u, src.v);
    this.uSourceAmount.value = (0.25 + s.energy * 1.2) * (1 - s.dissolve * 0.8);
    for (let i = 0; i < SPLAT_COUNT; i++) {
      const sp = s.splats[i]!;
      const on = i < s.splatCount ? 1 : 0;
      this.splatA[i]!.set(sp.u, sp.v, sp.fx, sp.fy);
      this.splatB[i]!.set(sp.radial, sp.radius, on, 0);
    }
    const prev = renderer.getRenderTarget();
    const P = this.passes;
    P.curl.run(renderer);
    P.advect.run(renderer);
    P.div.run(renderer);
    // Pressure: first iteration decays the previous solution (A -> B), then
    // alternate so an even total count ends in A.
    P.jacobiFirst.run(renderer);
    const n = Math.max(2, this.jacobiIterations - (this.jacobiIterations % 2));
    for (let k = 1; k < n; k++) (k % 2 === 1 ? P.jacobiBA : P.jacobiAB).run(renderer);
    P.grad.run(renderer);
    P.dye.run(renderer);
    P.copy.run(renderer);
    renderer.setRenderTarget(prev);
  }

  dispose(): void {
    Object.values(this.passes).forEach((p) => p.dispose());
    [this.velA, this.velB, this.curlRT, this.divRT, this.pressA, this.pressB, this.dyeA, this.dyeB].forEach((rt) => rt.dispose());
  }
}
