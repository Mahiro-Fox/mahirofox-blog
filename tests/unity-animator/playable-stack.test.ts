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
import { clip, layer, makeBundle, playable, state } from './fixtures';

function sceneWithAvatar() {
  const root = new THREE.Group();
  root.name = 'Body';
  const body = new THREE.Mesh();
  body.name = 'BodyMesh';
  body.morphTargetDictionary = { eye_blink: 0 };
  body.morphTargetInfluences = [0];
  root.add(body);
  return { root, body };
}

/** 单通道 morph 的常量 clip，方便断言「谁压了谁」 */
function morphAt(name: string, value: number): BundleClip {
  return clip(name, {
    curves: [
      {
        path: 'BodyMesh',
        ch: 'morph',
        target: 'eye_blink',
        mode: 'linear',
        t: [0],
        v: [value],
      },
    ],
  });
}

const CLIPS: Record<string, BundleClip> = {
  empty: clip('empty', { duration: 0, loop: false }),
  v02: morphAt('v02', 0.2),
  v04: morphAt('v04', 0.4),
  v05: morphAt('v05', 0.5),
  v08: morphAt('v08', 0.8),
  v09: morphAt('v09', 0.9),
};

function soloLayer(
  name: string,
  clipKey: string,
  weight = 1,
  blend: 'override' | 'additive' = 'override'
): BundleLayer {
  return layer(
    name,
    'A',
    [state('A', { motion: { kind: 'clip', clip: clipKey } })],
    { weight, blend }
  );
}

function setup(
  layers: Record<string, BundleLayer>,
  params: BundleParam[] = []
) {
  const bundle = makeBundle({
    params,
    clips: CLIPS,
    playables: Object.entries(layers).map(([id, item]) =>
      playable(id, [item], id === 'additive' ? 'additive' : 'override')
    ),
  });
  const { root, body } = sceneWithAvatar();
  const binder = createBinder(buildNodeIndex(root), createBindingTable(bundle));
  return { animator: createAnimator(bundle, binder), body };
}

function morphOf(body: THREE.Mesh) {
  return body.morphTargetInfluences![0];
}

describe('五层堆栈', () => {
  it('按 Base → Gesture → FX 的顺序逐层覆盖，而不是平均', () => {
    const { animator, body } = setup({
      fx: soloLayer('fx', 'v08'),
      gesture: soloLayer('gesture', 'v05'),
      base: soloLayer('base', 'v02'),
    });
    animator.update(0.016);

    // 顺序覆盖：0.2 → 0.5 → 0.8；一次性平均会得到 0.5
    expect(morphOf(body)).toBeCloseTo(0.8, 4);
  });

  it('排序不依赖 bundle 里的数组顺序', () => {
    const { animator, body } = setup({
      fx: soloLayer('fx', 'v08'),
      base: soloLayer('base', 'v02'),
      gesture: soloLayer('gesture', 'v05'),
    });
    animator.update(0.016);
    expect(morphOf(body)).toBeCloseTo(0.8, 4);
  });

  it('additive 层加的是相对静止姿势的增量', () => {
    const { animator, body } = setup({
      base: soloLayer('base', 'v04'),
      additive: soloLayer('additive', 'v09', 0.5, 'additive'),
    });
    animator.update(0.016);

    // 静止 0 → 增量 0.9 × 0.5 = 0.45，叠在 base 的 0.4 上；当覆盖层算会得到 0.9
    expect(morphOf(body)).toBeCloseTo(0.85, 4);
  });

  it('Action 播放层默认 0，抬到 1 才生效', () => {
    const { animator, body } = setup({
      base: soloLayer('base', 'v02'),
      action: soloLayer('action', 'v09'),
    });
    animator.update(0.016);
    expect(morphOf(body)).toBeCloseTo(0.2, 4);

    animator.setPlayableWeight('action', 1);
    animator.update(0.016);
    expect(morphOf(body)).toBeCloseTo(0.9, 4);
  });

  it('setPlayableWeight 带 duration 时按时间淡入', () => {
    const { animator, body } = setup({
      base: soloLayer('base', 'v02'),
      action: soloLayer('action', 'v09'),
    });
    animator.update(0.016);

    animator.setPlayableWeight('action', 1, 1);
    animator.update(0.5);
    // 半秒走到 0.5：0.2 与 0.9 的中间
    expect(morphOf(body)).toBeCloseTo(0.55, 2);

    animator.update(0.6);
    expect(morphOf(body)).toBeCloseTo(0.9, 4);
  });

  it('播放层权重 0 时照样 tick，行为仍执行', () => {
    const params: BundleParam[] = [
      { name: 'GATE', type: 'bool', default: 0 },
      { name: 'OUT', type: 'bool', default: 0 },
    ];
    const gate = layer(
      'Gate',
      'INIT',
      [
        state('INIT', {
          motion: { kind: 'clip', clip: 'empty' },
          transitions: [
            {
              to: 'Gate/ON',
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
      { weight: 1 }
    );

    const { animator } = setup(
      { action: gate, base: soloLayer('base', 'v02') },
      params
    );
    animator.setParam('GATE', 1);
    animator.update(0.016);

    expect(animator.params.get('OUT')).toBe(1);
    const action = animator
      .snapshot()
      .layers.find((item) => item.playable === 'action');
    expect(action?.weight).toBe(0);
    expect(action?.contributing).toBe(false);
  });

  it('VRCPlayableLayerControl 会把目标层权重拉回去', () => {
    const params: BundleParam[] = [{ name: 'EMOTE', type: 'bool', default: 0 }];
    // 模拟 FX 的 ACTION 层：进入时把 Action 压到 0
    const fx = layer(
      'ACTION',
      'INIT',
      [
        state('INIT', {
          motion: { kind: 'clip', clip: 'empty' },
          transitions: [
            {
              to: 'ACTION/PLAY',
              duration: 0,
              hasExitTime: false,
              exitTime: 0,
              conditions: [{ param: 'EMOTE', mode: 'if', threshold: 0 }],
            },
          ],
        }),
        state('PLAY', {
          motion: { kind: 'clip', clip: 'empty' },
          behaviours: [
            {
              kind: 'setPlayableWeight',
              on: 'enter',
              playable: 'Action',
              weight: 1,
              duration: 0,
            },
          ],
        }),
      ],
      { weight: 1 }
    );

    const { animator } = setup(
      { action: soloLayer('action', 'v09'), fx },
      params
    );
    animator.update(0.016);
    expect(
      animator.snapshot().playables.find((item) => item.id === 'action')?.weight
    ).toBe(0);

    animator.setParam('EMOTE', 1);
    animator.update(0.016);
    expect(
      animator.snapshot().playables.find((item) => item.id === 'action')?.weight
    ).toBe(1);
    expect(animator.ignored().setPlayableWeight).toBeUndefined();
  });

  it('solo 能跨播放层区分同名层', () => {
    const a = layer(
      'Idle',
      'A',
      [state('A', { motion: { kind: 'clip', clip: 'v02' } })],
      { weight: 1 }
    );
    const b = layer(
      'Idle',
      'A',
      [state('A', { motion: { kind: 'clip', clip: 'v09' } })],
      { weight: 1 }
    );
    const { animator, body } = setup({ base: a, fx: b });
    animator.update(0.016);
    expect(morphOf(body)).toBeCloseTo(0.9, 4);

    expect(animator.setSolo('Idle', 'base')).toBe(true);
    animator.update(0.016);
    expect(morphOf(body)).toBeCloseTo(0.2, 4);

    animator.setSolo(null);
    animator.update(0.016);
    expect(morphOf(body)).toBeCloseTo(0.9, 4);
  });

  it('FX 层不写人形骨骼，但道具与非骨骼通道照旧生效', () => {
    const root = new THREE.Group();
    root.name = 'Body';
    const arm = new THREE.Group();
    arm.name = 'khr_arm';
    const hips = new THREE.Group();
    hips.name = 'Hips';
    const prop = new THREE.Group();
    prop.name = 'khr_hat';
    hips.add(prop);
    arm.add(hips);
    root.add(arm);

    const rotated = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      Math.PI / 4
    );
    const clips: Record<string, BundleClip> = {
      turn: clip('turn', {
        curves: [
          {
            path: 'khr_arm/Hips',
            ch: 'rot',
            mode: 'linear',
            t: [0],
            v: [rotated.x, rotated.y, rotated.z, rotated.w],
          },
        ],
      }),
      identity: clip('identity', {
        curves: [
          {
            path: 'khr_arm/Hips',
            ch: 'rot',
            mode: 'linear',
            t: [0],
            v: [0, 0, 0, 1],
          },
        ],
      }),
      hideHat: clip('hideHat', {
        curves: [
          {
            path: 'khr_arm/Hips/khr_hat',
            ch: 'active',
            mode: 'step',
            t: [0],
            v: [0],
          },
        ],
      }),
    };

    const bundle = makeBundle({
      clips,
      humanoid: { Hips: 'khr_arm/Hips' },
      playables: [
        playable('base', [soloLayer('base', 'turn')]),
        playable('fx', [
          layer(
            'FX',
            'A',
            [state('A', { motion: { kind: 'clip', clip: 'identity' } })],
            { weight: 1 }
          ),
          layer(
            'Prop',
            'A',
            [state('A', { motion: { kind: 'clip', clip: 'hideHat' } })],
            { weight: 1 }
          ),
        ]),
      ],
    });
    const binder = createBinder(
      buildNodeIndex(root),
      createBindingTable(bundle)
    );
    const animator = createAnimator(bundle, binder);
    animator.update(0.016);

    // base 转 45°，FX 用 identity 想压回去 —— 人形骨骼上不生效
    expect(hips.quaternion.y).toBeCloseTo(rotated.y, 4);
    // 道具的 active 通道照常生效
    expect(prop.visible).toBe(false);
  });
});
