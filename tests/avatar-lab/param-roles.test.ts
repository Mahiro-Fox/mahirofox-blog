import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyzeParamUsage,
  builtinGroupOf,
  suggestQuickParams,
  VRC_RUNTIME_DEFAULTS,
} from '@/lib/avatar-lab/param-roles';
import { parseBundle } from '@/lib/unity-animator/bundle';
import type { AvatarBundle } from '@/lib/unity-animator/types';

/**
 * 参数角色推断的守卫。这里**不允许**出现「某模型私有名字 → 某 UI 位置」的断言逻辑：
 * 合成 bundle 用中立参数名，真实 bundle 只做「推断结果合理」的回归。
 */

function loadBundle(relative: string): AvatarBundle {
  const raw: unknown = JSON.parse(
    readFileSync(path.resolve(import.meta.dirname, '../../', relative), 'utf8')
  );
  return parseBundle(raw);
}

/** 一个极小状态机：开关开道具、blend tree 驱动 morph、外加一个被大量转移读的运行时参数 */
function syntheticBundle(): AvatarBundle {
  const transitions = (param: string, to: string) => ({
    to,
    duration: 0,
    hasExitTime: false,
    exitTime: 0.75,
    conditions: [{ param, mode: 'if' as const, threshold: 0 }],
  });

  return {
    version: 7,
    avatar: { name: 'synthetic', vrm: '/synthetic.vrm', rotationY: 0 },
    params: [
      { name: 'PROP_ON', type: 'bool', default: 0 },
      { name: 'BUSY', type: 'bool', default: 0 },
      { name: 'AFK', type: 'bool', default: 0 },
      { name: 'VOICE_GAIN', type: 'float', default: 0 },
      { name: 'BLUSH_LEVEL', type: 'float', default: 0 },
      { name: 'GestureLeft', type: 'int', default: 0 },
    ],
    playables: [
      {
        id: 'fx',
        name: 'FX',
        weight: 1,
        blend: 'override',
        layers: [
          {
            index: 0,
            name: 'FX',
            weight: 1,
            blend: 'override',
            mask: null,
            entry: 'FX/INIT',
            root: 'FX',
            machines: {
              FX: {
                name: 'FX',
                default: 'FX/INIT',
                entries: [],
                anyState: [],
                exits: [],
              },
            },
            states: {
              'FX/INIT': {
                name: 'INIT',
                machine: 'FX',
                speed: 1,
                mirror: false,
                writeDefaults: false,
                motion: null,
                behaviours: [],
                transitions: [
                  transitions('PROP_ON', 'FX/PROP_ON'),
                  transitions('PROP_ON', 'FX/PROP_OFF'),
                  ...Array.from({ length: 8 }, () =>
                    transitions('BUSY', 'FX/WORK')
                  ),
                  ...Array.from({ length: 8 }, () =>
                    transitions('AFK', 'FX/AFK_POSE')
                  ),
                ],
              },
              'FX/PROP_ON': {
                name: 'PROP_ON',
                machine: 'FX',
                speed: 1,
                mirror: false,
                writeDefaults: false,
                motion: { kind: 'clip', clip: 'c_prop' },
                behaviours: [],
                transitions: [transitions('PROP_ON', 'FX/PROP_OFF')],
              },
              'FX/PROP_OFF': {
                name: 'PROP_OFF',
                machine: 'FX',
                speed: 1,
                mirror: false,
                writeDefaults: false,
                motion: null,
                behaviours: [],
                transitions: [],
              },
              'FX/WORK': {
                name: 'WORK',
                machine: 'FX',
                speed: 1,
                mirror: false,
                writeDefaults: false,
                motion: null,
                behaviours: [],
                transitions: [],
              },
              'FX/AFK_POSE': {
                name: 'AFK_POSE',
                machine: 'FX',
                speed: 1,
                mirror: false,
                writeDefaults: false,
                motion: { kind: 'clip', clip: 'c_afk' },
                behaviours: [],
                transitions: [],
              },
              'FX/BLUSH': {
                name: 'BLUSH',
                machine: 'FX',
                speed: 1,
                mirror: false,
                writeDefaults: false,
                motion: {
                  kind: 'tree',
                  blendType: 'Simple1D',
                  param: 'BLUSH_LEVEL',
                  children: [
                    {
                      threshold: 0,
                      pos: [0, 0],
                      speed: 1,
                      motion: { kind: 'clip', clip: 'c_blush' },
                    },
                  ],
                },
                behaviours: [],
                transitions: [],
              },
            },
          },
        ],
      },
    ],
    defaults: { active: {} },
    constraints: [],
    clips: {
      c_prop: {
        name: 'prop',
        duration: 0,
        loop: false,
        curves: [
          { path: 'prop_a', ch: 'active', mode: 'step', t: [0], v: [1] },
          { path: 'prop_b', ch: 'active', mode: 'step', t: [0], v: [0] },
        ],
      },
      c_afk: {
        name: 'afk',
        duration: 0,
        loop: false,
        curves: [{ path: 'afk_root', ch: 'active', mode: 'step', t: [0], v: [1] }],
      },
      c_blush: {
        name: 'blush',
        duration: 0,
        loop: false,
        curves: [
          {
            path: 'Face',
            ch: 'morph',
            target: 'Blush',
            mode: 'linear',
            t: [0],
            v: [1],
          },
          {
            path: 'Face',
            ch: 'mat',
            target: '_Color',
            mode: 'linear',
            t: [0],
            v: [0, 0, 0, 0],
          },
        ],
      },
    },
    stats: {
      layers: 1,
      states: 5,
      transitions: 18,
      clips: 3,
      curves: 4,
      unsupportedCurves: 0,
      ignoredBehaviours: 0,
      humanoidClips: 0,
      mirroredStates: 0,
    },
  };
}

describe('builtinGroupOf', () => {
  it('只认 VRChat 协议名', () => {
    expect(builtinGroupOf('GestureLeft')).toBe('gesture');
    expect(builtinGroupOf('Voice')).toBe('voice');
    expect(builtinGroupOf('VelocityX')).toBe('status');
    expect(builtinGroupOf('HAT_ENABLE')).toBeNull();
    expect(builtinGroupOf('Jacket')).toBeNull();
  });
});

describe('analyzeParamUsage', () => {
  const usage = analyzeParamUsage(syntheticBundle());

  it('统计转移条件、开关节点与 blend tree 驱动曲线', () => {
    expect(usage.get('PROP_ON')?.conditions).toBeGreaterThan(0);
    expect(usage.get('PROP_ON')?.toggledNodes).toBe(2);
    expect(usage.get('BUSY')?.toggledNodes).toBe(0);
    expect(usage.get('BLUSH_LEVEL')?.blendTrees).toBe(1);
    expect(usage.get('BLUSH_LEVEL')?.drivenCurves).toBe(2);
  });

  it('bundle 里没有的名字不会凭空出现', () => {
    expect(usage.has('NOT_A_PARAM')).toBe(false);
  });
});

describe('suggestQuickParams', () => {
  it('开关按「开关节点 / 被读次数」排序，跳过内置参数', () => {
    const suggestion = suggestQuickParams(syntheticBundle());
    expect(suggestion.switches).toContain('PROP_ON');
    // BUSY 被读 8 次但一个节点都没开关；AFK 是 VRChat 内置参数
    expect(suggestion.switches).not.toContain('BUSY');
    expect(suggestion.switches).not.toContain('AFK');
    expect(suggestion.switches).not.toContain('GestureLeft');
  });

  it('滑杆只取真正驱动 morph / 材质的 float', () => {
    const suggestion = suggestQuickParams(syntheticBundle());
    expect(suggestion.tuners).toEqual(['BLUSH_LEVEL']);
  });
});

describe('真实 bundle 回归（推断结果必须与模型命名习惯无关）', () => {
  const koharu = loadBundle('public/avatar/koharu/bundle.json');
  const eku = loadBundle('public/avatar/eku/bundle.json');

  it('koharu：开关落在换装 bool 上，滑杆落在外观 float 上', () => {
    const suggestion = suggestQuickParams(koharu);
    expect(suggestion.switches).toEqual(
      expect.arrayContaining(['BIKINI_ENABLE', 'SHOES_ENABLE', 'HAT_ENABLE'])
    );
    expect(suggestion.tuners).toEqual(
      expect.arrayContaining([
        'BLUSH_TOTAL',
        'PALE_TOTAL',
        'EYE_CONTROL_VERTICAL',
        'EYE_CONTROL_HORIZONTAL',
      ])
    );
    for (const name of [...suggestion.switches, ...suggestion.tuners]) {
      expect(builtinGroupOf(name), name).toBeNull();
    }
  });

  it('eku（全 CamelCase、无 _ENABLE 后缀）：仍能挑出服装开关', () => {
    const suggestion = suggestQuickParams(eku);
    expect(suggestion.switches.length).toBeGreaterThan(0);
    expect(suggestion.switches).toEqual(
      expect.arrayContaining(['Sweater', 'Spats'])
    );
    const types = new Map(eku.params.map((param) => [param.name, param.type]));
    for (const name of suggestion.switches) expect(types.get(name)).toBe('bool');
  });

  it('旧版本 bundle（v6）仍可解析，约束补成空数组', () => {
    expect(eku.version).toBe(6);
    expect(eku.constraints).toEqual([]);
  });
});

describe('VRC_RUNTIME_DEFAULTS', () => {
  it('只包含协议参数', () => {
    for (const name of Object.keys(VRC_RUNTIME_DEFAULTS)) {
      expect(builtinGroupOf(name), name).toBe('status');
    }
  });
});
