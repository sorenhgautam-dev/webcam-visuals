import { BackSide, Matrix3, Mesh, MeshBasicNodeMaterial, SphereGeometry, Vector3, Vector4, type Texture } from 'three/webgpu';
import {
  Break,
  Discard,
  Fn,
  If,
  Loop,
  abs,
  cameraFar,
  cameraNear,
  cameraPosition,
  cameraViewMatrix,
  clamp,
  cos,
  dot,
  exp,
  float,
  length,
  max,
  min,
  mix,
  normalize,
  pmremTexture,
  positionWorld,
  pow,
  reflect,
  sin,
  smoothstep,
  sqrt,
  uniform,
  uniformArray,
  vec3,
  vec4,
  viewZToPerspectiveDepth,
} from 'three/tsl';
import type Node from 'three/src/nodes/core/Node.js';
import { BLEND_MERGED, CAPSULE_COUNT, CULL_COUNT, LOBE_COUNT } from '../simulation/BodySim';
import { SHOCKWAVE_COUNT } from '../interaction/InteractionEngine';

// The organism is a signed distance field raymarched per pixel: smooth-min
// blended lobe spheres and tapered tendril capsules from the CPU body
// simulation, plus analytic surface displacement (breathing ripples,
// shockwave rings, the gaze formation and the disintegration carve). Shading
// is image-based chrome: Fresnel-weighted reflections from a prefiltered
// (PMREM) procedural studio environment, rotated by the head pose.
//
// The SDF is expanded inline rather than as a TSL layout function, because
// layout functions are cached across shaders and must not read uniforms.

type F = Node<'float'>;
type V3 = Node<'vec3'>;

/** Bounding sphere radius of the settled organism; it grows while droplets are out. */
const BOUND_RADIUS = 3.2;

const smin = (a: F, b: F, k: F | number): F => {
  const kk = typeof k === 'number' ? float(k) : k;
  const h = max(kk.sub(abs(a.sub(b))), 0).div(kk);
  return min(a, b).sub(h.mul(h).mul(kk).mul(0.25));
};

/** Fingertip dents in the surface: one per hand's index finger. */
export const DENT_COUNT = 2;

export interface OrganismUniforms {
  lobes: Vector4[];
  /** Per lobe, x = smooth-min blend radius: wide when attached, narrow for a droplet. */
  lobeBlend: Vector4[];
  /** Spheres (xyz, radius) per lobe and per tendril that contain every surface; rays that miss them all are skipped. */
  cull: Vector4[];
  capA: Vector4[];
  capB: Vector4[];
  shocks: Vector4[];
  shockAges: Vector4[];
  center: { value: Vector3 };
  time: { value: number };
  energy: { value: number };
  intensity: { value: number };
  dissolve: { value: number };
  gazeHold: { value: number };
  gazePoint: { value: Vector3 };
  /** Index fingertips (x, y, unused, depth 0..1) pressing a dimple into the front of the surface. */
  dents: Vector4[];
  mood: { value: number };
  f0: { value: Vector3 };
  roughness: { value: number };
  iridescence: { value: number };
  darkness: { value: number };
  envRotation: { value: Matrix3 };
  steps: { value: number };
}

export function createOrganism(studio: Texture, nocturne: Texture): { mesh: Mesh; u: OrganismUniforms } {
  const lobes = Array.from({ length: LOBE_COUNT }, () => new Vector4(0, 0, 0, 0.5));
  const lobeBlend = Array.from({ length: LOBE_COUNT }, () => new Vector4(BLEND_MERGED, 0, 0, 0));
  // Until the first update, one sphere at the origin as large as the old fixed bound.
  const cull = Array.from({ length: CULL_COUNT }, () => new Vector4(0, 0, 0, BOUND_RADIUS));
  const capA = Array.from({ length: CAPSULE_COUNT }, () => new Vector4(0, 0, 0, 0.01));
  const capB = Array.from({ length: CAPSULE_COUNT }, () => new Vector4(0, 0, 0, 0.01));
  const shocks = Array.from({ length: SHOCKWAVE_COUNT }, () => new Vector4(0, 0, 0, 0));
  const shockAges = Array.from({ length: SHOCKWAVE_COUNT }, () => new Vector4(100, 0, 0, 0));

  const uLobes = uniformArray(lobes, 'vec4' as const);
  const uLobeBlend = uniformArray(lobeBlend, 'vec4' as const);
  const uCull = uniformArray(cull, 'vec4' as const);
  const uCapA = uniformArray(capA, 'vec4' as const);
  const uCapB = uniformArray(capB, 'vec4' as const);
  const uShocks = uniformArray(shocks, 'vec4' as const);
  const uShockAges = uniformArray(shockAges, 'vec4' as const);
  const uCenter = uniform(new Vector3());
  const uTime = uniform(0);
  const uEnergy = uniform(0);
  const uIntensity = uniform(0.5);
  const uDissolve = uniform(1);
  const uGazeHold = uniform(0);
  const uGazePoint = uniform(new Vector3(0, 0, 1));
  const dents = Array.from({ length: DENT_COUNT }, () => new Vector4(0, 0, 0, 0));
  const uDents = uniformArray(dents, 'vec4' as const);
  const uMood = uniform(0);
  const uF0 = uniform(new Vector3(0.97, 0.96, 0.94));
  const uRough = uniform(0.04);
  const uIrid = uniform(0);
  const uDark = uniform(0);
  const uEnvRot = uniform(new Matrix3());
  const uSteps = uniform(72, 'int');
  const uTetra = uniformArray(
    [new Vector4(1, -1, -1, 0), new Vector4(-1, -1, 1, 0), new Vector4(-1, 1, -1, 0), new Vector4(1, 1, 1, 0)],
    'vec4' as const,
  );

  const sdf = (pIn: V3): F => {
    // Snapshot the argument: an inline expression that refers to an outer loop
    // index would otherwise be re-evaluated inside the loops below, where the
    // generated code shadows that index.
    const p = pIn.toVar();
    const d = float(1e5).toVar();
    Loop(LOBE_COUNT, ({ i }) => {
      const L = uLobes.element(i);
      d.assign(smin(d, length(p.sub(L.xyz)).sub(L.w), uLobeBlend.element(i).x));
    });
    Loop(CAPSULE_COUNT, ({ i }) => {
      const a = uCapA.element(i);
      const b = uCapB.element(i);
      const pa = p.sub(a.xyz);
      const ba = b.xyz.sub(a.xyz);
      const h = clamp(dot(pa, ba).div(max(dot(ba, ba), 1e-5)), 0, 1);
      d.assign(smin(d, length(pa.sub(ba.mul(h))).sub(mix(a.w, b.w, h)), 0.24));
    });

    // Slow breathing ripples, faster and deeper with energy (jaw) and intensity (brows).
    const t = uTime;
    const amp = float(0.03).add(uEnergy.mul(0.06).mul(uIntensity.add(0.5)));
    const fq = float(3.1).add(uEnergy.mul(2.2));
    const disp = sin(p.x.mul(fq).add(t.mul(1.3)))
      .mul(sin(p.y.mul(fq.mul(1.13)).sub(t.mul(1.05))))
      .mul(sin(p.z.mul(fq.mul(0.91)).add(t.mul(0.87))))
      .mul(amp)
      .toVar();

    // Shockwave rings travelling over the surface.
    Loop(SHOCKWAVE_COUNT, ({ i }) => {
      const s = uShocks.element(i);
      const age = uShockAges.element(i).x;
      If(abs(s.w).greaterThan(0.001).and(age.lessThan(2.6)), () => {
        const x = length(p.sub(s.xyz)).sub(age.mul(3.0));
        disp.addAssign(s.w.mul(0.1).mul(exp(x.mul(x).mul(-7))).mul(cos(x.mul(13))).mul(exp(age.mul(-1.3))));
      });
    });

    // Gaze formation: fine crystalline spikes rise where the gaze is held.
    const g = length(p.sub(uGazePoint));
    const spikes = pow(abs(sin(p.x.mul(15)).mul(sin(p.y.mul(15.7))).mul(sin(p.z.mul(14.3)))), 0.6);
    disp.addAssign(uGazeHold.mul(0.13).mul(exp(g.mul(g).mul(-2.4))).mul(spikes));

    // Fingertip dents. Hand depth is too rough to place them in 3D, so they
    // press in wherever a fingertip covers the front of the surface.
    Loop(DENT_COUNT, ({ i }) => {
      const f = uDents.element(i);
      If(f.w.greaterThan(0.001), () => {
        const q = p.xy.sub(f.xy);
        const front = smoothstep(-0.1, 0.35, p.z.sub(uCenter.z));
        disp.subAssign(f.w.mul(0.15).mul(exp(dot(q, q).mul(-28))).mul(front));
      });
    });

    const dd = d.sub(disp).toVar();

    // Disintegration: carve growing holes until only flecks remain.
    // Gated so the settled organism (dissolve approaching 0) carries no carve
    // at all; a smooth max keeps the hole rims rounded instead of creased.
    const carveOn = smoothstep(0.04, 0.25, uDissolve);
    If(carveOn.greaterThan(0.0), () => {
      const n = sin(p.x.mul(6.1).add(t.mul(0.4)))
        .mul(sin(p.y.mul(5.7).sub(t.mul(0.33))))
        .mul(sin(p.z.mul(6.3).add(t.mul(0.21))))
        .mul(0.5)
        .add(0.5);
      const carve = uDissolve.mul(1.05).sub(n).mul(0.4);
      dd.assign(smin(dd.negate(), carve.negate(), 0.08).negate().mul(carveOn).add(dd.mul(float(1).sub(carveOn))).add(uDissolve.mul(0.2)));
    });
    return dd.mul(0.8);
  };

  const shade = Fn(() => {
    const ro = cameraPosition;
    const rd = normalize(positionWorld.sub(cameraPosition)).toVar();

    // Intersect the per-lobe cull spheres analytically: a ray that misses
    // them all is discarded at once, and the rest march only the span they cover.
    const t = float(1e9).toVar();
    const tFar = float(-1).toVar();
    Loop(CULL_COUNT, ({ i }) => {
      const S = uCull.element(i);
      const oc = ro.sub(S.xyz);
      const b = dot(oc, rd);
      const disc = b.mul(b).sub(dot(oc, oc).sub(S.w.mul(S.w)));
      If(disc.greaterThan(0), () => {
        const sq = sqrt(disc);
        const far = b.negate().add(sq);
        If(far.greaterThan(0), () => {
          t.assign(min(t, max(b.negate().sub(sq), 0)));
          tFar.assign(max(tFar, far));
        });
      });
    });
    If(tFar.lessThan(0), () => {
      Discard();
    });
    const hit = float(0).toVar();
    Loop({ start: 0, end: uSteps, type: 'int' }, () => {
      const d = sdf(ro.add(rd.mul(t)));
      If(d.lessThan(t.mul(0.0012)), () => {
        hit.assign(1);
        Break();
      });
      t.addAssign(d);
      If(t.greaterThan(tFar), () => {
        Break();
      });
    });
    If(hit.lessThan(0.5), () => {
      Discard();
    });
    return vec4(ro.add(rd.mul(t)), t);
  });

  // Built once per fragment: the depth output is set up first and the color
  // output reuses the same call node.
  const hitInfo = shade();
  const hitPos = hitInfo.xyz;

  const color = Fn(() => {
    // Tetrahedral central differences: four SDF taps inside one loop body.
    const n = vec3(0).toVar();
    Loop(4, ({ i }) => {
      const k = uTetra.element(i).xyz.toVar();
      n.addAssign(k.mul(sdf(hitPos.add(k.mul(0.0022)))));
    });
    const N = normalize(n).toVar();
    const V = normalize(cameraPosition.sub(hitPos));
    const R = reflect(V.negate(), N);
    const NdV = clamp(dot(N, V), 0, 1);
    // One extra tap along the normal for cheap ambient occlusion in the folds.
    const ao = clamp(sdf(hitPos.add(N.mul(0.22))).div(0.22).mul(0.6).add(0.4), 0, 1);
    const Rr = uEnvRot.mul(R);
    const rough = clamp(uRough.add(uDissolve.mul(0.15)), 0.0, 1.0);
    const env = mix(pmremTexture(studio, Rr, rough), pmremTexture(nocturne, Rr, rough), uMood).rgb;

    const fres = pow(float(1).sub(NdV), 5);
    const F0 = uF0;
    const Fs = F0.add(vec3(1).sub(F0).mul(fres)).toVar();
    // Thin-film tint for the iridescent preset.
    const film = cos(vec3(0, 2.09, 4.19).add(NdV.mul(9.0)).add(hitPos.y.mul(0.9)).add(uTime.mul(0.15))).mul(0.5).add(0.5);
    Fs.assign(mix(Fs, Fs.mul(film).mul(1.7), uIrid));

    const col = env.mul(Fs).mul(float(1).sub(uDark.mul(0.75))).mul(ao).toVar();
    // Rim tint: warm in the studio, cold at night; brows lift it.
    const rimTint = mix(vec3(1.0, 0.69, 0.54), vec3(0.44, 0.61, 1.0), uMood);
    col.addAssign(rimTint.mul(pow(float(1).sub(NdV), 3.5)).mul(0.12).mul(uIntensity.add(0.4)));

    // Shockwave fronts leave a faint bright seam.
    const glow = float(0).toVar();
    Loop(SHOCKWAVE_COUNT, ({ i }) => {
      const s = uShocks.element(i);
      const age = uShockAges.element(i).x;
      const x = length(hitPos.sub(s.xyz)).sub(age.mul(3.0));
      glow.addAssign(abs(s.w).mul(exp(x.mul(x).mul(-30))).mul(exp(age.mul(-2.2))));
    });
    col.addAssign(vec3(0.85, 0.92, 1.0).mul(glow).mul(0.5));
    return col;
  });

  const material = new MeshBasicNodeMaterial({ side: BackSide, depthWrite: true, depthTest: true });
  material.colorNode = color();
  const viewZ = cameraViewMatrix.mul(vec4(hitPos, 1)).z;
  material.depthNode = viewZToPerspectiveDepth(viewZ, cameraNear, cameraFar);

  // A unit sphere, scaled to the current bound each frame.
  const mesh = new Mesh(new SphereGeometry(1, 48, 24), material);
  mesh.scale.setScalar(BOUND_RADIUS);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;

  return {
    mesh,
    u: {
      lobes,
      lobeBlend,
      cull,
      capA,
      capB,
      shocks,
      shockAges,
      center: uCenter,
      time: uTime,
      energy: uEnergy,
      intensity: uIntensity,
      dissolve: uDissolve,
      gazeHold: uGazeHold,
      gazePoint: uGazePoint,
      dents,
      mood: uMood,
      f0: uF0,
      roughness: uRough,
      iridescence: uIrid,
      darkness: uDark,
      envRotation: uEnvRot,
      steps: uSteps,
    },
  };
}

export { BOUND_RADIUS };
