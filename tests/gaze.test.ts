import { describe, expect, it } from 'vitest';
import { FEATURE_COUNT, fitGazeModel, predictGaze, solveLinear, type CalibrationSample } from '../src/input/gaze';

describe('solveLinear', () => {
  it('solves a small system', () => {
    const x = solveLinear(
      [
        [2, 1, -1],
        [-3, -1, 2],
        [-2, 1, 2],
      ],
      [8, -11, -3],
    );
    expect(x).not.toBeNull();
    expect(x![0]).toBeCloseTo(2, 9);
    expect(x![1]).toBeCloseTo(3, 9);
    expect(x![2]).toBeCloseTo(-1, 9);
  });

  it('returns null for a singular matrix', () => {
    expect(
      solveLinear(
        [
          [1, 2],
          [2, 4],
        ],
        [1, 2],
      ),
    ).toBeNull();
  });
});

describe('fitGazeModel', () => {
  // Ground-truth linear mapping from features to screen position.
  const wu = [0.5, -2.5, 0.1, 0.6, 0, 0.2, 0];
  const wv = [0.45, 0, 4.0, 0, -0.7, 0, -0.3];

  function samples(n: number, noise: number): CalibrationSample[] {
    let seed = 7;
    const rand = (): number => ((seed = (seed * 48271) % 2147483647) / 2147483647) - 0.5;
    return Array.from({ length: n }, () => {
      const f = [1, ...Array.from({ length: FEATURE_COUNT - 1 }, () => rand() * 0.2)];
      const p = predictGaze({ wu, wv }, f);
      return { features: f, u: p.u + rand() * noise, v: p.v + rand() * noise };
    });
  }

  it('recovers a linear mapping with low error', () => {
    const model = fitGazeModel(samples(90, 0.01), 1e-6);
    expect(model).not.toBeNull();
    expect(model!.rms).toBeLessThan(0.01);
    const test = [1, 0.05, -0.03, 0.02, 0.04, -0.01, 0.02];
    const truth = predictGaze({ wu, wv }, test);
    const got = predictGaze(model!, test);
    expect(got.u).toBeCloseTo(truth.u, 2);
    expect(got.v).toBeCloseTo(truth.v, 2);
  });

  it('refuses to fit with too few samples', () => {
    expect(fitGazeModel(samples(FEATURE_COUNT, 0))).toBeNull();
  });
});
