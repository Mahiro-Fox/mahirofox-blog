import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createAnimator } from '@/lib/unity-animator/animator';
import { createAnimatorCore } from '@/lib/unity-animator/animator-core';
import { createBinder } from '@/lib/unity-animator/binder';
import { createBindingTable } from '@/lib/unity-animator/bindings';
import { buildNodeIndex } from '@/lib/unity-animator/bundle';
import type { AvatarBundle } from '@/lib/unity-animator/types';
import { clip, layer, makeBundle, playable, state } from './fixtures';

function fixture() {
  const fx = layer('Face', 'Idle', [
    state('Idle', {
      motion: { kind: 'clip', clip: 'face' },
      behaviours: [
        {
          kind: 'setParams',
          on: 'enter',
          params: [{ name: 'Entered', op: 'add', value: 1 }],
        },
      ],
      transitions: [
        {
          to: 'Face/Done',
          conditions: [{ param: 'Go', mode: 'if', threshold: 0 }],
          hasExitTime: false,
          exitTime: 0,
          duration: 0,
        },
      ],
    }),
    state('Done'),
  ]);
  const bundle = makeBundle({
    params: [
      { name: 'Viseme', type: 'int', default: 1 },
      { name: 'Entered', type: 'int', default: 0 },
      { name: 'Go', type: 'trigger', default: 0 },
    ],
    playables: [
      playable('fx', [fx]),
      { ...playable('action', []), weight: 0.6 },
      playable('base', []),
    ],
    humanoid: { hips: 'Hips' },
    clips: {
      face: clip('face', {
        curves: [
          {
            path: 'Face',
            ch: 'morph',
            target: 'aa',
            mode: 'linear',
            t: [0],
            v: [0.25],
          },
          { path: 'Hips', ch: 'pos', mode: 'linear', t: [0], v: [0, 2, 0] },
        ],
      }),
    },
  });
  bundle.lipsync = { mode: 'VisemeBlendShape', visemes: ['sil', 'aa'] };
  return bundle;
}

function bind(bundle: AvatarBundle) {
  const root = new THREE.Group();
  const hips = new THREE.Group();
  hips.name = 'Hips';
  const face = new THREE.Mesh();
  face.name = 'Face';
  face.morphTargetDictionary = { sil: 0, aa: 1 };
  face.morphTargetInfluences = [0, 0];
  root.add(hips, face);
  const binder = createBinder(buildNodeIndex(root), createBindingTable(bundle));
  return { binder, hips, face };
}

describe('独立控制器与 VRChat 策略隔离', () => {
  it('同一份 Bundle 可同时回放，顺序、初始权重、FX 遮罩、参数驱动和口型各自独立', () => {
    const bundle = fixture();
    const plain = bind(bundle);
    const avatar = bind(bundle);
    const core = createAnimatorCore(bundle, plain.binder);
    const full = createAnimator(bundle, avatar.binder);
    for (let i = 0; i < 2; i++) {
      core.update(0.1);
      full.update(0.1);
    }
    expect(core.snapshot().playables.map((p) => [p.id, p.weight])).toEqual([
      ['fx', 1],
      ['action', 0.6],
      ['base', 1],
    ]);
    expect(full.snapshot().playables.map((p) => [p.id, p.weight])).toEqual([
      ['base', 1],
      ['action', 0],
      ['fx', 1],
    ]);
    expect(core.params.get('Entered')).toBe(0);
    expect(full.params.get('Entered')).toBe(1);
    expect(plain.hips.position.y).toBeCloseTo(2);
    expect(avatar.hips.position.y).toBeCloseTo(0);
    expect(plain.face.morphTargetInfluences).toEqual([0, 0.25]);
    expect(avatar.face.morphTargetInfluences).toEqual([0, 1]);
    full.setParam('Viseme', 0);
    full.update(0);
    expect(avatar.face.morphTargetInfluences).toEqual([1, 0]);
    expect(core.params.get('Viseme')).toBe(1);
    expect(bundle.playables[1].weight).toBe(0.6);
  });

  it('单控制器没有宿主行为时仍执行转移、消费 Trigger 并支持层权重淡入淡出', () => {
    const bundle = fixture();
    const core = createAnimatorCore(bundle, bind(bundle).binder, {
      playableId: 'fx',
    });
    core.setLayerWeight('fx', 0, 0, 1);
    core.update(0.25);
    expect(core.snapshot().layers[0].weight).toBeCloseTo(0.75);
    core.setLayerWeight('fx', 0, 1, 0.5);
    core.setParam('Go', 1);
    core.update(0.25);
    expect(core.snapshot().layers).toHaveLength(1);
    expect(core.snapshot().layers[0].weight).toBeCloseTo(0.875);
    expect(core.snapshot().layers[0].stateName).toBe('Done');
    expect(core.params.get('Go')).toBe(0);
  });

  it('只有口型描述但未声明 Viseme 时，保留动画曲线写入', () => {
    const bundle = fixture();
    bundle.params = bundle.params.filter((p) => p.name !== 'Viseme');
    const { binder, face } = bind(bundle);
    createAnimator(bundle, binder).update(0);
    expect(face.morphTargetInfluences).toEqual([0, 0.25]);
  });
});
