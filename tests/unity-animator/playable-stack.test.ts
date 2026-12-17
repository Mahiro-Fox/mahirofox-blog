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
  const arm = new THREE.Group();
  arm.name = 'khr_arm';
  const hips = new THREE.Group();
  hips.name = 'Hips';
  arm.add(hips);
  root.add(body, arm);
  return { root, body, hips };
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
  // 0.2 → 0.9 的线性斜坡：用来验证 additive 的增量是「相对第 0 帧」
  ramp: clip('ramp', {
    curves: [
      {
        path: 'BodyMesh',
        ch: 'morph',
        target: 'eye_blink',
        mode: 'linear',
        t: [0, 1],
        v: [0.2, 0.9],
      },
    ],
  }),
  // 恒定 20°（绕 X）：base 用的姿势
  rotBase: clip('rotBase', {
    curves: [
      {
        path: 'khr_arm/Hips',
        ch: 'rot',
        mode: 'linear',
        t: [0],
        v: [0.1736482, 0, 0, 0.9848078],
      },
    ],
  }),
  // 0° → 30°（绕 Y）：additive 用，第 0 帧是单位四元数
  rotAdd: clip('rotAdd', {
    curves: [
      {
        path: 'khr_arm/Hips',
        ch: 'rot',
        mode: 'linear',
        t: [0, 1],
        v: [0, 0, 0, 1, 0, 0.2588190451, 0, 0.9659258263],
      },
    ],
  }),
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
  const { root, body, hips } = sceneWithAvatar();
  const binder = createBinder(buildNodeIndex(root), createBindingTable(bundle));
  return { animator: createAnimator(bundle, binder), body, hips };
}

describe('合并控制器', () => {
  it('按原始索引独奏同名层，参数曲线按层权重合成并在释放后复位', () => {
    const first = soloLayer('Relay', 'signal', 0.5);
    const second = soloLayer('Relay', 'empty');
    first.index = 2;
    second.index = 4;
    const signal = clip('signal', {
      curves: [
        {
          path: '',
          ch: 'param',
          target: 'flag',
          mode: 'linear',
          t: [0],
          v: [1],
        },
      ],
    });
    const bundle = makeBundle({
      params: [{ name: 'flag', type: 'float', default: 0.2 }],
      clips: { signal, empty: CLIPS.empty },
      layers: [first, second],
    });
    bundle.version = 11;
    const { root } = sceneWithAvatar();
    const binder = createBinder(
      buildNodeIndex(root),
      createBindingTable(bundle)
    );
    const animator = createAnimator(bundle, binder);
    animator.update(0.016);
    expect(animator.params.get('flag')).toBeCloseTo(0.6);
    expect(animator.setSolo('Relay', 'fx', 4)).toBe(true);
    animator.update(0.016);
    expect(animator.snapshot().layers.map((l) => l.weight)).toEqual([0, 1]);
    expect(animator.params.get('flag')).toBeCloseTo(0.2);
    binder.applyClipAt(signal, 0);
    expect(root.position.toArray()).toEqual([0, 0, 0]);
    expect(root.scale.toArray()).toEqual([1, 1, 1]);
  });
});

function morphOf(body: THREE.Mesh) {
  return body.morphTargetInfluences![0];
}

describe('M6.4 姿势合成', () => {
  it('加法树的每个叶子各减首帧，主片段切换时增量连续', () => {
    const add = soloLayer('additive', 'ramp', 1, 'additive');
    add.states['additive/A'].motion = {
      kind: 'tree',
      blendType: 'Simple1D',
      param: 'Mix',
      children: ['ramp', 'v09'].map((key, i) => ({
        threshold: i,
        pos: [0, 0],
        speed: 1,
        motion: { kind: 'clip', clip: key },
      })),
    };
    const { animator, body } = setup(
      { base: soloLayer('base', 'v02'), additive: add },
      [{ name: 'Mix', type: 'float', default: 0.5 }]
    );
    animator.update(0);
    expect(morphOf(body)).toBeCloseTo(0.2);
    animator.update(0.5);
    for (const mix of [0.49, 0.5, 0.51]) {
      animator.setParam('Mix', mix);
      animator.update(0);
      expect(morphOf(body)).toBeCloseTo(0.2 + 0.35 * (1 - mix), 5);
    }
  });

  it('Direct 多个叶子同时满权重时仍受层权重控制，全部归零后释放槽位', () => {
    const fx = soloLayer('fx', 'v02', 0.5);
    fx.states['fx/A'].motion = {
      kind: 'tree',
      blendType: 'Direct',
      param: 'Amount',
      children: ['v02', 'v08'].map((key, i) => ({
        threshold: i,
        pos: [0, 0],
        speed: 1,
        directBlendParameter: 'Amount',
        motion: { kind: 'clip', clip: key },
      })),
    };
    const { animator, body } = setup({ fx }, [
      { name: 'Amount', type: 'float', default: 1 },
    ]);
    animator.update(0);
    expect(morphOf(body)).toBeCloseTo(0.25);
    animator.setParam('Amount', 0);
    animator.update(0);
    expect(morphOf(body)).toBeCloseTo(0);
  });

  it('WD Off 空状态沿用独占历史，权重归零只还原一次，重新抬权不复活旧值', () => {
    const fx = soloLayer('fx', 'v08');
    fx.states['fx/A'].transitions = [
      {
        to: 'fx/B',
        duration: 0,
        exitTime: 0,
        hasExitTime: false,
        conditions: [{ param: 'GO', mode: 'if', threshold: 0 }],
      },
    ];
    fx.states['fx/B'] = state('B', { machine: 'fx' });
    const { animator, body } = setup({ fx }, [
      { name: 'GO', type: 'bool', default: 0 },
    ]);
    animator.update(0);
    animator.setParam('GO', 1);
    animator.setPlayableWeight('fx', 0.5);
    for (let i = 0; i < 3; i++) {
      animator.update(0.1);
      expect(morphOf(body)).toBeCloseTo(0.4);
    }
    animator.setPlayableWeight('fx', 0);
    animator.update(0);
    expect(morphOf(body)).toBeCloseTo(0);
    body.morphTargetInfluences![0] = 0.3;
    animator.update(0);
    animator.setPlayableWeight('fx', 1);
    animator.update(0);
    expect(morphOf(body)).toBeCloseTo(0.3);
    expect(animator.snapshot().composited).toBe(0);
  });

  it('连续中断冻结当帧姿势，换层权重后不重复乘权或推进已冻结的片段', () => {
    const fx = soloLayer('fx', 'ramp');
    for (const [id, key] of [
      ['B', 'v09'],
      ['C', 'v02'],
      ['D', 'v08'],
    ]) {
      fx.states['fx/' + id] = state(id, {
        machine: 'fx',
        motion: { kind: 'clip', clip: key },
      });
    }
    fx.machines!.fx.anyState = ['B', 'C', 'D'].map((id, i) => ({
      to: 'fx/' + id,
      duration: 1,
      hasExitTime: false,
      exitTime: 0,
      conditions: [{ param: 'Pick', mode: 'equals', threshold: i + 1 }],
    }));
    const { animator, body } = setup({ fx }, [
      { name: 'Pick', type: 'int', default: 1 },
    ]);
    animator.update(0);
    animator.setParam('Pick', 2);
    animator.update(0.5);
    const first = (0.55 + 0.9) / 2;
    expect(morphOf(body)).toBeCloseTo(first);
    animator.setParam('Pick', 3);
    animator.setPlayableWeight('fx', 0.5);
    animator.update(0.5);
    const second = (first + 0.2) / 2;
    expect(morphOf(body)).toBeCloseTo(second * 0.5);
    animator.update(0.5);
    expect(morphOf(body)).toBeCloseTo((second + 0.8) * 0.25);
  });
});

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

  it('additive 的参考姿势是 clip 自己第 0 帧，不是骨架 bind pose', () => {
    const { animator, body } = setup({
      base: soloLayer('base', 'v04'),
      additive: soloLayer('additive', 'v09', 1, 'additive'),
    });
    animator.update(0.016);

    // clip 全程 0.9、第 0 帧也是 0.9，增量恒为 0 → 结果就是 base 的 0.4。
    // 按 bind pose(0) 当参考会得到 0.4+0.9=1.3，实测手臂会比 Unity 多转 53.8°。
    expect(morphOf(body)).toBeCloseTo(0.4, 4);
  });

  it('additive 加的是「第 0 帧之后」的增量', () => {
    const { animator, body } = setup({
      base: soloLayer('base', 'v04'),
      additive: soloLayer('additive', 'ramp', 0.5, 'additive'),
    });
    animator.update(0.5);

    // ramp 在 t=0.5 是 0.55，增量 0.55 − 0.2 = 0.35，×0.5 叠到 0.4 上
    expect(morphOf(body)).toBeCloseTo(0.575, 3);
  });

  it('additive 的旋转按父空间预乘（delta ∘ 已有值）', () => {
    const { animator, hips } = setup({
      base: soloLayer('base', 'rotBase'),
      additive: soloLayer('additive', 'rotAdd', 1, 'additive'),
    });
    animator.update(0.5);

    // base 20°(X)；additive 在 t=0.5 是 15°(Y)，参考 0° → delta 15°(Y)
    const base = new THREE.Quaternion(0.1736482, 0, 0, 0.9848078);
    const delta = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      Math.PI / 12
    );
    const expected = delta.clone().multiply(base);
    const got = hips.quaternion;
    expect(Math.abs(got.dot(expected))).toBeGreaterThan(0.9999);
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
