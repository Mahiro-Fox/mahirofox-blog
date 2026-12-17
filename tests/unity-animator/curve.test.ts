import { describe, expect, it } from 'vitest';
import {
  isStaticCurve,
  sampleCurve,
  sampleScalar,
} from '@/lib/unity-animator/curve';
import type { BundleCurve } from '@/lib/unity-animator/types';

const scalar = (over: Partial<BundleCurve>): BundleCurve => ({
  path: 'Body',
  ch: 'morph',
  target: 'x',
  mode: 'linear',
  t: [0, 1],
  v: [0, 1],
  ...over,
});

describe('curve 采样', () => {
  it('step 保持前一个关键帧的值', () => {
    const curve = scalar({
      ch: 'active',
      mode: 'step',
      t: [0, 0.5],
      v: [1, 0],
    });
    expect(sampleScalar(curve, 0)).toBe(1);
    expect(sampleScalar(curve, 0.49)).toBe(1);
    expect(sampleScalar(curve, 0.5)).toBe(0);
    expect(sampleScalar(curve, 2)).toBe(0);
  });

  it('linear 取中点', () => {
    expect(sampleScalar(scalar({}), 0.5)).toBeCloseTo(0.5, 6);
  });

  it('延迟开始的眨眼曲线在首帧之前保持首值，之后正常插值', () => {
    const blink = scalar({ t: [1.5, 1.666667], v: [0, 1] });
    expect(sampleScalar(blink, 0)).toBe(0);
    expect(sampleScalar(blink, 1.5)).toBe(0);
    expect(sampleScalar(blink, 1.5833335)).toBeCloseTo(0.5, 6);
  });

  it('延迟开始的三次曲线保留非零首值', () => {
    const curve = scalar({
      mode: 'cubic',
      t: [1, 2],
      v: [0.4, 1],
      i: [0, 0],
      o: [0, 0],
    });
    expect(sampleScalar(curve, 0)).toBe(0.4);
  });

  it('超出末帧保持末值', () => {
    expect(sampleScalar(scalar({}), 10)).toBe(1);
  });

  it('单关键帧是常量', () => {
    const curve = scalar({ t: [0], v: [0.42] });
    expect(sampleScalar(curve, 5)).toBeCloseTo(0.42, 6);
  });

  it('cubic 用 Hermite 切线，不是直线', () => {
    const curve = scalar({
      ch: 'pos',
      mode: 'cubic',
      t: [0, 1],
      v: [0, 0, 0, 1, 0, 0],
      i: [0, 0, 0, 0, 0, 0],
      o: [0, 0, 0, 0, 0, 0],
    });
    // 零切线时 Hermite 中点仍是 0.5，但曲线是缓入缓出
    expect(sampleCurve(curve, 0.5, [0, 0, 0])[0]).toBeCloseTo(0.5, 6);
    expect(sampleCurve(curve, 0.25, [0, 0, 0])[0]).toBeLessThan(0.25);

    const withTangent = { ...curve, o: [3, 0, 0, 0, 0, 0] };
    expect(sampleCurve(withTangent, 0.25, [0, 0, 0])[0]).toBeGreaterThan(0.25);
  });

  it('四元数插值后保持单位长度', () => {
    const curve = scalar({
      ch: 'rot',
      t: [0, 1],
      v: [0, 0, 0, 1, 0, 0, 0.7071, 0.7071],
    });
    const out = sampleCurve(curve, 0.5, [0, 0, 0, 0]);
    const len = Math.hypot(out[0], out[1], out[2], out[3]);
    expect(len).toBeCloseTo(1, 5);
  });

  it('四元数走最短弧（点积为负时翻转）', () => {
    const curve = scalar({
      ch: 'rot',
      t: [0, 1],
      v: [0, 0, 0, 1, 0, 0, 0, -1],
    });
    const out = sampleCurve(curve, 0.5, [0, 0, 0, 0]);
    expect(Math.abs(out[3])).toBeCloseTo(1, 5);
  });

  it('静态曲线可被识别', () => {
    expect(isStaticCurve(scalar({ t: [0, 1], v: [0.5, 0.5] }))).toBe(true);
    expect(isStaticCurve(scalar({ t: [0, 1], v: [0.5, 0.6] }))).toBe(false);
  });
});
