import { describe, expect, it } from 'vitest';
import { sampleTree } from '@/lib/unity-animator/blend-tree';
import type { BlendTreeMotion, TreeChild } from '@/lib/unity-animator/types';

function child(
  clip: string,
  options: { threshold?: number; pos?: [number, number]; speed?: number } = {}
): TreeChild {
  return {
    threshold: options.threshold ?? 0,
    pos: options.pos ?? [0, 0],
    speed: options.speed ?? 1,
    motion: { kind: 'clip', clip },
  };
}

function tree(
  blendType: BlendTreeMotion['blendType'],
  children: TreeChild[],
  params: { x: string; y?: string }
): BlendTreeMotion {
  return {
    kind: 'tree',
    blendType,
    param: params.x,
    paramY: params.y,
    children,
  };
}

function weights(result: { samples: { clip: string; weight: number }[] }) {
  return Object.fromEntries(
    result.samples.map((sample) => [
      sample.clip,
      Number(sample.weight.toFixed(4)),
    ])
  );
}

describe('BlendTree 1D', () => {
  it('保留相邻 float 阈值之间的插值', () => {
    const tiny = tree(
      'Simple1D',
      [child('a', { threshold: 0 }), child('b', { threshold: 2 ** -149 })],
      { x: 'Toggle' }
    );
    expect(weights(sampleTree(tiny, () => 2 ** -150))).toEqual({
      a: 0.5,
      b: 0.5,
    });
  });

  it('零点两侧的相邻 float 阈值能区分开关', () => {
    const toggle = tree(
      'Simple1D',
      [
        child('off', { threshold: -(2 ** -149) }),
        child('on'),
        child('off', { threshold: 2 ** -149 }),
      ],
      { x: 'Toggle' }
    );
    expect(weights(sampleTree(toggle, () => 0))).toEqual({ on: 1 });
    expect(weights(sampleTree(toggle, () => 1))).toEqual({ off: 1 });
  });

  const blush = tree(
    'Simple1D',
    [child('neutral', { threshold: 0 }), child('full', { threshold: 1 })],
    { x: 'BLUSH_TOTAL' }
  );

  it('中间值按 threshold 线性分配', () => {
    const out = sampleTree(blush, (name) =>
      name === 'BLUSH_TOTAL' ? 0.25 : 0
    );
    expect(weights(out)).toEqual({ neutral: 0.75, full: 0.25 });
  });

  it('端点外夹到首尾，不外推', () => {
    expect(weights(sampleTree(blush, () => -3))).toEqual({ neutral: 1 });
    expect(weights(sampleTree(blush, () => 4))).toEqual({ full: 1 });
  });

  it('三段时落在相邻两段之间', () => {
    const three = tree(
      'Simple1D',
      [
        child('a', { threshold: 0 }),
        child('b', { threshold: 0.5 }),
        child('c', { threshold: 1 }),
      ],
      { x: 'P' }
    );
    expect(weights(sampleTree(three, () => 0.75))).toEqual({ b: 0.5, c: 0.5 });
  });

  it('子节点带 timeScale 时透传给采样时间', () => {
    const slow = tree(
      'Simple1D',
      [child('only', { threshold: 0, speed: 0.25 })],
      { x: 'P' }
    );
    const out = sampleTree(slow, () => 0);
    expect(out.samples[0].speed).toBeCloseTo(0.25, 5);
  });
});

describe('BlendTree 2D（FreeformDirectional）', () => {
  // eye control：四个方向 + 原点（看正前方）
  const eyes = tree(
    'FreeformDirectional2D',
    [
      child('forward', { pos: [0, 0] }),
      child('left', { pos: [-1, 0] }),
      child('right', { pos: [1, 0] }),
      child('up', { pos: [0, 1] }),
      child('down', { pos: [0, -1] }),
    ],
    { x: 'EYE_CONTROL_VERTICAL', y: 'EYE_CONTROL_HORIZONTAL' }
  );

  const sample = (x: number, y: number) =>
    weights(
      sampleTree(eyes, (name) => (name === 'EYE_CONTROL_VERTICAL' ? x : y))
    );

  it('参数在原点时取原点子节点', () => {
    expect(sample(0, 0)).toEqual({ forward: 1 });
  });

  it('参数打在某个方向上时该方向独占', () => {
    expect(sample(1, 0)).toEqual({ right: 1 });
    expect(sample(0, 1)).toEqual({ up: 1 });
    expect(sample(-1, 0)).toEqual({ left: 1 });
  });

  it('半个幅度时与原点半对半', () => {
    const out = sample(0.5, 0);
    expect(out.forward).toBeCloseTo(0.5, 4);
    expect(out.right).toBeCloseTo(0.5, 4);
  });

  it('斜向时按角度分给相邻两个方向', () => {
    const out = sample(0.7071, 0.7071);
    expect(out.up).toBeCloseTo(0.5, 3);
    expect(out.right).toBeCloseTo(0.5, 3);
    expect(out.forward ?? 0).toBe(0);
  });

  it('同一方向上的多个子节点按模长插值（走 / 跑）', () => {
    const walkRun = tree(
      'FreeformDirectional2D',
      [child('walk', { pos: [0, 1] }), child('run', { pos: [0, 3] })],
      { x: 'VelocityZ', y: 'VelocityX' }
    );
    const mid = sampleTree(walkRun, (name) => (name === 'VelocityZ' ? 2 : 0));
    expect(weights(mid)).toEqual({ walk: 0.5, run: 0.5 });

    const fast = sampleTree(walkRun, (name) =>
      name === 'VelocityZ' ? 3.5 : 0
    );
    expect(weights(fast)).toEqual({ run: 1 });
  });

  it('笛卡尔树按节点连线插值', () => {
    const cartesian = tree(
      'FreeformCartesian2D',
      [child('a', { pos: [0, 0] }), child('b', { pos: [2, 0] })],
      {
        x: 'X',
        y: 'Y',
      }
    );
    const out = sampleTree(cartesian, () => 0.5);
    expect(out.fallback).toBeUndefined();
    expect(weights(out)).toEqual({ a: 0.75, b: 0.25 });
  });

  it('简单方向树沿相邻轴与中心插值', () => {
    const t = tree(
      'SimpleDirectional2D',
      [
        child('idle'),
        child('right', { pos: [1, 0] }),
        child('up', { pos: [0, 1] }),
      ],
      { x: 'x', y: 'y' }
    );
    expect(weights(sampleTree(t, (k) => (k === 'x' ? 0.25 : 0.5)))).toEqual({
      idle: 0.25,
      right: 0.25,
      up: 0.5,
    });
    expect(weights(sampleTree(t, () => 0))).toEqual({ idle: 1 });
  });
});

describe('嵌套动作', () => {
  it('沿路径累乘权重、速度，并分别保留重复片段的偏移', () => {
    const inner = tree(
      'Simple1D',
      [
        { ...child('walk', { speed: -2 }), cycleOffset: 0.1 },
        child('run', { threshold: 1, speed: 0 }),
      ],
      { x: 'speed' }
    );
    const outer = tree(
      'Simple1D',
      [
        child('walk'),
        {
          ...child('branch', { threshold: 1, speed: 0.25 }),
          cycleOffset: 0.3,
          motion: inner,
        },
      ],
      { x: 'mix' }
    );
    const result = sampleTree(outer, (k) => (k === 'mix' ? 0.8 : 0.25));
    expect(result.fallback).toBeUndefined();
    expect(result.samples.map((s) => s.clip)).toEqual(['walk', 'walk', 'run']);
    expect(result.samples[0].weight).toBeCloseTo(0.2);
    expect(result.samples[1].weight).toBeCloseTo(0.6);
    expect(result.samples[1].speed).toBe(-0.5);
    expect(result.samples[1].cycleOffset).toBeCloseTo(-0.2);
    expect(result.samples[2].weight).toBeCloseTo(0.2);
    expect(result.samples[2].speed).toBe(0);
  });
  it('嵌套 Direct 只在开启归一化的子树内分配父权重', () => {
    const inner = tree(
      'Direct',
      [
        { ...child('a'), directBlendParameter: 'a' },
        { ...child('b'), directBlendParameter: 'b' },
      ],
      { x: '' }
    );
    inner.normalizeBlendValues = true;
    const outer = tree(
      'Direct',
      [
        { ...child('group'), motion: inner, directBlendParameter: 'group' },
        { ...child('other'), directBlendParameter: 'other' },
      ],
      { x: '' }
    );
    const params: Record<string, number> = {
      group: 0.6,
      a: 1,
      b: 0.5,
      other: 1,
    };
    expect(weights(sampleTree(outer, (name) => params[name]))).toEqual({
      a: 0.4,
      b: 0.2,
      other: 1,
    });
    expect(sampleTree(inner, () => 0).samples).toEqual([]);
  });

  it('Direct 独立控制各叶子，缺少权重参数时报告而不猜测', () => {
    const t = tree(
      'Direct',
      [
        { ...child('a'), directBlendParameter: 'a' },
        { ...child('b'), directBlendParameter: 'b' },
        child('unknown'),
      ],
      { x: '' }
    );
    const result = sampleTree(t, (k) => (k === 'a' ? 0.8 : 0.6));
    expect(weights(result)).toEqual({ a: 0.8, b: 0.6 });
    expect(result.fallback).toBe('Direct');
    expect(
      sampleTree(tree('Simple1D', [], { x: 'x' }), () => 0).samples
    ).toEqual([]);
  });
});
