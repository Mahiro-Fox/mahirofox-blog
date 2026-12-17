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
  it('配件覆盖层反复退出时当帧恢复下层塑形、显隐和代理参数', () => {
    const base = layer('Defaults', 'On', [
      state('On', { motion: { kind: 'clip', clip: 'base' } }),
    ]);
    const overlay = layer(
      'Overlay',
      'Off',
      [false, true].map((on) =>
        state(on ? 'On' : 'Off', {
          writeDefaults: true,
          motion: { kind: 'clip', clip: on ? 'overlay' : 'empty' },
          transitions: [
            {
              to: on ? 'Overlay/Off' : 'Overlay/On',
              duration: 0,
              hasExitTime: false,
              exitTime: 0,
              conditions: [
                { param: 'Wear', mode: on ? 'ifNot' : 'if', threshold: 0 },
              ],
            },
          ],
        })
      ),
      { index: 1 }
    );
    const outfit = (name: string, value: number) =>
      clip(name, {
        curves: [
          {
            path: 'BodyMesh',
            ch: 'morph',
            target: 'eye_blink',
            mode: 'linear',
            t: [0],
            v: [value],
          },
          { path: 'khr_hat', ch: 'active', mode: 'step', t: [0], v: [value] },
          { path: 'khr_hat', ch: 'renderer', mode: 'step', t: [0], v: [value] },
          {
            path: '',
            ch: 'param',
            target: 'Proxy',
            mode: 'linear',
            t: [0],
            v: [value],
          },
        ],
      });
    const bundle = makeBundle({
      params: [
        { name: 'Wear', type: 'bool', default: 0 },
        { name: 'Proxy', type: 'float', default: 1 },
      ],
      clips: {
        base: outfit('base', 0),
        overlay: outfit('overlay', 1),
        empty: CLIPS.empty,
      },
      layers: [base, overlay],
    });
    bundle.version = 12;
    bundle.defaults.renderer = { khr_hat: true };
    const { root, body, hat } = sceneWithAvatar();
    body.morphTargetInfluences![0] = 1;
    const binder = createBinder(
      buildNodeIndex(root),
      createBindingTable(bundle),
      undefined,
      undefined,
      bundle.defaults.renderer
    );
    const animator = createAnimator(bundle, binder);
    for (const value of [0, 1, 0, 1, 0]) {
      animator.setParam('Wear', value);
      animator.update(0.016);
      expect(morphOf(body)).toBe(value);
      expect(hat.visible).toBe(Boolean(value));
      expect(hat.layers.mask).toBe(value);
      expect(animator.params.get('Proxy')).toBe(value);
    }
  });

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

  it('writeDefaults 零动画状态 crossfade：回到默认表情并保持（eku Facial 回归）', () => {
    const face = layer(
      'Face',
      'Empty',
      [
        state('Empty', {
          motion: { kind: 'clip', clip: 'empty' },
          writeDefaults: true,
        }),
        state('Mood', {
          motion: { kind: 'clip', clip: 'bright' },
          writeDefaults: true,
        }),
      ],
      {
        index: 0,
        weight: 1,
        machines: {
          Face: {
            name: 'Face',
            default: 'Face/Empty',
            entries: [],
            exits: [],
            anyState: [
              {
                to: 'Face/Empty',
                duration: 0.1,
                hasExitTime: false,
                exitTime: 0.75,
                conditions: [{ param: 'FC', mode: 'equals', threshold: 0 }],
              },
              {
                to: 'Face/Mood',
                duration: 0.1,
                hasExitTime: false,
                exitTime: 0.75,
                conditions: [{ param: 'FC', mode: 'equals', threshold: 1 }],
              },
            ],
          },
        },
      }
    );

    const { animator, body } = setup(
      [face],
      [{ name: 'FC', type: 'int', default: 0 }]
    );
    animator.update(0.016);
    expect(morphOf(body)).toBeCloseTo(0, 4);

    animator.setParam('FC', 1);
    for (let i = 0; i < 10; i++) animator.update(0.016);
    expect(morphOf(body)).toBeCloseTo(0.8, 4);

    // 关闭表情：Empty 是 0 曲线状态，crossfade 期间应从 0.8 线性回到 0，
    // 淡出结束后还要持续写回静止值，不能停在最后一帧的残留表情上
    animator.setParam('FC', 0);
    animator.update(0.04);
    expect(morphOf(body)).toBeCloseTo(0.8, 3);
    animator.update(0.04); // crossfade 40%
    expect(morphOf(body)).toBeCloseTo(0.48, 3);
    animator.update(0.04); // crossfade 80%
    expect(morphOf(body)).toBeCloseTo(0.16, 3);
    animator.update(0.04); // 淡出结束，Empty 持续写回静止值
    expect(morphOf(body)).toBeCloseTo(0, 4);
    animator.update(0.04);
    expect(morphOf(body)).toBeCloseTo(0, 4);
  });

  it('writeDefaults 空状态不持续擦除其它层动画（eku 手势/头部接触层回归）', () => {
    const face = layer(
      'Face',
      'On',
      [state('On', { motion: { kind: 'clip', clip: 'bright' } })],
      { index: 0, weight: 1 }
    );
    const contact = layer(
      'Contact',
      'Empty',
      [
        state('Empty', {
          motion: { kind: 'clip', clip: 'empty' },
          writeDefaults: true,
        }),
        state('Hit', {
          motion: { kind: 'clip', clip: 'dim' },
          writeDefaults: true,
        }),
      ],
      {
        index: 1,
        weight: 1,
        machines: {
          Contact: {
            name: 'Contact',
            default: 'Contact/Empty',
            entries: [],
            exits: [],
            anyState: [
              {
                to: 'Contact/Empty',
                duration: 0.1,
                hasExitTime: false,
                exitTime: 0,
                conditions: [{ param: 'HIT', mode: 'equals', threshold: 0 }],
              },
              {
                to: 'Contact/Hit',
                duration: 0.1,
                hasExitTime: false,
                exitTime: 0,
                conditions: [{ param: 'HIT', mode: 'equals', threshold: 1 }],
              },
            ],
          },
        },
      }
    );

    const { animator, body } = setup(
      [face, contact],
      [{ name: 'HIT', type: 'int', default: 0 }]
    );
    animator.update(0.016);
    // Contact/Empty 是 0 曲线的 WD 状态且与 Face 共用 morph 槽位；
    // 它只在离开 Hit 时写回一次，不能每帧把 Face 层正在播的表情清零
    expect(morphOf(body)).toBeCloseTo(0.8, 4);
    animator.update(0.016);
    expect(morphOf(body)).toBeCloseTo(0.8, 4);

    animator.setParam('HIT', 1);
    for (let i = 0; i < 10; i++) animator.update(0.016);
    expect(morphOf(body)).toBeCloseTo(0.2, 4);

    animator.setParam('HIT', 0);
    for (let i = 0; i < 10; i++) animator.update(0.016);
    // 淡出收尾直接露出 Face 层，后续帧也保持。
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
