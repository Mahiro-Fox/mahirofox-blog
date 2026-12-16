import { describe, expect, it } from 'vitest';
import { createParams } from '@/lib/unity-animator/params';
import {
  createLayerRuntime,
  type LayerHost,
} from '@/lib/unity-animator/state-machine';
import type {
  BundleClip,
  BundleLayer,
  BundleParam,
} from '@/lib/unity-animator/types';
import { runVrcBehaviours } from '@/lib/unity-animator/vrc-behaviours';
import { clip, layer, makeBundle, state } from './fixtures';

const HAT_PARAMS: BundleParam[] = [
  { name: 'HAT_ENABLE', type: 'bool', default: 0 },
  { name: 'GO', type: 'bool', default: 0 },
  { name: 'POP', type: 'trigger', default: 0 },
  { name: 'FLAG', type: 'bool', default: 0 },
];

const HAT_CLIPS: Record<string, BundleClip> = {
  empty: clip('empty', { duration: 0, loop: false }),
  hat_on: clip('hat_on', { duration: 0, loop: false }),
  hat_off: clip('hat_off', { duration: 0, loop: false }),
};

/** 复刻 koharu 的 Hat 层：INIT 按 HAT_ENABLE 分流，之后两个状态互切 */
function hatLayer(): BundleLayer {
  return layer('Hat', 'INIT', [
    state('INIT', {
      motion: { kind: 'clip', clip: 'empty' },
      transitions: [
        {
          to: 'Hat/HAT ON',
          duration: 0,
          hasExitTime: false,
          exitTime: 0.75,
          conditions: [{ param: 'HAT_ENABLE', mode: 'if', threshold: 0 }],
        },
        {
          to: 'Hat/HAT OFF',
          duration: 0,
          hasExitTime: false,
          exitTime: 0.75,
          conditions: [{ param: 'HAT_ENABLE', mode: 'ifNot', threshold: 0 }],
        },
      ],
    }),
    state('HAT ON', {
      motion: { kind: 'clip', clip: 'hat_on' },
      transitions: [
        {
          to: 'Hat/HAT OFF',
          duration: 0,
          hasExitTime: false,
          exitTime: 0.75,
          conditions: [{ param: 'HAT_ENABLE', mode: 'ifNot', threshold: 0 }],
        },
      ],
    }),
    state('HAT OFF', {
      motion: { kind: 'clip', clip: 'hat_off' },
      transitions: [
        {
          to: 'Hat/HAT ON',
          duration: 0,
          hasExitTime: false,
          exitTime: 0.75,
          conditions: [{ param: 'HAT_ENABLE', mode: 'if', threshold: 0 }],
        },
      ],
    }),
  ]);
}

function setup(params: BundleParam[] = HAT_PARAMS, clips = HAT_CLIPS) {
  const bundle = makeBundle({ params, clips });
  const store = createParams(bundle);
  const host: LayerHost = {
    onEnter: runVrcBehaviours,
    clip: (key) => clips[key] ?? null,
    getParam: (name) => store.get(name),
    setParam: (name, value) => store.set(name, value),
    consumeTrigger: (name) => store.consumeTrigger(name),
  };
  return { store, host };
}

describe('Hat 链路（HAT_ENABLE）', () => {
  it('初始 HAT_ENABLE=false 时进入 HAT OFF', () => {
    const { host } = setup();
    const runtime = createLayerRuntime(hatLayer());

    const out = runtime.update(0.016, host, 1);

    expect(runtime.snapshot().stateName).toBe('HAT OFF');
    expect(out).toHaveLength(1);
    expect(out[0].clip.name).toBe('hat_off');
    expect(out[0].weight).toBe(1);
  });

  it('初始 HAT_ENABLE=true 时进入 HAT ON', () => {
    const { store, host } = setup();
    store.set('HAT_ENABLE', 1);
    const runtime = createLayerRuntime(hatLayer());

    const out = runtime.update(0.016, host, 1);

    expect(runtime.snapshot().stateName).toBe('HAT ON');
    expect(out.at(0)?.clip.name).toBe('hat_on');
  });

  it('开着能关、关着能开（双向切换）', () => {
    const { store, host } = setup();
    const runtime = createLayerRuntime(hatLayer());

    runtime.update(0.016, host, 1);
    expect(runtime.snapshot().stateName).toBe('HAT OFF');

    store.set('HAT_ENABLE', 1);
    runtime.update(0.016, host, 1);
    expect(runtime.snapshot().stateName).toBe('HAT ON');

    store.set('HAT_ENABLE', 0);
    runtime.update(0.016, host, 1);
    expect(runtime.snapshot().stateName).toBe('HAT OFF');
  });

  it('不会卡在同一状态里反复自转移', () => {
    const { store, host } = setup();
    store.set('HAT_ENABLE', 1);
    const runtime = createLayerRuntime(hatLayer());

    runtime.update(0.016, host, 1);
    const afterFirst = runtime.snapshot();
    // 时钟推进跨过多个 tick，状态与归一化时间都应继续向前，而不是每帧被重置为 0
    runtime.update(0.2, host, 1);
    runtime.update(0.2, host, 1);
    expect(runtime.snapshot().stateName).toBe(afterFirst.stateName);
    expect(runtime.snapshot().normalized).toBeGreaterThan(0);
  });
});

describe('状态机时间与 exit time', () => {
  const clip1s = {
    walk: clip('walk', { duration: 1, loop: true }),
    next: clip('next', { duration: 1 }),
  };

  function layerWithExit(exitTime: number, duration = 0): BundleLayer {
    return layer('L', 'A', [
      state('A', {
        motion: { kind: 'clip', clip: 'walk' },
        transitions: [
          {
            to: 'L/B',
            duration,
            hasExitTime: true,
            exitTime,
            conditions: [{ param: 'GO', mode: 'if', threshold: 0 }],
          },
        ],
      }),
      state('B', { motion: { kind: 'clip', clip: 'next' } }),
    ]);
  }

  it('未到 exit time 前不转移，到点后转移', () => {
    const { store, host } = setup(HAT_PARAMS, clip1s);
    store.set('GO', 1);
    const runtime = createLayerRuntime(layerWithExit(0.75));

    runtime.update(0.5, host, 1);
    expect(runtime.snapshot().stateName).toBe('A');
    expect(runtime.snapshot().normalized).toBeCloseTo(0.5, 3);

    runtime.update(0.3, host, 1);
    expect(runtime.snapshot().stateName).toBe('B');
  });

  it('hasExitTime 为假时只看条件', () => {
    const { store, host } = setup(HAT_PARAMS, clip1s);
    store.set('GO', 1);
    const runtime = createLayerRuntime(
      layer('L', 'A', [
        state('A', {
          motion: { kind: 'clip', clip: 'walk' },
          transitions: [
            {
              to: 'L/B',
              duration: 0,
              hasExitTime: false,
              exitTime: 0.75,
              conditions: [{ param: 'GO', mode: 'if', threshold: 0 }],
            },
          ],
        }),
        state('B', { motion: { kind: 'clip', clip: 'next' } }),
      ])
    );

    runtime.update(0.001, host, 1);
    expect(runtime.snapshot().stateName).toBe('B');
  });

  it('crossfade 期间两段 clip 的权重按 elapsed/duration 线性交接', () => {
    const { store, host } = setup(HAT_PARAMS, clip1s);
    store.set('GO', 1);
    const runtime = createLayerRuntime(layerWithExit(0, 0.5));

    runtime.update(0.1, host, 1);
    expect(runtime.snapshot().stateName).toBe('B');
    expect(runtime.snapshot().transition?.progress).toBeCloseTo(0, 3);

    const mid = runtime.update(0.25, host, 1);
    expect(mid).toHaveLength(2);
    expect(mid[0].clip.name).toBe('walk');
    expect(mid[0].weight).toBeCloseTo(0.5, 3);
    expect(mid[1].clip.name).toBe('next');
    expect(mid[1].weight).toBeCloseTo(0.5, 3);

    const done = runtime.update(0.25, host, 1);
    expect(done).toHaveLength(1);
    expect(done[0].weight).toBeCloseTo(1, 3);
    expect(runtime.snapshot().transition).toBeNull();
  });

  it('层权重乘进每一段贡献', () => {
    const { host } = setup(HAT_PARAMS, clip1s);
    const runtime = createLayerRuntime(layerWithExit(0));
    const out = runtime.update(0.5, host, 0.4);
    expect(out[0].weight).toBeCloseTo(0.4, 4);
  });

  it.each([1, 2.5])('一次跨越出口 %s 时按累计圈数转移', (exit) => {
    const { store, host } = setup(HAT_PARAMS, clip1s);
    store.set('GO', 1);
    const runtime = createLayerRuntime(layerWithExit(exit));
    runtime.update(exit - 0.01, host, 1);
    expect(runtime.snapshot().stateName).toBe('A');
    runtime.update(0.2, host, 1);
    expect(runtime.snapshot().stateName).toBe('B');
  });

  it('错过循环内的条件窗口，下一圈跨过同一位置后才触发', () => {
    const { store, host } = setup(HAT_PARAMS, clip1s);
    const runtime = createLayerRuntime(layerWithExit(0.75));
    runtime.update(0.8, host, 1);
    store.set('GO', 1);
    runtime.update(0.1, host, 1);
    expect(runtime.snapshot().stateName).toBe('A');
    runtime.update(0.9, host, 1);
    expect(runtime.snapshot().stateName).toBe('B');
  });

  it('倒放从尾部开始，取模不产生负数，跨越整圈可以退出', () => {
    const { store, host } = setup(HAT_PARAMS, clip1s);
    const item = layerWithExit(2);
    item.states['L/A'].speed = -1;
    const runtime = createLayerRuntime(item);
    store.set('GO', 1);
    expect(runtime.update(0, host, 1)[0].time).toBe(1);
    expect(runtime.update(1.25, host, 1)[0].time).toBeCloseTo(0.75);
    expect(runtime.snapshot().normalized).toBeCloseTo(1.25);
    runtime.update(0.75, host, 1);
    expect(runtime.snapshot().stateName).toBe('B');
  });

  it('v10 按源片段时长换算过渡，目标从 offset 推进，淡入时跨过出口不会卡住', () => {
    const { store, host } = setup(HAT_PARAMS, {
      walk: clip('walk', { duration: 2 }),
      next: clip('next'),
    });
    store.set('GO', 1);
    const item = layerWithExit(0, 0.25);
    Object.assign(item.states['L/A'].transitions[0], {
      hasFixedDuration: false,
      offset: 0.8,
    });
    item.states['L/B'].transitions.push({
      to: 'L/A',
      duration: 0,
      hasExitTime: true,
      exitTime: 1,
      conditions: [],
    });
    const runtime = createLayerRuntime(item);
    runtime.update(0.1, host, 1);
    const mid = runtime.update(0.25, host, 1);
    expect(mid[0].time).toBeCloseTo(0.35);
    expect(mid[1].weight).toBeCloseTo(0.5);
    expect(mid[1].time).toBeCloseTo(0.05);
    runtime.update(0.25, host, 1);
    expect(runtime.snapshot().stateName).toBe('A');
  });

  it('全嵌套树按活动叶子时长同步相位，切换参数不重算历史时间', () => {
    const { host, store } = setup(
      [{ name: 'mix', type: 'float', default: 0.5 }],
      {
        slow: clip('slow', { duration: 2 }),
        fast: clip('fast', { duration: 1 }),
      }
    );
    const item = layerWithExit(1);
    item.states['L/A'].motion = {
      kind: 'tree',
      blendType: 'Simple1D',
      param: 'mix',
      children: [
        {
          threshold: 0,
          pos: [0, 0],
          speed: 2,
          motion: {
            kind: 'tree',
            blendType: 'Simple1D',
            param: 'mix',
            children: [
              {
                threshold: 0,
                pos: [0, 0],
                speed: 0.5,
                motion: { kind: 'clip', clip: 'slow' },
              },
              {
                threshold: 1,
                pos: [0, 0],
                speed: 0.5,
                motion: { kind: 'clip', clip: 'fast' },
              },
            ],
          },
        },
      ],
    };
    const runtime = createLayerRuntime(item);
    const out = runtime.update(0.75, host, 1);
    expect(out.map((s) => s.time)).toEqual([1, 0.5]);
    store.set('mix', 1);
    expect(runtime.update(0.1, host, 1)[0].time).toBeCloseTo(0.6);
  });

  it('零速叶子锁在自身偏移，状态速率为零时仍可调周期参数', () => {
    const { host, store } = setup(
      [{ name: 'phase', type: 'float', default: 0.25 }],
      clip1s
    );
    const item = layerWithExit(1);
    const a = item.states['L/A'];
    a.speed = 0;
    a.cycleOffsetParam = 'phase';
    a.motion = {
      kind: 'tree',
      blendType: 'Simple1D',
      param: 'phase',
      children: [
        {
          threshold: 0,
          pos: [0, 0],
          speed: 0,
          cycleOffset: 0.3,
          motion: { kind: 'clip', clip: 'walk' },
        },
        {
          threshold: 1,
          pos: [0, 0],
          speed: 1,
          motion: { kind: 'clip', clip: 'next' },
        },
      ],
    };
    const runtime = createLayerRuntime(item);
    expect(runtime.update(1, host, 1).map((s) => s.time)).toEqual([0.3, 0.25]);
    store.set('phase', 0.75);
    expect(runtime.update(2, host, 1).map((s) => s.time)).toEqual([0.3, 0.75]);
  });
});

describe('子状态机（Input Converter 形态）', () => {
  const EMPOTE_PARAMS: BundleParam[] = [
    { name: 'G', type: 'int', default: 0 },
    { name: 'SEL', type: 'int', default: -1 },
  ];

  /** 复刻 koharu 的 INPUT CONVERTER：INIT 进口袋 → 状态 exit → 机器转移 → 机器入口转移重新挑 */
  function converterLayer(): BundleLayer {
    return layer(
      'IC',
      'INIT',
      [
        state('INIT', {
          transitions: [
            {
              to: 'IC/E0',
              duration: 0,
              hasExitTime: false,
              exitTime: 0,
              conditions: [{ param: 'G', mode: 'equals', threshold: 0 }],
            },
            {
              to: 'IC/E3',
              duration: 0,
              hasExitTime: false,
              exitTime: 0,
              conditions: [{ param: 'G', mode: 'equals', threshold: 3 }],
            },
          ],
        }),
        state('E0', {
          machine: 'IC/EMOTE',
          behaviours: [
            {
              kind: 'setParams',
              on: 'enter',
              params: [{ name: 'SEL', op: 'set', value: 0 }],
            },
          ],
          transitions: [
            {
              to: '',
              exit: true,
              duration: 0,
              hasExitTime: false,
              exitTime: 0,
              conditions: [{ param: 'G', mode: 'notEqual', threshold: 0 }],
            },
          ],
        }),
        state('E3', {
          machine: 'IC/EMOTE',
          behaviours: [
            {
              kind: 'setParams',
              on: 'enter',
              params: [{ name: 'SEL', op: 'set', value: 3 }],
            },
          ],
          transitions: [
            {
              to: '',
              exit: true,
              duration: 0,
              hasExitTime: false,
              exitTime: 0,
              conditions: [{ param: 'G', mode: 'notEqual', threshold: 3 }],
            },
          ],
        }),
      ],
      {
        machines: {
          'IC/EMOTE': {
            name: 'EMOTE',
            parent: 'IC',
            default: 'IC/E0',
            entries: [
              {
                to: 'IC/E0',
                duration: 0,
                hasExitTime: false,
                exitTime: 0,
                conditions: [{ param: 'G', mode: 'equals', threshold: 0 }],
              },
              {
                to: 'IC/E3',
                duration: 0,
                hasExitTime: false,
                exitTime: 0,
                conditions: [{ param: 'G', mode: 'equals', threshold: 3 }],
              },
            ],
            anyState: [],
            exits: [
              {
                to: 'IC/E0',
                toMachine: 'IC/EMOTE',
                duration: 0,
                hasExitTime: false,
                exitTime: 0,
                conditions: [],
              },
            ],
          },
        },
      }
    );
  }

  it('按入口转移挑初始 state，并执行它的行为', () => {
    const { store, host } = setup(EMPOTE_PARAMS, HAT_CLIPS);
    const runtime = createLayerRuntime(converterLayer());

    runtime.update(0.016, host, 0);

    expect(runtime.snapshot().stateName).toBe('E0');
    expect(runtime.snapshot().machine).toBe('IC/EMOTE');
    expect(store.get('SEL')).toBe(0);
  });

  it('状态 exit → 机器转移 → 另一台机器的入口转移（手势变化重选）', () => {
    const { store, host } = setup(EMPOTE_PARAMS, HAT_CLIPS);
    const runtime = createLayerRuntime(converterLayer());

    runtime.update(0.016, host, 0);
    expect(store.get('SEL')).toBe(0);

    store.set('G', 3);
    runtime.update(0.016, host, 0);

    expect(runtime.snapshot().stateName).toBe('E3');
    expect(store.get('SEL')).toBe(3);
  });

  /**
   * koharu 的 Gesture 是「机器 exit-up」形态：state 的 exit 先落到机器节点上的
   * `exit: true` 转移，再回到根机器的入口转移，重新按参数挑一次。少了这一步，
   * 手指永远停在 Neutral（M3 真机就是这个症状）。
   */
  function gestureLayer(): BundleLayer {
    return layer(
      'Hand L',
      'SET0/N',
      [
        state('SET0/N', {
          machine: 'Hand L/SET0',
          transitions: [
            {
              to: '',
              exit: true,
              duration: 0,
              hasExitTime: false,
              exitTime: 0,
              conditions: [{ param: 'G', mode: 'notEqual', threshold: 0 }],
            },
          ],
        }),
        state('SET0/F', {
          machine: 'Hand L/SET0',
          transitions: [
            {
              to: '',
              exit: true,
              duration: 0,
              hasExitTime: false,
              exitTime: 0,
              conditions: [{ param: 'G', mode: 'notEqual', threshold: 1 }],
            },
          ],
        }),
      ],
      {
        machines: {
          'Hand L': {
            name: 'Hand L',
            default: 'Hand L/SET0/N',
            entries: [
              {
                to: 'Hand L/SET0/N',
                toMachine: 'Hand L/SET0',
                duration: 0,
                hasExitTime: false,
                exitTime: 0,
                conditions: [{ param: 'SET', mode: 'equals', threshold: 0 }],
              },
            ],
            anyState: [],
            exits: [],
          },
          'Hand L/SET0': {
            name: 'SET0',
            parent: 'Hand L',
            default: 'Hand L/SET0/N',
            entries: [
              {
                to: 'Hand L/SET0/N',
                duration: 0,
                hasExitTime: false,
                exitTime: 0,
                conditions: [{ param: 'G', mode: 'equals', threshold: 0 }],
              },
              {
                to: 'Hand L/SET0/F',
                duration: 0,
                hasExitTime: false,
                exitTime: 0,
                conditions: [{ param: 'G', mode: 'equals', threshold: 1 }],
              },
            ],
            anyState: [],
            // 机器节点自己的 exit-up：退出到上层，让根机器重新走入口转移
            exits: [
              {
                to: '',
                exit: true,
                duration: 0,
                hasExitTime: false,
                exitTime: 0,
                conditions: [],
              },
            ],
          },
        },
      }
    );
  }

  it.each(['根机器', '子机器'])(
    '%s Exit 重选手势时保留源转移的 0.1 秒混合',
    (route) => {
      const hand = gestureLayer();
      const neutral = hand.states['Hand L/SET0/N'];
      const fist = hand.states['Hand L/SET0/F'];
      if (route === '根机器') {
        hand.machines[hand.root].entries = hand.machines['Hand L/SET0'].entries;
        neutral.machine = hand.root;
        fist.machine = hand.root;
      }
      neutral.motion = { kind: 'clip', clip: 'idle' };
      fist.motion = { kind: 'clip', clip: 'fist' };
      fist.timeParam = 'GestureLeftWeight';
      neutral.transitions[0].duration = 0.1;
      fist.transitions[0].duration = 0.1;
      const { store, host } = setup(
        [
          { name: 'G', type: 'int', default: 0 },
          { name: 'SET', type: 'int', default: 0 },
          { name: 'GestureLeftWeight', type: 'float', default: 1 },
        ],
        {
          idle: clip('idle', { duration: 0 }),
          fist: clip('fist', { duration: 1, loop: false }),
        }
      );
      const runtime = createLayerRuntime(hand);
      runtime.update(0, host, 1);
      store.set('G', 1);
      runtime.update(0, host, 1);
      const halfway = runtime.update(0.05, host, 1);
      expect(halfway.map((c) => [c.clip.name, c.weight])).toEqual([
        ['idle', 0.5],
        ['fist', 0.5],
      ]);
      expect(halfway[1].time).toBe(1);
      runtime.update(0.05, host, 1);
      store.set('G', 0);
      runtime.update(0, host, 1);
      expect(
        runtime.update(0.05, host, 1).map((c) => [c.clip.name, c.weight])
      ).toEqual([
        ['fist', 0.5],
        ['idle', 0.5],
      ]);
      expect(runtime.update(0.05, host, 1)[0].clip.name).toBe('idle');
    }
  );

  it('机器 exit-up 后重跑父机器入口转移（手势能来回切）', () => {
    const { store, host } = setup(
      [
        { name: 'G', type: 'int', default: 0 },
        { name: 'SET', type: 'int', default: 0 },
      ],
      HAT_CLIPS
    );
    const runtime = createLayerRuntime(gestureLayer());

    runtime.update(0.016, host, 1);
    expect(runtime.snapshot().stateName).toBe('SET0/N');
    expect(runtime.snapshot().machine).toBe('Hand L/SET0');

    store.set('G', 1);
    runtime.update(0.016, host, 1);
    expect(runtime.snapshot().stateName).toBe('SET0/F');

    store.set('G', 0);
    runtime.update(0.016, host, 1);
    expect(runtime.snapshot().stateName).toBe('SET0/N');
  });

  /**
   * 冒泡顺序：state 的 exit-up 先看父机器自己的 exits，没有 exits 才重跑入口转移。
   * 反过来的话 koharu 的 emote 会卡住（docs §6.2 / §10 M4）。
   */
  function bubbleLayer(): BundleLayer {
    return layer(
      'L',
      'L/M1/X',
      [
        state('M1/X', {
          machine: 'L/M1',
          motion: { kind: 'clip', clip: 'empty' },
          transitions: [
            {
              to: '',
              exit: true,
              duration: 0,
              hasExitTime: false,
              exitTime: 0,
              conditions: [{ param: 'STOP', mode: 'if', threshold: 0 }],
            },
          ],
        }),
        state('C', { motion: { kind: 'clip', clip: 'empty' } }),
      ],
      {
        machines: {
          L: {
            name: 'L',
            default: 'L/M1/X',
            entries: [
              {
                to: 'L/M1/X',
                toMachine: 'L/M1',
                duration: 0,
                hasExitTime: false,
                exitTime: 0,
                conditions: [],
              },
            ],
            anyState: [],
            // 根机器自己的出口：冒泡到这里应当直接去 C
            exits: [
              {
                to: 'L/C',
                duration: 0,
                hasExitTime: false,
                exitTime: 0,
                conditions: [],
              },
            ],
          },
          'L/M1': {
            name: 'M1',
            parent: 'L',
            default: 'L/M1/X',
            entries: [
              {
                to: 'L/M1/X',
                duration: 0,
                hasExitTime: false,
                exitTime: 0,
                conditions: [],
              },
            ],
            anyState: [],
            exits: [
              {
                to: '',
                exit: true,
                duration: 0,
                hasExitTime: false,
                exitTime: 0,
                conditions: [],
              },
            ],
          },
        },
      }
    );
  }

  it('exit-up 冒泡到父机器时优先走父机器的 exits，而不是重跑入口转移', () => {
    const { store, host } = setup([{ name: 'STOP', type: 'bool', default: 0 }]);
    const runtime = createLayerRuntime(bubbleLayer());

    runtime.update(0.016, host, 1);
    expect(runtime.snapshot().stateName).toBe('M1/X');

    store.set('STOP', 1);
    runtime.update(0.016, host, 1);
    // 重跑根机器入口会回到 M1/X（入口无条件），走 exits 才是 C
    expect(runtime.snapshot().stateName).toBe('C');
  });
});

describe('转移到子状态机（toMachine）', () => {
  const AFK_PARAMS: BundleParam[] = [
    { name: 'AFK', type: 'bool', default: 0 },
    { name: 'LOCO', type: 'bool', default: 0 },
    { name: 'ENTERED', type: 'bool', default: 0 },
  ];

  /**
   * 复刻 koharu 的 AFK 分支：IDLE 的转移目标是 `AFK` **机器**，
   * 机器入口按 LOCO 分流到两个 `AFK Entering`，而「把 Action 抬到 1」的行为挂在入口 state 上。
   * 机器默认 state（`Enter Motion`）上什么都没有 —— 直接跳过去就等于没抬权重。
   */
  function afkLayer(): BundleLayer {
    // 这里手写而不是用 layer() 辅助：状态 id 需要带子机器前缀（`L/AFK/DISABLE/...`），
    // 辅助函数只会拼 `${层名}/${state 名}`，表达不了「入口 state 在子机器里」。
    return {
      index: 0,
      name: 'L',
      weight: 1,
      blend: 'override',
      mask: null,
      entry: 'L/IDLE',
      root: 'L',
      states: {
        'L/IDLE': {
          name: 'IDLE',
          machine: 'L',
          speed: 1,
          mirror: false,
          writeDefaults: false,
          motion: null,
          behaviours: [],
          transitions: [
            {
              to: 'L/AFK/Enter Motion',
              toMachine: 'L/AFK',
              duration: 0,
              hasExitTime: false,
              exitTime: 0,
              conditions: [{ param: 'AFK', mode: 'if', threshold: 0 }],
            },
          ],
        },
        'L/AFK/Enter Motion': {
          name: 'Enter Motion',
          machine: 'L/AFK/DISABLE',
          speed: 1,
          mirror: false,
          writeDefaults: false,
          motion: null,
          behaviours: [],
          transitions: [],
        },
        'L/AFK/DISABLE/Entering': {
          name: 'Entering',
          machine: 'L/AFK/DISABLE',
          speed: 1,
          mirror: false,
          writeDefaults: false,
          motion: null,
          behaviours: [
            {
              kind: 'setParams',
              on: 'enter',
              params: [{ name: 'ENTERED', op: 'set', value: 1 }],
            },
          ],
          transitions: [],
        },
      },
      machines: {
        L: {
          name: 'L',
          default: 'L/IDLE',
          entries: [],
          anyState: [],
          exits: [],
        },
        'L/AFK': {
          name: 'AFK',
          default: 'L/AFK/Enter Motion',
          entries: [
            {
              to: 'L/AFK/DISABLE/Entering',
              toMachine: 'L/AFK/DISABLE',
              duration: 0,
              hasExitTime: false,
              exitTime: 0,
              conditions: [{ param: 'LOCO', mode: 'ifNot', threshold: 0 }],
            },
          ],
          anyState: [],
          exits: [],
        },
        'L/AFK/DISABLE': {
          name: 'DISABLE',
          parent: 'L/AFK',
          // 真实 bundle 里这台机器的默认 state 就是入口 state（`AFK Entering`），
          // 而转移上的 `to` 是导出器给的 `Enter Motion` —— 两者不同才能钉住「走入口」。
          default: 'L/AFK/DISABLE/Entering',
          entries: [],
          anyState: [],
          exits: [],
        },
      },
    };
  }

  it('进机器时走机器入口转移，不直接跳到默认 state', () => {
    const { store, host } = setup(AFK_PARAMS);
    const runtime = createLayerRuntime(afkLayer());

    runtime.update(0.016, host, 1);
    expect(runtime.snapshot().stateName).toBe('IDLE');
    expect(store.get('ENTERED')).toBe(0);

    store.set('AFK', 1);
    runtime.update(0.016, host, 1);

    // 入口 state 上的行为必须跑到；默认 state（Enter Motion）上没有任何行为
    expect(runtime.snapshot().stateName).toBe('Entering');
    expect(store.get('ENTERED')).toBe(1);
  });
});

describe('AnyState 对嵌套子机器里的 state 生效', () => {
  /** koharu 手势层的形状：根机器上的 AnyState 要把 `Set N` 里的手拽到 Tracking Lock */
  function nestedAnyStateLayer(): BundleLayer {
    return {
      index: 0,
      name: 'L',
      weight: 1,
      blend: 'override',
      mask: null,
      entry: 'L/SUB/SET',
      root: 'L',
      states: {
        'L/SUB/SET': {
          name: 'SET',
          machine: 'L/SUB',
          speed: 1,
          mirror: false,
          writeDefaults: false,
          motion: null,
          behaviours: [],
          transitions: [],
        },
        'L/LOCK': {
          name: 'LOCK',
          machine: 'L',
          speed: 1,
          mirror: false,
          writeDefaults: false,
          motion: null,
          behaviours: [],
          transitions: [],
        },
      },
      machines: {
        L: {
          name: 'L',
          default: 'L/SUB/SET',
          entries: [],
          anyState: [
            {
              to: 'L/LOCK',
              duration: 0,
              hasExitTime: false,
              exitTime: 0,
              conditions: [{ param: 'ACTIVE', mode: 'if', threshold: 0 }],
            },
          ],
          exits: [],
        },
        'L/SUB': {
          name: 'SUB',
          parent: 'L',
          default: 'L/SUB/SET',
          entries: [],
          anyState: [],
          exits: [],
        },
      },
    };
  }

  it('祖先机器的 AnyState 转移对子机器里的 state 也生效', () => {
    const { store, host } = setup([
      { name: 'ACTIVE', type: 'bool', default: 0 },
    ]);
    const runtime = createLayerRuntime(nestedAnyStateLayer());

    runtime.update(0.016, host, 1);
    expect(runtime.snapshot().stateName).toBe('SET');

    store.set('ACTIVE', 1);
    runtime.update(0.016, host, 1);
    expect(runtime.snapshot().stateName).toBe('LOCK');
  });
});

describe('canProgress：还能不能走掉（门控靠它区分「收尾」和「卡死」）', () => {
  const params: BundleParam[] = [
    { name: 'AFK', type: 'bool', default: 0 },
    { name: 'Dummy', type: 'bool', default: 0 },
  ];
  const clips: Record<string, BundleClip> = {
    out: clip('out', { duration: 4, loop: false }),
    idle: clip('idle', { duration: 1, loop: true }),
  };

  /** 复刻 koharu 的 AFK 收尾：In AFK --AFK ifNot--> Exit Motion --hasExitTime 1--> … */
  function exitLayer(): BundleLayer {
    return layer('AFK', 'IDLE', [
      state('IDLE', {
        motion: { kind: 'clip', clip: 'idle' },
        transitions: [
          {
            to: 'AFK/In AFK',
            duration: 0,
            hasExitTime: false,
            exitTime: 0,
            conditions: [{ param: 'AFK', mode: 'if', threshold: 0 }],
          },
        ],
      }),
      state('In AFK', {
        motion: { kind: 'clip', clip: 'idle' },
        transitions: [
          {
            to: 'AFK/Exit Motion',
            duration: 0.25,
            hasExitTime: false,
            exitTime: 0,
            conditions: [{ param: 'AFK', mode: 'ifNot', threshold: 0 }],
          },
        ],
      }),
      state('Exit Motion', {
        motion: { kind: 'clip', clip: 'out' },
        transitions: [
          {
            to: 'AFK/IDLE',
            duration: 0,
            hasExitTime: true,
            exitTime: 1,
            conditions: [{ param: 'Dummy', mode: 'ifNot', threshold: 0 }],
          },
        ],
      }),
    ]);
  }

  it('收尾 state 的条件成立 → 能走（时间到了自然会走）', () => {
    const { store, host } = setup(params, clips);
    const runtime = createLayerRuntime(exitLayer());

    store.set('AFK', 1);
    runtime.update(0.016, host, 1);
    expect(runtime.snapshot().stateName).toBe('In AFK');
    // 稳态：AFK 开着，出口（AFK ifNot 0）不成立 —— 这里是「停着」不是「卡死」，
    // 门控另外要求所有动作参数为 0，所以不会被误判
    expect(runtime.canProgress(host)).toBe(false);

    store.set('AFK', 0);
    runtime.update(0.016, host, 1);
    expect(runtime.snapshot().stateName).toBe('Exit Motion');
    // 出口是 hasExitTime 1 + Dummy ifNot 0：条件成立，只是在等时间
    expect(runtime.canProgress(host)).toBe(true);
  });

  it('出口条件全不成立 → 卡死（emote 播到一半被清 0 的形状）', () => {
    const stuck = layer('Emote', 'Prepare', [
      state('Prepare', {
        motion: { kind: 'clip', clip: 'idle' },
        transitions: [
          {
            to: 'Emote/OneShot',
            duration: 0.25,
            hasExitTime: false,
            exitTime: 0,
            conditions: [{ param: 'AFK', mode: 'equals', threshold: 20 }],
          },
        ],
      }),
      state('OneShot', { motion: { kind: 'clip', clip: 'out' } }),
    ]);
    const { host } = setup(params, clips);
    const runtime = createLayerRuntime(stuck);
    runtime.update(0.016, host, 1);
    expect(runtime.snapshot().stateName).toBe('Prepare');
    expect(runtime.canProgress(host)).toBe(false);
  });
});

describe('参数与行为', () => {
  it('转移被采纳后消费 trigger', () => {
    const { store, host } = setup(HAT_PARAMS, HAT_CLIPS);
    const runtime = createLayerRuntime(
      layer('L', 'A', [
        state('A', {
          motion: { kind: 'clip', clip: 'empty' },
          transitions: [
            {
              to: 'L/B',
              duration: 0,
              hasExitTime: false,
              exitTime: 0,
              conditions: [{ param: 'POP', mode: 'if', threshold: 0 }],
            },
          ],
        }),
        state('B', { motion: { kind: 'clip', clip: 'empty' } }),
      ])
    );

    runtime.update(0.016, host, 1);
    expect(runtime.snapshot().stateName).toBe('A');

    store.set('POP', 1);
    runtime.update(0.016, host, 1);
    expect(runtime.snapshot().stateName).toBe('B');
    expect(store.get('POP')).toBe(0);
  });

  it('进入状态时执行 setParams', () => {
    const { store, host } = setup(HAT_PARAMS, HAT_CLIPS);
    const runtime = createLayerRuntime(
      layer('L', 'A', [
        state('A', {
          motion: { kind: 'clip', clip: 'empty' },
          transitions: [
            {
              to: 'L/B',
              duration: 0,
              hasExitTime: false,
              exitTime: 0,
              conditions: [{ param: 'GO', mode: 'if', threshold: 0 }],
            },
          ],
        }),
        state('B', {
          motion: { kind: 'clip', clip: 'empty' },
          behaviours: [
            {
              kind: 'setParams',
              on: 'enter',
              params: [{ name: 'FLAG', op: 'set', value: 1 }],
            },
          ],
        }),
      ])
    );

    store.set('GO', 1);
    runtime.update(0.016, host, 1);

    expect(runtime.snapshot().stateName).toBe('B');
    expect(store.get('FLAG')).toBe(1);
  });

  it('anyState 优先于当前状态的转移', () => {
    const { store, host } = setup(HAT_PARAMS, HAT_CLIPS);
    const runtime = createLayerRuntime(
      layer(
        'L',
        'A',
        [
          state('A', {
            motion: { kind: 'clip', clip: 'empty' },
            transitions: [
              {
                to: 'L/C',
                duration: 0,
                hasExitTime: false,
                exitTime: 0,
                conditions: [{ param: 'GO', mode: 'if', threshold: 0 }],
              },
            ],
          }),
          state('B', { motion: { kind: 'clip', clip: 'empty' } }),
          state('C', { motion: { kind: 'clip', clip: 'empty' } }),
        ],
        {
          machines: {
            L: {
              name: 'L',
              default: 'L/A',
              entries: [],
              anyState: [
                {
                  to: 'L/B',
                  duration: 0,
                  hasExitTime: false,
                  exitTime: 0,
                  conditions: [{ param: 'POP', mode: 'if', threshold: 0 }],
                },
              ],
              exits: [],
            },
          },
        }
      )
    );

    store.set('GO', 1);
    store.set('POP', 1);
    runtime.update(0.016, host, 1);
    expect(runtime.snapshot().stateName).toBe('B');
  });

  it('copy 缺少 source 时走 onUnsupported（不再静默）', () => {
    const calls: string[] = [];
    const { store, host } = setup(HAT_PARAMS, HAT_CLIPS);
    store.set('GO', 1);
    const runtime = createLayerRuntime(
      layer('L', 'A', [
        state('A', {
          motion: { kind: 'clip', clip: 'empty' },
          transitions: [
            {
              to: 'L/B',
              duration: 0,
              hasExitTime: false,
              exitTime: 0,
              conditions: [{ param: 'GO', mode: 'if', threshold: 0 }],
            },
          ],
        }),
        state('B', {
          motion: { kind: 'clip', clip: 'empty' },
          behaviours: [
            {
              kind: 'setParams',
              on: 'enter',
              params: [{ name: 'FLAG', op: 'copy', value: 0 }],
            },
          ],
        }),
      ])
    );

    runtime.update(
      0.016,
      { ...host, onUnsupported: (what) => calls.push(what) },
      1
    );
    expect(calls).toContain('setParams:copy(noSource)');
  });
});

describe('Motion Time 参数（timeParam）', () => {
  const PARAMS: BundleParam[] = [
    { name: 'BreastSize', type: 'float', default: 0 },
  ];
  const SCAN = 0.0333;
  const CLIPS: Record<string, BundleClip> = {
    scan: clip('scan', { duration: SCAN, loop: false }),
  };

  function scanLayer() {
    return layer('Breast', 'scan', [
      state('scan', {
        motion: { kind: 'clip', clip: 'scan' },
        timeParam: 'BreastSize',
      }),
    ]);
  }

  it('播放位置由参数给定，delta 再大也不会推到末帧', () => {
    const { store, host } = setup(PARAMS, CLIPS);
    const runtime = createLayerRuntime(scanLayer());

    for (const value of [0, 0.25, 1]) {
      store.set('BreastSize', value);
      // 5 秒足够把 33 ms 的 clip 播完十遍；有 Motion Time 时应当纹丝不动
      const out = runtime.update(5, host, 1);
      expect(out[0].time).toBeCloseTo(value * SCAN, 6);
      expect(runtime.snapshot().normalized).toBeCloseTo(value, 6);
    }
  });

  it('参数超界夹到 0–1', () => {
    const { store, host } = setup(PARAMS, CLIPS);
    const runtime = createLayerRuntime(scanLayer());

    store.set('BreastSize', 2);
    expect(runtime.update(0.016, host, 1)[0].time).toBeCloseTo(SCAN, 6);
    store.set('BreastSize', -1);
    expect(runtime.update(0.016, host, 1)[0].time).toBeCloseTo(0, 6);
  });

  it('没有 timeParam 的 state 仍按时间推进', () => {
    const { store, host } = setup(PARAMS, CLIPS);
    const runtime = createLayerRuntime(
      layer('Plain', 'scan', [
        state('scan', { motion: { kind: 'clip', clip: 'scan' } }),
      ])
    );
    store.set('BreastSize', 0);
    runtime.update(0.016, host, 1);
    const first = runtime.snapshot().normalized;
    runtime.update(0.008, host, 1);
    expect(runtime.snapshot().normalized).toBeGreaterThan(first);
  });
});
