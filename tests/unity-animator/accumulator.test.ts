import { describe, expect, it } from 'vitest';
import { createAccumulator } from '@/lib/unity-animator/accumulator';
import { createBindingTable } from '@/lib/unity-animator/bindings';
import type { BundleClip } from '@/lib/unity-animator/types';
import { clip, makeBundle } from './fixtures';

const testClip: BundleClip = clip('c', {
  curves: [
    { path: 'node', ch: 'active', mode: 'step', t: [0], v: [0] },
    { path: 'node', ch: 'pos', mode: 'linear', t: [0], v: [1, 2, 3] },
    {
      path: 'node',
      ch: 'rot',
      mode: 'linear',
      t: [0],
      v: [0, 0, 0.7071, 0.7071],
    },
  ],
});

function table() {
  return createBindingTable(makeBundle({ clips: { c: testClip } }));
}

describe('权重累加', () => {
  it('两段 0.5 合成平均值，总权重为 1', () => {
    const bindings = table();
    const acc = createAccumulator(bindings);
    const index = bindings.indexOf(testClip.curves[1]);

    acc.reset();
    acc.add(index, [1, 2, 3], 3, 0.5);
    acc.add(index, [3, 4, 5], 3, 0.5);

    const written: { values: number[]; weight: number }[] = [];
    acc.flush((_, values, weight) =>
      written.push({ values: [...values], weight })
    );

    expect(written).toHaveLength(1);
    expect(written[0].values.slice(0, 3)).toEqual([2, 3, 4]);
    expect(written[0].weight).toBeCloseTo(1, 5);
  });

  it('总权重不足 1 时如实上报，交给 binder 与静止值混合', () => {
    const bindings = table();
    const acc = createAccumulator(bindings);
    const index = bindings.indexOf(testClip.curves[1]);

    acc.reset();
    acc.add(index, [10, 10, 10], 3, 0.25);

    const written: { values: number[]; weight: number }[] = [];
    acc.flush((_, values, weight) =>
      written.push({ values: [...values], weight })
    );

    expect(written[0].values[0]).toBeCloseTo(10, 5);
    expect(written[0].weight).toBeCloseTo(0.25, 5);
  });

  it('总权重超过 1 时按比例归一', () => {
    const bindings = table();
    const acc = createAccumulator(bindings);
    const index = bindings.indexOf(testClip.curves[1]);

    acc.reset();
    acc.add(index, [1, 0, 0], 3, 1);
    acc.add(index, [3, 0, 0], 3, 1);

    const written: { values: number[]; weight: number }[] = [];
    acc.flush((_, values, weight) =>
      written.push({ values: [...values], weight })
    );

    expect(written[0].values[0]).toBeCloseTo(2, 5);
    expect(written[0].weight).toBeCloseTo(1, 5);
  });

  it('四元数按半球对齐，反号的两段不会相互抵消', () => {
    const bindings = table();
    const acc = createAccumulator(bindings);
    const index = bindings.indexOf(testClip.curves[2]);

    acc.reset();
    acc.add(index, [0, 0, 0.7071, 0.7071], 4, 0.5);
    acc.add(index, [0, 0, -0.7071, -0.7071], 4, 0.5);

    const written: { values: number[]; weight: number }[] = [];
    acc.flush((_, values, weight) =>
      written.push({ values: [...values], weight })
    );

    const [, , z, w] = written[0].values;
    expect(Math.hypot(z, w)).toBeGreaterThan(0.9);
  });

  it('reset 之后不再写出上一帧的残留', () => {
    const bindings = table();
    const acc = createAccumulator(bindings);
    const index = bindings.indexOf(testClip.curves[0]);

    acc.reset();
    acc.add(index, [1], 1, 1);
    acc.flush(() => {});
    acc.reset();
    acc.add(index, [0], 1, 1);

    const written: { values: number[]; weight: number }[] = [];
    acc.flush((_, values, weight) =>
      written.push({ values: [...values], weight })
    );

    // 只清权重不清和，会让 m_IsActive 写成「帧号」；这里钉住「每帧从零开始」
    expect(written).toHaveLength(1);
    expect(written[0].values[0]).toBe(0);
    expect(written[0].weight).toBe(1);
  });

  it('连续多帧累加不会把上一帧的值带进来', () => {
    const bindings = table();
    const acc = createAccumulator(bindings);
    const index = bindings.indexOf(testClip.curves[0]);

    for (let frame = 0; frame < 5; frame++) {
      acc.reset();
      acc.add(index, [1], 1, 0.5);
      const written: number[] = [];
      acc.flush((_, values) => written.push(values[0]));
      expect(written[0]).toBeCloseTo(1, 5);
    }
  });

  it('权重为 0 的贡献被忽略', () => {
    const bindings = table();
    const acc = createAccumulator(bindings);
    const index = bindings.indexOf(testClip.curves[0]);

    acc.reset();
    acc.add(index, [1], 1, 0);

    let calls = 0;
    acc.flush(() => calls++);
    expect(calls).toBe(0);
  });
});
