import { Group, Mesh } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { createAnimatorCore } from '@/lib/unity-animator/animator-core';
import { createBinder } from '@/lib/unity-animator/binder';
import { createBindingTable } from '@/lib/unity-animator/bindings';
import { createTreeSampler } from '@/lib/unity-animator/blend-tree';
import { buildNodeIndex } from '@/lib/unity-animator/bundle';
import type { BlendTreeMotion } from '@/lib/unity-animator/types';
import { clip, layer, makeBundle, state } from './fixtures';

describe('运行时预编译和缓冲区', () => {
  it('同一路径只遍历一次，单片段采样直接使用预编译槽位，口型仍能回退到根节点', () => {
    const face = new Mesh();
    face.name = 'Face';
    face.morphTargetDictionary = { Smile: 0, Blink: 1, AA: 2 };
    face.morphTargetInfluences = [0, 0, 0];
    const root = new Group().add(face);
    const pose = clip('pose', {
      curves: ['Smile', 'Blink'].map((target, i) => ({
        path: 'Face',
        ch: 'morph',
        target,
        mode: 'linear',
        t: [0],
        v: [i === 0 ? 0.25 : 1],
      })),
    });
    const table = createBindingTable(makeBundle({ clips: { pose } }));
    const index = buildNodeIndex(root);
    const visit = vi.spyOn(face, 'traverse');
    const lookup = vi.spyOn(table, 'indexOf');
    const binder = createBinder(index, table);
    expect(visit).toHaveBeenCalledTimes(1);
    expect(binder.applyClipAt(pose, 0).applied).toBe(2);
    expect(lookup).not.toHaveBeenCalled();
    expect(face.morphTargetInfluences).toEqual([0.25, 1, 0]);
    expect(binder.morphSinks('AA')[0].index).toBe(2);
    expect(binder.applyClipAt(structuredClone(pose), 0).missingNode).toBe(2);
  });

  it('两个时钟共享同一棵树时保持独立，权重归零后不残留旧叶子', () => {
    const tree: BlendTreeMotion = {
      kind: 'tree',
      blendType: 'Simple1D',
      param: 'X',
      children: [1, 0].map((threshold) => ({
        threshold,
        speed: 1,
        pos: [0, 0],
        motion: { kind: 'clip', clip: String(threshold) },
      })),
    };
    const a = createTreeSampler(tree),
      b = createTreeSampler(tree);
    const first = a(() => 0.25);
    const other = b(() => 1);
    expect(first.samples.map((x) => x.weight)).toEqual([0.25, 0.75]);
    const leaf = first.samples[1];
    const next = a(() => 0);
    expect(next.samples).toHaveLength(1);
    expect(next.samples[0]).toBe(leaf);
    expect(next.samples[0].weight).toBe(1);
    expect(other.samples[0].clip).toBe('1');
  });

  it('空层不会重复采样前一层，只有显式调用才生成独立调试快照', () => {
    const move = clip('move', {
      curves: [
        {
          path: '',
          ch: 'pos',
          mode: 'linear',
          t: [0, 1],
          v: [0, 0, 0, 1, 0, 0],
        },
      ],
    });
    const bundle = makeBundle({
      clips: { move },
      layers: [
        layer('Move', 'Run', [
          state('Run', { motion: { kind: 'clip', clip: 'move' } }),
        ]),
        layer('Empty', 'Idle', [state('Idle')]),
      ],
    });
    const root = new Group();
    const table = createBindingTable(bundle);
    const animator = createAnimatorCore(
      bundle,
      createBinder(buildNodeIndex(root), table)
    );
    const snapshots = vi.spyOn(animator.params, 'snapshot');
    const compiled = vi.spyOn(table, 'compiled');
    animator.update(0.25);
    expect(compiled).toHaveBeenCalledTimes(1);
    expect(snapshots).not.toHaveBeenCalled();
    const first = animator.snapshot();
    animator.update(0.25);
    expect(first.layers[0].normalized).toBeCloseTo(0.25);
    expect(animator.snapshot().layers[0].normalized).toBeCloseTo(0.5);
    expect(root.position.x).toBeCloseTo(0.5);
  });
});
