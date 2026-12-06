// Material states for the organism. A double blink moves to the next one; the
// shader blends between neighbours over MaterialController.duration seconds.

export interface MaterialPreset {
  name: string;
  /** Reflectance at normal incidence (Schlick F0), linear RGB. */
  f0: [number, number, number];
  roughness: number;
  /** 0..1 thin-film interference tint. */
  iridescence: number;
  /** 0..1 darkens the base reflection for a "black chrome" look. */
  darkness: number;
}

export const MATERIAL_PRESETS: readonly MaterialPreset[] = [
  { name: 'Polished silver', f0: [0.97, 0.96, 0.94], roughness: 0.035, iridescence: 0, darkness: 0 },
  { name: 'Dark liquid chrome', f0: [0.62, 0.66, 0.74], roughness: 0.05, iridescence: 0, darkness: 0.6 },
  { name: 'Iridescent', f0: [0.92, 0.92, 0.96], roughness: 0.04, iridescence: 0.85, darkness: 0.08 },
  { name: 'Warm metal', f0: [1.0, 0.8, 0.62], roughness: 0.07, iridescence: 0, darkness: 0.04 },
];

export interface BlendedMaterial {
  f0: [number, number, number];
  roughness: number;
  iridescence: number;
  darkness: number;
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const smooth = (t: number): number => t * t * (3 - 2 * t);

export class MaterialController {
  readonly duration = 1.4;
  private from = 0;
  private to = 0;
  private progress = 1;
  readonly current: BlendedMaterial = { f0: [0, 0, 0], roughness: 0, iridescence: 0, darkness: 0 };

  constructor() {
    this.write(1);
  }

  get index(): number {
    return this.to;
  }

  get name(): string {
    return MATERIAL_PRESETS[this.to]?.name ?? '';
  }

  /** 0..1 progress of the running transition (1 when settled). */
  get transition(): number {
    return this.progress;
  }

  goTo(index: number): void {
    const n = MATERIAL_PRESETS.length;
    this.from = this.to;
    this.to = ((index % n) + n) % n;
    this.progress = 0;
  }

  next(): void {
    this.goTo(this.to + 1);
  }

  update(dt: number): void {
    if (this.progress < 1) this.progress = Math.min(1, this.progress + dt / this.duration);
    this.write(smooth(this.progress));
  }

  private write(t: number): void {
    const a = MATERIAL_PRESETS[this.from] ?? MATERIAL_PRESETS[0]!;
    const b = MATERIAL_PRESETS[this.to] ?? MATERIAL_PRESETS[0]!;
    const c = this.current;
    for (let i = 0; i < 3; i++) c.f0[i] = lerp(a.f0[i]!, b.f0[i]!, t);
    c.roughness = lerp(a.roughness, b.roughness, t);
    c.iridescence = lerp(a.iridescence, b.iridescence, t);
    c.darkness = lerp(a.darkness, b.darkness, t);
  }
}
