import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createAnimator } from '@/lib/unity-animator/animator';
import { createBinder } from '@/lib/unity-animator/binder';
import { createBindingTable } from '@/lib/unity-animator/bindings';
import { buildNodeIndex } from '@/lib/unity-animator/bundle';
import type {
  BundleClip,
  BundleLayer,
  BundleParam,
} from '@/lib/unity-animator/types';
import { clip, layer, makeBundle, state } from './fixtures';

function sceneWithAvatar() {
  const root = new THREE.Group();
  root.name = 'Body';

  const hat = new THREE.Mesh();
  hat.name = 'khr_hat';

  const body = new THREE.Mesh();
  body.name = 'BodyMesh';
  body.morphTargetDictionary = { eye_blink: 0 };
  body.morphTargetInfluences = [0];

  const arm = new THREE.Group();
  arm.name = 'khr_arm';
  const hips = new THREE.Group();
  hips.name = 'Hips';
  arm.add(hips);
  root.add(hat, body, arm);

  return { root, hat, body, hips };
}

const CLIPS: Record<string, BundleClip> = {
  empty: clip('empty', { duration: 0, loop: false }),
  dim: clip('dim', {
    curves: [
      {
        path: 'BodyMesh',
        ch: 'morph',
        target: 'eye_blink',
        mode: 'linear',
        t: [0],
        v: [0.2],
      },
    ],
  }),
  bright: clip('bright', {
    curves: [
      {
        path: 'BodyMesh',
        ch: 'morph',
        target: 'eye_blink',
        mode: 'linear',
        t: [0],
        v: [0.8],
      },
    ],
  }),
  hatOff: clip('hatOff', {
    curves: [{ path: 'khr_hat', ch: 'active', mode: 'step', t: [0], v: [0] }],
  }),
};

function setup(layers: BundleLayer[], params: BundleParam[] = []) {
  const bundle = makeBundle({ params, clips: CLIPS, layers });
  const { root, hat, body } = sceneWithAvatar();
  const binder = createBinder(buildNodeIndex(root), createBindingTable(bundle));
  const animator = createAnimator(bundle, binder);
  return { animator, hat, body, bundle, binder };
}

function morphOf(body: THREE.Mesh) {
  return body.morphTargetInfluences![0];
}

describe('多层顺序合成', () => {
  it('上层权重 1 完全盖住下层，而不是两层平均', () => {
    const lower = layer(
      '下',
      'A',
      [state('A', { motion: { kind: 'clip', clip: 'dim' } })],
      {
        index: 0,
        weight: 1,
      }
    );
    const upper = layer(
      '上',
      'A',
      [state('A', { motion: { kind: 'clip', clip: 'bright' } })],
      {
        index: 1,
        weight: 1,
      }
    );

    const { animator, body } = setup([lower, upper]);
    animator.update(0.016);

    // 一次性加权平均会得到 0.5，顺序叠加应得到 0.8
    expect(morphOf(body)).toBeCloseTo(0.8, 4);
  });

  it('上层权重 0.5 时落在两层之间', () => {
    const lower = layer(
      '下',
      'A',
      [state('A', { motion: { kind: 'clip', clip: 'dim' } })],
      {
        index: 0,
        weight: 1,
      }
    );
    const upper = layer(
      '上',
      'A',
      [state('A', { motion: { kind: 'clip', clip: 'bright' } })],
      {
        index: 1,
        weight: 0.5,
      }
    );

    const { animator, body } = setup([lower, upper]);
    animator.update(0.016);
    expect(morphOf(body)).toBeCloseTo(0.5, 4);
  });

  it('层权重 0 的 GATE 层照样 tick，setParams 生效', () => {
    const params: BundleParam[] = [
      { name: 'GATE', type: 'bool', default: 0 },
      { name: 'OUT', type: 'bool', default: 0 },
    ];
    const gate = layer(
      'GATE',
      'INIT',
      [
        state('INIT', {
          motion: { kind: 'clip', clip: 'empty' },
          transitions: [
            {
              to: 'GATE/ON',
              duration: 0,
              hasExitTime: false,
              exitTime: 0,
              conditions: [{ param: 'GATE', mode: 'if', threshold: 0 }],
            },
          ],
        }),
        state('ON', {
          motion: { kind: 'clip', clip: 'empty' },
          behaviours: [
            {
              kind: 'setParams',
              on: 'enter',
              params: [{ name: 'OUT', op: 'set', value: 1 }],
            },
          ],
        }),
      ],
      { index: 0, weight: 0 }
    );

    const { animator } = setup([gate], params);
    animator.setParam('GATE', 1);
    animator.update(0.016);

    expect(animator.params.get('OUT')).toBe(1);
    expect(animator.snapshot().layers[0].contributing).toBe(false);
  });

  it('solo 只保留指定层', () => {
    const lower = layer(
      '下',
      'A',
      [state('A', { motion: { kind: 'clip', clip: 'dim' } })],
      {
        index: 0,
        weight: 1,
      }
    );
    const upper = layer(
      '上',
      'A',
      [state('A', { motion: { kind: 'clip', clip: 'bright' } })],
      {
        index: 1,
        weight: 1,
      }
    );

    const { animator, body } = setup([lower, upper]);
    animator.update(0.016);
    expect(morphOf(body)).toBeCloseTo(0.8, 4);

    animator.setSolo('下');
    animator.update(0.016);
    expect(morphOf(body)).toBeCloseTo(0.2, 4);

    animator.setSolo(null);
    animator.update(0.016);
    expect(morphOf(body)).toBeCloseTo(0.8, 4);
  });

  it('层内 BlendTree 把两个 clip 按参数混起来', () => {
    const params: BundleParam[] = [
      { name: 'BLUSH_TOTAL', type: 'float', default: 0.5 },
    ];
    const blend = layer(
      'Blush',
      'T',
      [
        state('T', {
          motion: {
            kind: 'tree',
            blendType: 'Simple1D',
            param: 'BLUSH_TOTAL',
            children: [
              {
                threshold: 0,
                pos: [0, 0],
                speed: 1,
                motion: { kind: 'clip', clip: 'dim' },
              },
              {
                threshold: 1,
                pos: [0, 0],
                speed: 1,
                motion: { kind: 'clip', clip: 'bright' },
              },
            ],
          },
        }),
      ],
      { index: 0, weight: 1 }
    );

    const { animator, body } = setup([blend], params);
    animator.update(0.016);
    expect(morphOf(body)).toBeCloseTo(0.5, 4);

    animator.setParam('BLUSH_TOTAL', 1);
    animator.update(0.016);
    expect(morphOf(body)).toBeCloseTo(0.8, 4);
  });

  it('进入 writeDefaults 状态时，未动画的槽位写回静止值', () => {
    const wd = layer(
      'WD',
      'A',
      [
        state('A', {
          motion: { kind: 'clip', clip: 'bright' },
          transitions: [
            {
              to: 'WD/B',
              duration: 0,
              hasExitTime: false,
              exitTime: 0,
              conditions: [{ param: 'GO', mode: 'if', threshold: 0 }],
            },
          ],
        }),
        state('B', {
          motion: { kind: 'clip', clip: 'hatOff' },
          writeDefaults: true,
        }),
      ],
      { index: 0, weight: 1 }
    );

    const { animator, body, hat } = setup(
      [wd],
      [{ name: 'GO', type: 'bool', default: 0 }]
    );
    animator.update(0.016);
    expect(morphOf(body)).toBeCloseTo(0.8, 4);

    animator.setParam('GO', 1);
    animator.update(0.016);
    // B 只动画了帽子，morph 属于「本层动过但 B 不动」→ 写回静止值 0
    expect(morphOf(body)).toBeCloseTo(0, 4);
    expect(hat.visible).toBe(false);
  });
});
