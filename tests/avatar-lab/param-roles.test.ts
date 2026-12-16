import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyzeParamUsage,
  builtinGroupOf,
  isUnusedParam,
  suggestQuickParams,
  VRC_RUNTIME_DEFAULTS,
} from '@/lib/avatar-lab/param-roles';
import { parseBundle } from '@/lib/unity-animator/bundle';
import type { AvatarBundle, TreeChild } from '@/lib/unity-animator/types';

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
        curves: [
          { path: 'afk_root', ch: 'active', mode: 'step', t: [0], v: [1] },
        ],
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

  it('合并嵌套混合树的两轴，严格条件允许越过阈值', () => {
    const bundle = syntheticBundle();
    const layer = bundle.playables[0].layers[0];
    const initial = layer.states[layer.entry];
    for (const name of ['X', 'Z', 'Y'])
      bundle.params.push({ name, type: 'float', default: 0 });
    initial.motion = {
      kind: 'tree',
      blendType: 'Simple1D',
      param: 'BLUSH_LEVEL',
      children: [0, 1].map<TreeChild>((threshold) => ({
        threshold,
        pos: [0, 0],
        speed: 1,
        motion: {
          kind: 'tree',
          blendType: 'FreeformDirectional2D',
          param: 'X',
          paramY: 'Z',
          children: [
            {
              threshold: 0,
              speed: 1,
              pos: threshold ? [3, 5.96] : [-3, -2.1],
              motion: null,
            },
          ],
        },
      })),
    };
    initial.transitions.push({
      to: layer.entry,
      duration: 0,
      hasExitTime: false,
      exitTime: 0,
      conditions: [{ param: 'Y', mode: 'less', threshold: -20 }],
    });
    const params = analyzeParamUsage(bundle);
    expect(params.get('X')?.range).toEqual({ min: -3, max: 3 });
    expect(params.get('Z')?.range).toEqual({ min: -2.1, max: 5.96 });
    expect(params.get('Y')?.range?.min).toBeLessThan(-20);
    expect(params.get('BLUSH_LEVEL')?.range).toEqual({ min: 0, max: 1 });
    expect(params.get('VOICE_GAIN')?.range).toEqual({ min: 0, max: 1 });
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
    for (const name of suggestion.switches)
      expect(types.get(name)).toBe('bool');
  });

  it('eku 重新导出后带上 v8+ 字段：Motion Time / lipsync / 约束 / 菜单', () => {
    expect(eku.version).toBe(9);
    expect(eku.menu?.pages.length).toBeGreaterThan(0);
    expect(eku.lipsync?.mode).toBe('VisemeBlendShape');
    expect(eku.lipsync?.visemes[0]).toBe('vrc.v_sil');
    expect(eku.constraints?.length ?? 0).toBeGreaterThan(0);

    // BreastSize / Thigh 只有 Motion Time 一条用法，没有 blend tree；
    // 统计里必须能看见，否则常用区会把它当成「没用的参数」漏掉
    const usage = analyzeParamUsage(eku);
    expect(usage.get('BreastSize')?.motionTime).toBe(1);
    expect(usage.get('Thigh')?.motionTime).toBe(1);
    expect(usage.get('GestureLeftWeight')?.motionTime).toBeGreaterThan(0);
    expect(usage.get('Finger')?.motionTime).toBe(0);

    const suggestion = suggestQuickParams(eku, usage);
    expect(suggestion.tuners).toEqual(
      expect.arrayContaining(['BreastSize', 'Thigh'])
    );
  });

  it('Motion Time 参数才算「有用」，Finger 这种谁都不读的标成未使用', () => {
    const usage = analyzeParamUsage(eku);
    expect(isUnusedParam(usage.get('Finger')!)).toBe(true);
    expect(isUnusedParam(usage.get('BreastSize')!)).toBe(false);
    // 协议参数永远不算「没用」（客户端注入，可能被运行时逻辑读）
    expect(isUnusedParam(usage.get('Viseme')!)).toBe(false);
  });
});

describe('VRC_RUNTIME_DEFAULTS', () => {
  it('桌面手势盘默认完整握拳，其余注入项仍为状态参数', () => {
    expect(VRC_RUNTIME_DEFAULTS.GestureLeftWeight).toBe(1);
    expect(VRC_RUNTIME_DEFAULTS.GestureRightWeight).toBe(1);
    for (const name of Object.keys(VRC_RUNTIME_DEFAULTS)) {
      const weight =
        name === 'GestureLeftWeight' || name === 'GestureRightWeight';
      expect(builtinGroupOf(name), name).toBe(weight ? 'gesture' : 'status');
    }
  });
});
