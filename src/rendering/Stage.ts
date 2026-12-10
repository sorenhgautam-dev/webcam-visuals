import {
  ACESFilmicToneMapping,
  Matrix3,
  Matrix4,
  Euler,
  PerspectiveCamera,
  RenderPipeline,
  Scene,
  Vector2,
  WebGPURenderer,
  type Texture,
} from 'three/webgpu';
import { Fn, abs, dot, exp, float, length, max, mix, normalize, pass, pow, screenUV, smoothstep, texture, uniform, vec2, vec3 } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { chromaticAberration } from 'three/addons/tsl/display/ChromaticAberrationNode.js';
import { film } from 'three/addons/tsl/display/FilmNode.js';
import { config } from '../app/config';
import type { InteractionState } from '../interaction/InteractionEngine';
import { viewExtentAt, type ViewExtent } from '../interaction/coords';
import { FluidSim } from '../simulation/FluidSim';
import { Particles } from '../simulation/Particles';
import type { BodySim } from '../simulation/BodySim';
import type { MaterialController } from './materials';
import { bakeEnvironments, type Environments } from './environment';
import { BOUND_RADIUS, createOrganism, type OrganismUniforms } from './organism';
import type { Mesh } from 'three/webgpu';
import type Node from 'three/src/nodes/core/Node.js';

// Owns the renderer and everything drawn: backdrop (fluid dye), the
// raymarched organism, GPU particles and the post chain. WebGPU first; if it
// is missing or fails, three.js runs the same node materials on WebGL2.

export type QualityTier = 'high' | 'medium' | 'low';

export interface QualitySettings {
  steps: number;
  particles: number;
  bloom: boolean;
  maxDpr: number;
}

// maxDpr stays at or below 1 even on Retina screens: a full-screen raymarcher
// at pixel ratio 2 draws 4× the pixels, saturates the GPU and starves hand and
// face tracking (measured on an M1 Pro: tracking fell from ~20 to ~4.5 results/s).
export const QUALITY: Record<QualityTier, QualitySettings> = {
  high: { steps: 80, particles: 1, bloom: true, maxDpr: 1 },
  medium: { steps: 60, particles: 0.6, bloom: true, maxDpr: 0.85 },
  low: { steps: 44, particles: 0.3, bloom: false, maxDpr: 0.7 },
};

export interface StageInfo {
  backend: 'WebGPU' | 'WebGL2';
  adapter: string;
  particles: number;
  fluidResolution: number;
}

export class Stage {
  readonly renderer: WebGPURenderer;
  readonly scene = new Scene();
  readonly camera: PerspectiveCamera;
  info!: StageInfo;
  view: ViewExtent;
  dpr = 1;
  /** Camera distance; grows on portrait screens. */
  distance = config.camera.distance;
  tier: QualityTier = 'high';
  onDeviceLost: ((message: string) => void) | null = null;
  private pipeline!: RenderPipeline;
  private postNodes!: { full: ReturnType<typeof film>; plain: ReturnType<typeof pass> };
  private env!: Environments;
  private organism!: { mesh: Mesh; u: OrganismUniforms };
  fluid!: FluidSim;
  particles!: Particles;
  private readonly uAberration = uniform(0);
  private readonly uView = uniform(new Vector2(1, 1));
  private readonly uMood = uniform(0);
  private readonly uEnergy = uniform(0);
  private readonly envEuler = new Euler(0, 0, 0, 'YXZ');
  private readonly envMat4 = new Matrix4();
  private aberration = 0;

  private constructor(readonly canvas: HTMLCanvasElement, forceWebGL: boolean) {
    this.renderer = new WebGPURenderer({ canvas, antialias: false, alpha: false, forceWebGL, powerPreference: 'high-performance' });
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.setClearColor(0x05070b, 1);
    this.camera = new PerspectiveCamera(config.camera.fov, 1, 0.1, 40);
    this.camera.position.set(0, 0, config.camera.distance);
    this.view = viewExtentAt(config.camera.distance, config.camera.fov, 1);
  }

  static async create(canvas: HTMLCanvasElement, opts: { forceWebGL: boolean; tier: QualityTier }): Promise<Stage> {
    const stage = new Stage(canvas, opts.forceWebGL);
    await stage.renderer.init();
    stage.tier = opts.tier;
    stage.build();
    return stage;
  }

  private build(): void {
    const r = this.renderer;
    const backend = r.backend as unknown as { isWebGPUBackend?: boolean; device?: GPUDevice };
    const isWebGPU = backend.isWebGPUBackend === true;
    const q = QUALITY[this.tier];
    const capacity = isWebGPU ? 16000 : 8000;
    const fluidRes = isWebGPU ? 128 : 96;

    if (isWebGPU && backend.device) {
      void backend.device.lost.then((info) => {
        if (info.reason !== 'destroyed') this.onDeviceLost?.(info.message || 'The GPU device was lost.');
      });
    }

    this.env = bakeEnvironments(r);
    this.organism = createOrganism(this.env.studio, this.env.nocturne);
    this.scene.add(this.organism.mesh);

    this.fluid = new FluidSim({ resolution: fluidRes, dyeResolution: fluidRes * 2, jacobiIterations: isWebGPU ? 20 : 14 });
    this.particles = new Particles(capacity, this.fluid.velocityTexture, this.organism.u.shocks, this.organism.u.shockAges);
    this.particles.setVisibleCount(capacity * q.particles);
    this.scene.add(this.particles.sprite);

    this.scene.backgroundNode = this.backdrop(this.fluid.dyeTexture, fluidRes * 2);

    // Post: bloom on the HDR scene, a touch of chromatic aberration that
    // spikes on shockwaves, and fine film grain. Tone mapping happens after.
    this.pipeline = new RenderPipeline(r);
    const scenePass = pass(this.scene, this.camera);
    const color = scenePass.getTextureNode('output');
    const ca = chromaticAberration(color, this.uAberration, vec2(0.5, 0.5), float(1.1));
    const glow = bloom(color, 0.42, 0.3, 0.9);
    const full = film((ca as unknown as Node<'vec4'>).add(glow), float(0.18));
    this.postNodes = { full, plain: scenePass };
    this.applyQuality(this.tier);

    const info = (backend.device as (GPUDevice & { adapterInfo?: GPUAdapterInfo }) | undefined)?.adapterInfo;
    this.info = {
      backend: isWebGPU ? 'WebGPU' : 'WebGL2',
      adapter: info ? [info.vendor, info.architecture, info.description].filter(Boolean).join(' ') || 'not reported' : isWebGPU ? 'not reported' : 'WebGL2 context',
      particles: capacity,
      fluidResolution: fluidRes,
    };
  }

  /** Screen-space backdrop: the fluid dye as faint liquid smoke over a dark vignette. */
  private backdrop(dye: Texture, dyeRes: number): Node {
    const H = config.sim.fluidHalfSize;
    return Fn(() => {
      const suv = screenUV;
      const world = vec2(suv.x.mul(2).sub(1).mul(this.uView.x), float(1).sub(suv.y.mul(2)).mul(this.uView.y));
      const fuv = world.div(2 * H).add(0.5);
      const edge = smoothstep(0, 0.08, fuv.x).mul(smoothstep(0, 0.08, float(1).sub(fuv.x))).mul(smoothstep(0, 0.08, fuv.y)).mul(smoothstep(0, 0.08, float(1).sub(fuv.y)));
      const e = 1.5 / dyeRes;
      const lum = (c: Node<'vec2'>): Node<'float'> => dot(texture(dye, c).rgb, vec3(0.3, 0.5, 0.2));
      const d = texture(dye, fuv).rgb.mul(edge);
      const gx = lum(fuv.add(vec2(e, 0))).sub(lum(fuv.sub(vec2(e, 0))));
      const gy = lum(fuv.add(vec2(0, e))).sub(lum(fuv.sub(vec2(0, e))));
      const n = normalize(vec3(gx.mul(-6), gy.mul(-6), 1));
      const sheen = pow(max(dot(n, normalize(vec3(-0.45, 0.6, 0.65))), 0), 28).mul(length(d)).mul(edge);

      const centered = suv.sub(0.5).mul(vec2(this.uView.x.div(this.uView.y), 1));
      const vig = smoothstep(0.15, 1.05, length(centered));
      const studio = mix(vec3(0.0075, 0.009, 0.014), vec3(0.0015, 0.002, 0.0035), vig);
      const night = mix(vec3(0.002, 0.003, 0.008), vec3(0.0005, 0.0007, 0.0012), vig);
      const base = mix(studio, night, this.uMood);
      const tint = mix(vec3(0.75, 0.8, 0.95), vec3(0.45, 0.6, 1.0), this.uMood);
      const pulse = exp(abs(this.uEnergy).mul(-1)).oneMinus().mul(0.4).add(1);
      return base.add(d.mul(tint).mul(0.1).mul(pulse)).add(vec3(sheen.mul(0.35)));
    })();
  }

  applyQuality(tier: QualityTier): void {
    this.tier = tier;
    const q = QUALITY[tier];
    this.organism.u.steps.value = q.steps;
    this.particles.setVisibleCount(this.particles.capacity * q.particles);
    this.pipeline.outputNode = q.bloom ? this.postNodes.full : this.postNodes.plain;
    this.pipeline.needsUpdate = true;
  }

  resize(width: number, height: number, dpr: number): void {
    this.dpr = dpr;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
    // Portrait screens: pull the camera back so the organism fits the narrow side.
    this.distance = config.camera.distance * Math.max(1, 0.9 / this.camera.aspect);
    this.view = viewExtentAt(this.distance, config.camera.fov, this.camera.aspect);
    this.uView.value.set(this.view.halfWidth, this.view.halfHeight);
  }

  /** Push the simulation state into GPU uniforms and run the GPU simulations. */
  update(dt: number, s: InteractionState, body: BodySim, materials: MaterialController): void {
    const u = this.organism.u;
    body.writeUniforms(u.lobes, u.capA, u.capB, u.lobeBlend);
    body.writeCullSpheres(u.cull);
    u.center.value.copy(body.center);
    // The proxy sphere that gets rasterized only grows past its settled size
    // while droplets are out; the cull spheres decide which pixels march.
    this.organism.mesh.position.copy(body.center);
    this.organism.mesh.scale.setScalar(Math.max(BOUND_RADIUS, body.boundRadius()));
    s.shockwaves.forEach((w, i) => {
      u.shocks[i]!.set(w.origin.x, w.origin.y, w.origin.z, w.amplitude);
      u.shockAges[i]!.x = s.time - w.start;
    });
    u.time.value = s.time;
    u.energy.value = s.energy;
    u.intensity.value = s.intensity;
    u.dissolve.value = s.dissolve;
    u.gazeHold.value = s.gazeHold;
    u.gazePoint.value.copy(s.gazePoint);
    // Index fingertips: left hand's is poker 1, right hand's poker 6.
    [1, 6].forEach((k, i) => {
      const p = s.pokers[k]!;
      const d = u.dents[i]!;
      d.set(p.x, p.y, 0, p.w > 0 ? Math.min(1, d.w + dt * 6) * Math.min(1, p.w) : Math.max(0, d.w - dt * 4));
    });
    u.mood.value = s.mood;
    const m = materials.current;
    u.f0.value.set(m.f0[0], m.f0[1], m.f0[2]);
    u.roughness.value = m.roughness;
    u.iridescence.value = m.iridescence;
    u.darkness.value = m.darkness;
    this.envEuler.set(s.envPitch, s.envYaw, s.envRoll, 'YXZ');
    this.envMat4.makeRotationFromEuler(this.envEuler);
    (u.envRotation.value as Matrix3).setFromMatrix4(this.envMat4);

    this.uMood.value = s.mood;
    this.uEnergy.value = s.energy;
    // Aberration kicks on shockwaves and decays.
    for (const w of s.shockwaves) {
      const age = s.time - w.start;
      if (age >= 0 && age < dt * 1.5) this.aberration = Math.max(this.aberration, Math.min(1, Math.abs(w.amplitude)));
    }
    this.aberration *= Math.exp(-dt * 4);
    this.uAberration.value = 0.03 + this.aberration * 0.5 + s.dissolve * 0.12;

    this.camera.position.set(s.cameraOffset.x, s.cameraOffset.y, this.distance);
    this.camera.lookAt(0, 0, 0);

    this.fluid.step(this.renderer, dt, s, body.center);
    this.particles.update(this.renderer, dt, s, body.center);
  }

  render(): void {
    this.pipeline.render();
  }

  dispose(): void {
    this.fluid.dispose();
    this.particles.dispose();
    this.env.dispose();
    this.renderer.dispose();
  }
}
