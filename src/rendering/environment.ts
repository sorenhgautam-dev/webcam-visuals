import {
  BackSide,
  Color,
  DoubleSide,
  Mesh,
  MeshBasicNodeMaterial,
  PlaneGeometry,
  PMREMGenerator,
  Scene,
  SphereGeometry,
  TorusGeometry,
  type Texture,
  type WebGPURenderer,
} from 'three/webgpu';
import { abs, color, mix, normalize, positionLocal, pow, sin, smoothstep, vec3 } from 'three/tsl';

// Procedural studio environments, rendered once into prefiltered (PMREM)
// cube-UV maps. Chrome is only as good as what it reflects, so the studio has
// big soft key boxes, thin strip lights for crisp highlight lines, a ring for
// the signature circular glint, and a dark floor so the silhouette reads.
// No image files: everything is generated here.

interface Light {
  w: number;
  h: number;
  pos: [number, number, number];
  color: string;
  intensity: number;
}

function sky(top: string, horizon: string, bottom: string, bands: number): Mesh {
  const mat = new MeshBasicNodeMaterial({ side: BackSide, depthWrite: false });
  const dir = normalize(positionLocal);
  const y = dir.y;
  const upper = mix(color(horizon), color(top), smoothstep(0.0, 0.85, y));
  const lower = mix(color(horizon), color(bottom), smoothstep(0.0, 0.35, y.negate()));
  const base = y.greaterThan(0).select(upper, lower);
  // Faint horizontal banding gives long reflections some structure.
  const band = pow(abs(sin(y.mul(18))), 24).mul(bands);
  mat.colorNode = base.add(vec3(band));
  return new Mesh(new SphereGeometry(40, 48, 24), mat);
}

function softbox(l: Light): Mesh {
  const mat = new MeshBasicNodeMaterial({ side: DoubleSide, depthWrite: false });
  mat.colorNode = color(new Color(l.color).multiplyScalar(l.intensity));
  const mesh = new Mesh(new PlaneGeometry(l.w, l.h), mat);
  mesh.position.set(...l.pos);
  mesh.lookAt(0, 0, 0);
  return mesh;
}

function ring(radius: number, tube: number, pos: [number, number, number], c: string, intensity: number): Mesh {
  const mat = new MeshBasicNodeMaterial({ side: DoubleSide, depthWrite: false });
  mat.colorNode = color(new Color(c).multiplyScalar(intensity));
  const mesh = new Mesh(new TorusGeometry(radius, tube, 12, 96), mat);
  mesh.position.set(...pos);
  mesh.lookAt(0, 0, 0);
  return mesh;
}

function studioScene(): Scene {
  const scene = new Scene();
  scene.add(sky('#2a3140', '#0e121a', '#030405', 0.05));
  const lights: Light[] = [
    { w: 9, h: 5, pos: [-4, 9, 5], color: '#f2f5ff', intensity: 5.5 }, // overhead key
    { w: 1.2, h: 12, pos: [-11, 1, -1], color: '#e8edf7', intensity: 7 }, // left strip
    { w: 1.2, h: 12, pos: [11, 1, 2], color: '#e8edf7', intensity: 6 }, // right strip
    { w: 0.6, h: 10, pos: [7, 0, -10], color: '#ffb08a', intensity: 6 }, // warm back strip
    { w: 0.6, h: 10, pos: [-7, 0, -10], color: '#6f9bff', intensity: 4.5 }, // cold back strip
    { w: 16, h: 1.4, pos: [0, -3, 12], color: '#c9d3e6', intensity: 1.6 }, // front fill line
    { w: 6, h: 3, pos: [6, 6, 9], color: '#ffffff', intensity: 3.5 }, // front-right box
  ];
  for (const l of lights) scene.add(softbox(l));
  scene.add(ring(2.2, 0.08, [0, 3, 13], '#ffffff', 9));
  // Dark floor with a slightly lighter bounce plane under it.
  const floor = new MeshBasicNodeMaterial({ side: DoubleSide, depthWrite: false });
  floor.colorNode = vec3(0.012, 0.014, 0.018);
  const floorMesh = new Mesh(new PlaneGeometry(80, 80), floor);
  floorMesh.position.set(0, -9, 0);
  floorMesh.rotation.x = Math.PI / 2;
  scene.add(floorMesh);
  return scene;
}

function nocturneScene(): Scene {
  const scene = new Scene();
  scene.add(sky('#0b1020', '#05070b', '#010102', 0.03));
  const lights: Light[] = [
    { w: 0.4, h: 14, pos: [-10, 2, -4], color: '#6f9bff', intensity: 9 }, // cold rim
    { w: 0.25, h: 8, pos: [9, -1, -6], color: '#ffb08a', intensity: 5 }, // ember line
    { w: 12, h: 0.3, pos: [0, 9, 3], color: '#aab8ff', intensity: 3 }, // thin top line
    { w: 3, h: 2, pos: [3, 2, 12], color: '#8fa6d8', intensity: 0.9 }, // faint front fill
  ];
  for (const l of lights) scene.add(softbox(l));
  scene.add(ring(1.6, 0.04, [-2, 2, 13], '#9fb6ff', 6));
  const floor = new MeshBasicNodeMaterial({ side: DoubleSide, depthWrite: false });
  floor.colorNode = vec3(0.004, 0.005, 0.007);
  const floorMesh = new Mesh(new PlaneGeometry(80, 80), floor);
  floorMesh.position.set(0, -9, 0);
  floorMesh.rotation.x = Math.PI / 2;
  scene.add(floorMesh);
  return scene;
}

export interface Environments {
  studio: Texture;
  nocturne: Texture;
  dispose(): void;
}

/** Bakes both environments. Requires an initialized renderer. */
export function bakeEnvironments(renderer: WebGPURenderer): Environments {
  const pmrem = new PMREMGenerator(renderer);
  const a = pmrem.fromScene(studioScene(), 0.0, 0.1, 100);
  const b = pmrem.fromScene(nocturneScene(), 0.0, 0.1, 100);
  pmrem.dispose();
  return {
    studio: a.texture,
    nocturne: b.texture,
    dispose: () => {
      a.dispose();
      b.dispose();
    },
  };
}
