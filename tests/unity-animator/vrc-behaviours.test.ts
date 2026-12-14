import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  createAnimator,
  type AnimatorOptions,
} from '@/lib/unity-animator/animator';
import { createBinder } from '@/lib/unity-animator/binder';
import { createBindingTable } from '@/lib/unity-animator/bindings';
import { buildNodeIndex } from '@/lib/unity-animator/bundle';
import type {
  BundleClip,
  BundleLayer,
  BundleParam,
} from '@/lib/unity-animator/types';
import { clip, layer, makeBundle, playable, state } from './fixtures';

const CLIPS: Record<string, BundleClip> = {
  empty: clip('empty', { duration: 0, loop: false }),
};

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

function setup(
  playables: Record<string, BundleLayer[]>,
  params: BundleParam[] = [],
  options: AnimatorOptions = {}
) {
  const bundle = makeBundle({
    params,
    clips: CLIPS,
    playables: Object.entries(playables).map(([id, layers]) =>
      playable(id, layers)
    ),
  });
  const { root, body } = sceneWithAvatar();
  const binder = createBinder(buildNodeIndex(root), createBindingTable(bundle));
  return { animator: createAnimator(bundle, binder, options), body };
}

/** 两层同类 state 的空壳层，权重可以从快照里读 */
function emptyLayer(name: string, weight = 1): BundleLayer {
  return layer(
    name,
    'A',
    [state('A', { motion: { kind: 'clip', clip: 'empty' } })],
    { weight }
  );
}

function layerWeight(
  animator: ReturnType<typeof createAnimator>,
  playableId: string,
  index: number
) {
  return animator
    .snapshot()
    .layers.filter((item) => item.playable === playableId)[index]?.weight;
}

describe('VRC 行为：层权重', () => {
  it('setLayerWeight 无 duration 时立即生效，且只改指到的那一层', () => {
    const { animator } = setup({ fx: [emptyLayer('A'), emptyLayer('B')] });
    animator.update(0.016);

    expect(animator.setLayerWeight('FX', 1, 0.25)).toBe(true);
    expect(layerWeight(animator, 'fx', 0)).toBe(1);
    expect(layerWeight(animator, 'fx', 1)).toBe(0.25);
  });

  it('setLayerWeight 带 duration 时线性淡入，中途是插值', () => {
    const { animator } = setup({ fx: [emptyLayer('A'), emptyLayer('B')] });
    animator.update(0.016);

    // 1 → 0.2，0.5 秒到位：速率 1.6 单位/秒，0.25 秒后是 0.6
    animator.setLayerWeight('FX', 1, 0.2, 0.5);
    animator.update(0.25);
    expect(layerWeight(animator, 'fx', 1)).toBeCloseTo(0.6, 3);

    animator.update(0.25);
    expect(layerWeight(animator, 'fx', 1)).toBeCloseTo(0.2, 3);

    // 到位后不再漂移
    animator.update(0.5);
    expect(layerWeight(animator, 'fx', 1)).toBeCloseTo(0.2, 3);
  });

  it('层号或播放层写错时返回 false，不写快照', () => {
    const { animator } = setup({ fx: [emptyLayer('A')] });
    expect(animator.setLayerWeight('FX', 3, 0.5)).toBe(false);
    expect(animator.setLayerWeight('Gesture', 0, 0.5)).toBe(false);
    expect(layerWeight(animator, 'fx', 0)).toBe(1);
  });

  it('VRCAnimatorLayerControl（行为）进 state 时改层权重', () => {
    const fx = layer('GATE', 'INIT', [
      state('INIT', {
        motion: { kind: 'clip', clip: 'empty' },
        transitions: [
          {
            to: 'GATE/PLAY',
            duration: 0,
            hasExitTime: false,
            exitTime: 0,
            conditions: [{ param: 'PLAY', mode: 'if', threshold: 0 }],
          },
        ],
      }),
      state('PLAY', {
        motion: { kind: 'clip', clip: 'empty' },
        behaviours: [
          {
            kind: 'setLayerWeight',
            on: 'enter',
            playable: 'FX',
            layer: 1,
            weight: 0,
            duration: 0,
          },
        ],
      }),
    ]);

    const { animator } = setup({ fx: [fx, emptyLayer('B', 1)] }, [
      { name: 'PLAY', type: 'bool', default: 0 },
    ]);

    animator.update(0.016);
    expect(layerWeight(animator, 'fx', 1)).toBe(1);

    animator.setParam('PLAY', 1);
    animator.update(0.016);
    expect(layerWeight(animator, 'fx', 1)).toBe(0);
    // 认得出的行为不该再记到「未实现」里
    expect(animator.ignored().setLayerWeight).toBeUndefined();
  });
});

describe('VRC 行为：参数驱动', () => {
  const params: BundleParam[] = [
    { name: 'SRC', type: 'float', default: 0 },
    { name: 'COPY', type: 'float', default: 0 },
    { name: 'ADD', type: 'float', default: 0 },
    { name: 'GO', type: 'bool', default: 0 },
  ];

  function gateBehaviours() {
    return layer('GATE', 'INIT', [
      state('INIT', {
        motion: { kind: 'clip', clip: 'empty' },
        transitions: [
          {
            to: 'GATE/ON',
            duration: 0,
            hasExitTime: false,
            exitTime: 0,
            conditions: [{ param: 'GO', mode: 'if', threshold: 0 }],
          },
        ],
      }),
      state('ON', {
        motion: { kind: 'clip', clip: 'empty' },
        behaviours: [
          {
            kind: 'setParams',
            on: 'enter',
            params: [
              { name: 'COPY', op: 'copy', value: 0, source: 'SRC' },
              { name: 'ADD', op: 'add', value: 2 },
              { name: 'SYNC', op: 'set', value: 1 },
            ],
          },
        ],
      }),
    ]);
  }

  it('copy 取源参数的当前值，add 在原值上累加', () => {
    const { animator } = setup({ fx: [gateBehaviours()] }, params);
    animator.setParam('SRC', 0.73);
    animator.setParam('ADD', 1);

    animator.setParam('GO', 1);
    animator.update(0.016);

    expect(animator.params.get('COPY')).toBeCloseTo(0.73, 5);
    expect(animator.params.get('ADD')).toBeCloseTo(3, 5);
    expect(animator.params.get('SYNC')).toBe(1);
  });

  it('参数驱动链路能被状态检查器看到（同一帧内生效）', () => {
    const { animator } = setup({ fx: [gateBehaviours()] }, params);
    animator.setParam('SRC', 0.4);
    animator.setParam('GO', 1);
    animator.update(0.016);

    const snap = animator.snapshot();
    expect(snap.params.COPY).toBeCloseTo(0.4, 5);
    expect(snap.params.SYNC).toBe(1);
    expect(animator.ignored()['setParams:copy(noSource)']).toBeUndefined();
  });
});

describe('VRC 行为：播放层权重淡入', () => {
  it('0.5 秒的 blendDuration 会让权重沿途经过中间值', () => {
    const params: BundleParam[] = [{ name: 'GO', type: 'bool', default: 0 }];
    const fx = layer('ACTION', 'INIT', [
      state('INIT', {
        motion: { kind: 'clip', clip: 'empty' },
        transitions: [
          {
            to: 'ACTION/PLAY',
            duration: 0,
            hasExitTime: false,
            exitTime: 0,
            conditions: [{ param: 'GO', mode: 'if', threshold: 0 }],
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
            duration: 0.5,
          },
        ],
      }),
    ]);

    const { animator } = setup(
      { action: [emptyLayer('A', 1)], fx: [fx] },
      params
    );
    animator.update(0.016);
    // Action 播放层默认权重是 0（koharu 的 26 个 Action:1:0.5 就是把它抬起来）
    expect(
      animator.snapshot().playables.find((item) => item.id === 'action')?.weight
    ).toBe(0);

    animator.setParam('GO', 1);
    animator.update(0.016);
    // 行为在 tick 之后执行，所以这一帧只把速率排上，权重还是 0
    const actionWeight = () =>
      animator.snapshot().playables.find((item) => item.id === 'action')
        ?.weight;
    expect(actionWeight()).toBe(0);

    // 1 / 0.5s = 2 单位每秒：0.1 秒后 0.2，再接 0.2 秒到 0.6
    animator.update(0.1);
    expect(actionWeight()).toBeCloseTo(0.2, 2);

    animator.update(0.2);
    expect(actionWeight()).toBeCloseTo(0.6, 2);

    animator.update(0.3);
    expect(actionWeight()).toBe(1);
  });
});

describe('VRChat 客户端门控：没有动作在播时 Action 播放层归 0', () => {
  const gate = { actionGateParams: ['VRCEmote'] };

  it('VRCEmote 归 0 后 Action 权重淡出到 0（控制器自己出不来的那条路）', () => {
    const { animator } = setup(
      { action: [emptyLayer('A', 1)], fx: [emptyLayer('B', 1)] },
      [{ name: 'VRCEmote', type: 'int', default: 0 }],
      gate
    );
    animator.setParam('VRCEmote', 20);
    animator.setPlayableWeight('action', 1);
    animator.update(0.016);
    expect(
      animator.snapshot().playables.find((item) => item.id === 'action')?.weight
    ).toBe(1);

    animator.setParam('VRCEmote', 0);
    animator.update(0.25);
    const mid = animator
      .snapshot()
      .playables.find((item) => item.id === 'action')?.weight;
    expect(mid).toBeGreaterThan(0.2);
    expect(mid).toBeLessThan(0.9);

    animator.update(0.4);
    expect(
      animator.snapshot().playables.find((item) => item.id === 'action')?.weight
    ).toBe(0);
  });

  it('门控期间拒绝把 Action 再抬起来（Prepare standing 被重入也不会抖）', () => {
    const { animator } = setup(
      { action: [emptyLayer('A', 1)], fx: [emptyLayer('B', 1)] },
      [{ name: 'VRCEmote', type: 'int', default: 0 }],
      gate
    );
    // 默认 VRCEmote=0：行为里的「抬到 1」必须被拒
    expect(animator.setPlayableWeight('action', 1)).toBe(false);
    animator.update(0.016);
    expect(
      animator.snapshot().playables.find((item) => item.id === 'action')?.weight
    ).toBe(0);
    expect(animator.ignored().actionGate).toBe(1);

    // 真在播 emote 时才允许
    animator.setParam('VRCEmote', 20);
    expect(animator.setPlayableWeight('action', 1, 0.5)).toBe(true);
  });

  it('不传 actionGateParams 就完全按控制器逻辑跑', () => {
    const { animator } = setup(
      { action: [emptyLayer('A', 1)], fx: [emptyLayer('B', 1)] },
      [{ name: 'VRCEmote', type: 'int', default: 0 }]
    );
    animator.setPlayableWeight('action', 1);
    animator.update(0.016);
    expect(
      animator.snapshot().playables.find((item) => item.id === 'action')?.weight
    ).toBe(1);
    animator.update(1);
    expect(
      animator.snapshot().playables.find((item) => item.id === 'action')?.weight
    ).toBe(1);
  });

  it('AFK 也算「动作在播」：只认 VRCEmote 会把 AFK 的全身动作一起拒掉', () => {
    const params = [
      { name: 'VRCEmote' as const, type: 'int' as const, default: 0 },
      { name: 'AFK' as const, type: 'bool' as const, default: 0 },
    ];
    const emoteOnly = setup(
      { action: [emptyLayer('A', 1)], fx: [emptyLayer('B', 1)] },
      params,
      { actionGateParams: ['VRCEmote'] }
    );
    emoteOnly.animator.setParam('AFK', 1);
    // 旧口径（只认 VRCEmote）：AFK 打开后仍被拒，身体停在 base 的站姿
    expect(emoteOnly.animator.setPlayableWeight('action', 1, 0.1)).toBe(false);
    expect(emoteOnly.animator.ignored().actionGate).toBe(1);

    const both = setup(
      { action: [emptyLayer('A', 1)], fx: [emptyLayer('B', 1)] },
      params,
      { actionGateParams: ['VRCEmote', 'AFK'] }
    );
    both.animator.setParam('AFK', 1);
    expect(both.animator.setPlayableWeight('action', 1, 0.1)).toBe(true);
    both.animator.update(0.2);
    expect(
      both.animator.snapshot().playables.find((item) => item.id === 'action')
        ?.weight
    ).toBe(1);

    // AFK 关掉、VRCEmote 也还是 0：两条链路都不在播，重新门控
    both.animator.setParam('AFK', 0);
    both.animator.update(0.6);
    expect(
      both.animator.snapshot().playables.find((item) => item.id === 'action')
        ?.weight
    ).toBe(0);
  });

  it('收尾动画还在播时不许掐权重（AFK 退出的身体动画靠这条）', () => {
    // 复刻 koharu：In AFK --AFK ifNot--> Exit Motion（4 s 的 afk_out）--hasExitTime 1--> IDLE
    const action = layer('A', 'In AFK', [
      state('In AFK', {
        motion: { kind: 'clip', clip: 'empty' },
        transitions: [
          {
            to: 'A/Exit Motion',
            duration: 0.25,
            hasExitTime: false,
            exitTime: 0,
            conditions: [{ param: 'AFK', mode: 'ifNot', threshold: 0 }],
          },
        ],
      }),
      state('Exit Motion', {
        motion: { kind: 'clip', clip: 'empty' },
        transitions: [
          {
            to: 'A/IDLE',
            duration: 0,
            hasExitTime: true,
            exitTime: 1,
            conditions: [{ param: 'Dummy', mode: 'ifNot', threshold: 0 }],
          },
        ],
      }),
      state('IDLE'),
    ]);
    const { animator } = setup(
      { action: [action], fx: [emptyLayer('B', 1)] },
      [
        { name: 'VRCEmote', type: 'int', default: 0 },
        { name: 'AFK', type: 'bool', default: 0 },
      ],
      { actionGateParams: ['VRCEmote', 'AFK'] }
    );

    animator.setParam('AFK', 1);
    animator.setPlayableWeight('action', 1);
    animator.update(0.016);
    expect(
      animator.snapshot().playables.find((item) => item.id === 'action')?.weight
    ).toBe(1);

    // AFK 关掉：状态机进到收尾 state，出口条件成立 → 门控不能收权
    animator.setParam('AFK', 0);
    animator.update(0.2);
    const actionWeight = () =>
      animator.snapshot().playables.find((item) => item.id === 'action')
        ?.weight;
    expect(actionWeight()).toBe(1);
    animator.update(2);
    expect(actionWeight()).toBe(1);
  });

  it('状态卡死（出口条件全不成立）时门控照样收权', () => {
    const action = layer('A', 'STUCK', [
      state('STUCK', {
        transitions: [
          {
            to: 'A/NEXT',
            duration: 0,
            hasExitTime: false,
            exitTime: 0,
            conditions: [{ param: 'VRCEmote', mode: 'equals', threshold: 20 }],
          },
        ],
      }),
      state('NEXT'),
    ]);
    const { animator } = setup(
      { action: [action], fx: [emptyLayer('B', 1)] },
      [
        { name: 'VRCEmote', type: 'int', default: 0 },
        { name: 'AFK', type: 'bool', default: 0 },
      ],
      { actionGateParams: ['VRCEmote', 'AFK'] }
    );

    animator.setParam('AFK', 1);
    animator.setPlayableWeight('action', 1);
    animator.update(0.016);
    expect(
      animator.snapshot().playables.find((item) => item.id === 'action')?.weight
    ).toBe(1);

    animator.setParam('AFK', 0);
    animator.update(0.6);
    expect(
      animator.snapshot().playables.find((item) => item.id === 'action')?.weight
    ).toBe(0);
  });
});
