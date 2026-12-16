import { describe, expect, it } from 'vitest';
import {
  createLayerRuntime,
  type LayerHost,
} from '@/lib/unity-animator/state-machine';
import type { BundleTransition } from '@/lib/unity-animator/types';
import { runVrcBehaviours } from '@/lib/unity-animator/vrc-behaviours';
import { clip, layer, state } from './fixtures';

function edge(
  to: string,
  param: string,
  opts: Partial<BundleTransition> = {}
): BundleTransition {
  return {
    to: to ? 'L/' + to : '',
    duration: 0,
    hasExitTime: false,
    exitTime: 0,
    conditions: param ? [{ param, mode: 'if', threshold: 0 }] : [],
    ...opts,
  };
}

function setup() {
  const params: Record<string, number> = {};
  const consumed: string[] = [];
  const host: LayerHost = {
    onEnter: runVrcBehaviours,
    clip: (key) => clip(key),
    getParam: (key) => params[key] ?? 0,
    setParam: (key, v) => {
      params[key] = v;
    },
    consumeTrigger: (key) => {
      if (key.startsWith('trigger')) {
        consumed.push(key);
        params[key] = 0;
      }
    },
  };
  const graph = layer(
    'L',
    'A',
    ['A', 'B', 'C', 'D'].map((name) =>
      state(name, { motion: { kind: 'clip', clip: name } })
    )
  );
  return { host, params, consumed, graph, root: graph.machines!['L'] };
}

describe('过渡中断', () => {
  it.each([
    ['None', 'B'],
    ['Source', 'C'],
    ['Destination', 'D'],
    ['SourceThenDestination', 'C'],
    ['DestinationThenSource', 'D'],
  ] as const)('%s 决定两侧同时满足时的顺序', (interruptionSource, expected) => {
    const { host, params, graph } = setup();
    graph.states['L/A'].transitions = [
      edge('B', '', { duration: 1, interruptionSource }),
      edge('C', 'go'),
    ];
    graph.states['L/B'].transitions = [edge('D', 'go')];
    const runtime = createLayerRuntime(graph);
    runtime.update(0, host, 1);
    params.go = 1;
    runtime.update(0.25, host, 1);
    expect(runtime.snapshot().stateName).toBe(expected);
  });

  it('有序中断遇到当前边就停止，仍允许更高优先级的边', () => {
    const { host, params, graph } = setup();
    graph.states['L/A'].transitions = [
      edge('C', 'high'),
      edge('B', '', {
        duration: 1,
        interruptionSource: 'SourceThenDestination',
        orderedInterruption: true,
      }),
      edge('D', 'low'),
    ];
    graph.states['L/B'].transitions = [edge('D', 'low')];
    const runtime = createLayerRuntime(graph);
    runtime.update(0, host, 1);
    params.low = 1;
    runtime.update(0.1, host, 1);
    expect(runtime.snapshot().stateName).toBe('B');
    params.high = 1;
    runtime.update(0.1, host, 1);
    expect(runtime.snapshot().stateName).toBe('C');
  });

  it('None 仍允许 Any State 中断，连续中断从原混合结果淡出，层权重只乘一次', () => {
    const { host, params, graph, root } = setup();
    graph.states['L/A'].transitions = [
      edge('B', '', { duration: 1, interruptionSource: 'None' }),
    ];
    root.anyState = [
      edge('C', 'trigger1', { duration: 1 }),
      edge('D', 'trigger2', { duration: 1 }),
    ];
    const runtime = createLayerRuntime(graph);
    runtime.update(0, host, 1);
    params.trigger1 = 1;
    const first = runtime.update(0.5, host, 0.5);
    expect(first.map((x) => x.weight)).toEqual([0.25, 0.25]);
    expect(runtime.snapshot().stateName).toBe('C');
    params.trigger2 = 1;
    const next = runtime.update(0.5, host, 1);
    expect(next.map((x) => x.weight)).toEqual([0.25, 0.25, 0.5]);
    expect(next.map((x) => x.time)).toEqual([0.5, 0.5, 0.5]);
    expect(runtime.snapshot().stateName).toBe('D');
    expect(runtime.update(1, host, 1).map((x) => x.clip.name)).toEqual(['D']);
  });

  it.each([true, false])(
    'Any State 自转移开关 %s 控制重入和触发器消费',
    (canTransitionToSelf) => {
      const { host, params, graph, root } = setup();
      root.anyState = [edge('A', 'trigger', { canTransitionToSelf })];
      const runtime = createLayerRuntime(graph);
      runtime.update(0.25, host, 1);
      params.trigger = 1;
      runtime.update(0.25, host, 1);
      expect(runtime.snapshot().normalized).toBe(canTransitionToSelf ? 0 : 0.5);
      expect(params.trigger).toBe(canTransitionToSelf ? 0 : 1);
    }
  );
});

describe('机器路径提交', () => {
  it('重复进入 AFK，播放退出片段后经父机器回到待机并收回 Action 权重', () => {
    const { host, params, graph, root } = setup();
    const weights: number[] = [];
    host.onPlayableWeight = (_playable, weight) => {
      weights.push(weight);
    };
    graph.states['L/A'].transitions = [
      edge('C', 'AFK', { toMachine: 'sleep' }),
    ];
    graph.states['L/B'].transitions = [edge('C', '')];
    graph.states['L/C'].transitions = [
      edge('D', '', {
        conditions: [{ param: 'AFK', mode: 'ifNot', threshold: 0 }],
        duration: 0.2,
      }),
    ];
    graph.states['L/D'].transitions = [
      edge('', '', { exit: true, hasExitTime: true, exitTime: 1 }),
    ];
    for (const name of ['B', 'C', 'D'])
      graph.states['L/' + name].machine = 'sleep';
    for (const name of ['A', 'B'])
      graph.states['L/' + name].behaviours = [
        {
          kind: 'setPlayableWeight',
          on: 'enter',
          playable: 'Action',
          weight: name === 'B' ? 1 : 0,
          duration: 0,
        },
      ];
    graph.machines!.sleep = {
      name: 'sleep',
      parent: 'L',
      default: 'L/C',
      entries: [edge('B', 'AFK')],
      anyState: [],
      exits: [edge('', '', { exit: true })],
    };
    root.exits = [edge('A', '')];
    const runtime = createLayerRuntime(graph);
    for (let cycle = 0; cycle < 2; cycle++) {
      params.AFK = 1;
      runtime.update(0, host, 1);
      runtime.update(0.1, host, 1);
      expect(runtime.snapshot().stateName).toBe('C');
      params.AFK = 0;
      runtime.update(0, host, 1);
      runtime.update(0.5, host, 1);
      expect(runtime.snapshot().stateName).toBe('D');
      expect(runtime.canProgress(host)).toBe(true);
      runtime.update(0.5, host, 1);
      expect(runtime.snapshot().stateName).toBe('A');
    }
    expect(weights).toEqual([0, 1, 0, 1, 0]);
  });
  it('Exit、机器出口和入口共享同一个 trigger，探测不消费，提交只消费一次', () => {
    const { host, params, graph, root, consumed } = setup();
    graph.states['L/A'].transitions = [
      edge('', 'trigger', { exit: true, duration: 0.5 }),
    ];
    root.exits = [edge('B', 'trigger', { toMachine: 'sub' })];
    graph.machines!.sub = {
      name: 'sub',
      parent: 'L',
      default: 'L/B',
      entries: [edge('C', 'trigger')],
      anyState: [],
      exits: [],
    };
    graph.states['L/C'].machine = 'sub';
    const runtime = createLayerRuntime(graph);
    runtime.update(0, host, 1);
    params.trigger = 1;
    expect(runtime.canProgress(host)).toBe(true);
    expect(consumed).toEqual([]);
    runtime.update(0, host, 1);
    expect(consumed).toEqual(['trigger']);
    expect(runtime.snapshot().stateName).toBe('C');
    runtime.update(0.25, host, 1);
    expect(runtime.snapshot().transition?.progress).toBeCloseTo(0.5);
  });

  it('入口循环无法落到有效状态时，保留触发器并继续检查下一条边', () => {
    const { host, params, graph } = setup();
    graph.states['L/A'].transitions = [
      edge('', 'trigger', { toMachine: 'bad' }),
      edge('D', ''),
    ];
    graph.machines!.bad = {
      name: 'bad',
      entries: [edge('', '', { toMachine: 'bad' })],
      anyState: [],
      exits: [],
    };
    params.trigger = 1;
    const runtime = createLayerRuntime(graph);
    runtime.update(0, host, 1);
    expect(runtime.snapshot().stateName).toBe('D');
    expect(params.trigger).toBe(1);
  });
});
