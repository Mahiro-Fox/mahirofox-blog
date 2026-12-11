import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createBindingTable } from '@/lib/unity-animator/bindings';
import { buildMaskFilter } from '@/lib/unity-animator/mask';
import type { BundleClip, BundleLayer } from '@/lib/unity-animator/types';
import { clip, layer, makeBundle } from './fixtures';

const clipA: BundleClip = clip('a', {
  curves: [
    { path: 'khr_hat', ch: 'active', mode: 'step', t: [0], v: [0] },
    {
      path: 'khr_arm/Hips',
      ch: 'rot',
      mode: 'linear',
      t: [0],
      v: [0, 0, 0, 1],
    },
    { path: 'khr_gun', ch: 'rot', mode: 'linear', t: [0], v: [0, 0, 0, 1] },
    {
      path: 'BodyMesh',
      ch: 'morph',
      target: 'eye_blink',
      mode: 'linear',
      t: [0],
      v: [1],
    },
  ],
});

function filterFor(mask: BundleLayer['mask']) {
  const table = createBindingTable(makeBundle({ clips: { a: clipA } }));
  const base = layer('L', 'A', []);
  const flags = buildMaskFilter({ ...base, mask }, table);
  if (!flags) return null;

  const index = (predicate: (curve: BundleClip['curves'][number]) => boolean) =>
    clipA.curves.findIndex(predicate);
  return {
    hat: flags[index((c) => c.path === 'khr_hat')],
    hips: flags[index((c) => c.path === 'khr_arm/Hips')],
    gun: flags[index((c) => c.path === 'khr_gun')],
    morph: flags[index((c) => c.ch === 'morph')],
  };
}

describe('AvatarMask 过滤', () => {
  it('没有 mask 时不过滤', () => {
    expect(filterFor(null)).toBeNull();
  });

  it('骨头按展开后的骨骼路径放行，没勾中的路径拦掉', () => {
    const flags = filterFor({
      humanoid: ['Root'],
      bones: ['khr_arm/Hips'],
      paths: ['khr_hat'],
    });
    expect(flags).toEqual({ hat: 1, hips: 1, gun: 0, morph: 1 });
  });

  it('只勾了手指时身体曲线全部拦掉（gesture 层的实际形态）', () => {
    const flags = filterFor({
      humanoid: ['LeftFingers'],
      bones: [],
      paths: [],
    });
    expect(flags).toEqual({ hat: 0, hips: 0, gun: 0, morph: 1 });
  });

  it('morph 通道不受 mask 影响', () => {
    const flags = filterFor({ humanoid: [], bones: [], paths: [] });
    expect(flags?.morph).toBe(1);
  });
});
