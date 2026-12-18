import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createBindingTable } from '@/lib/unity-animator/bindings';
import {
  buildNodeIndex,
  findDanglingRefs,
  MIN_BUNDLE_VERSION,
  parseBundle,
  resolveNode,
  summarize,
} from '@/lib/unity-animator/bundle';
import type { AvatarBundle } from '@/lib/unity-animator/types';
import { BUNDLE_VERSION } from '@/lib/unity-animator/types';

function minimalBundle(over: Partial<AvatarBundle> = {}): AvatarBundle {
  return {
    version: 7,
    avatar: { name: 'test', vrm: '/test.vrm', rotationY: 0 },
    params: [{ name: 'HAT_ENABLE', type: 'bool', default: 0 }],
    playables: [
      {
        id: 'fx',
        name: 'FX',
        weight: 1,
        blend: 'override',
        layers: [
          {
            index: 0,
            name: 'Hat',
            weight: 0,
            blend: 'override',
            mask: null,
            entry: 'Hat/INIT',
            root: 'Hat',
            machines: {
              Hat: {
                name: 'Hat',
                default: 'Hat/INIT',
                entries: [],
                anyState: [],
                exits: [],
              },
            },
            states: {
              'Hat/INIT': {
                name: 'INIT',
                machine: 'Hat',
                speed: 1,
                mirror: false,
                writeDefaults: false,
                motion: null,
                behaviours: [],
                transitions: [
                  {
                    to: 'Hat/ON',
                    duration: 0,
                    hasExitTime: false,
                    exitTime: 0.75,
                    conditions: [
                      { param: 'HAT_ENABLE', mode: 'if', threshold: 0 },
                    ],
                  },
                ],
              },
              'Hat/ON': {
                name: 'ON',
                machine: 'Hat',
                speed: 1,
                mirror: false,
                writeDefaults: false,
                motion: { kind: 'clip', clip: 'c_hat_on' },
                behaviours: [],
                transitions: [],
              },
            },
          },
        ],
      },
    ],
    defaults: { active: { khr_hat: true } },
    clips: {
      c_hat_on: {
        name: 'hat_on',
        duration: 0,
        loop: false,
        curves: [
          { path: 'khr_hat', ch: 'active', mode: 'step', t: [0], v: [1] },
        ],
      },
    },
    stats: {
      layers: 1,
      states: 2,
      transitions: 1,
      clips: 1,
      curves: 1,
      unsupportedCurves: 0,
      ignoredBehaviours: 0,
      humanoidClips: 0,
      mirroredStates: 0,
    },
    ...over,
  };
}

describe('bundle 解析', () => {
  it('v14 允许省略交互，校验合成端点和弹簧归属', () => {
    const raw = parseBundle(minimalBundle());
    raw.version = 14;
    raw.materials = [];
    raw.defaults.renderer = {};
    raw.defaults.materialSlots = {};
    expect(parseBundle(raw).interactions).toBeUndefined();
    const limits = {
      maxAngleX: 45,
      maxAngleZ: 30,
      limitRotation: [0, 0, 0, 1] as [number, number, number, number],
    };
    raw.interactions = {
      contacts: [],
      physBones: [
        {
          ...limits,
          path: 'PB',
          root: 'Tail',
          enabled: true,
          active: true,
          parameter: '',
          radius: 0.03,
          limitType: 'Polar',
          multiChildType: 'First',
          endpointPosition: [0, 0.1, 0],
          ignoreTransforms: [],
          ignoreOtherPhysBones: true,
          allowGrabbing: 'Other',
          grabFilter: { allowSelf: false, allowOthers: true },
          grabMovement: 0.5,
          snapToHand: false,
          chains: [
            {
              spring: 3,
              joints: [
                { ...limits, path: 'Tail', ratio: 0, radius: 0.03 },
                { path: 'Tail/Tail End', endpoint: true },
              ],
            },
          ],
        },
      ],
    };
    const { chains } = raw.interactions.physBones[0];
    expect(parseBundle(raw).interactions?.physBones[0].chains).toEqual(chains);
    const [bone] = raw.interactions.physBones;
    expect(() =>
      parseBundle({
        ...raw,
        interactions: {
          contacts: [],
          physBones: [bone, bone],
        },
      })
    ).toThrow(/chains.0.spring/);
    raw.interactions.physBones[0].chains[0].joints.reverse();
    expect(() => parseBundle(raw)).toThrow(/joints/);
  });

  it('v13 材质槽只接受离散曲线和有效资源编号，允许空引用', () => {
    const raw = parseBundle(minimalBundle());
    raw.version = 13;
    raw.materials = ['Hat'];
    raw.defaults.renderer = { khr_hat: true };
    raw.defaults.materialSlots = { khr_hat: [0] };
    const curve = raw.clips.c_hat_on.curves[0];
    curve.ch = 'materialSlot';
    curve.target = '0';
    curve.v = [-1];
    expect(parseBundle(raw).materials).toEqual(['Hat']);
    curve.v = [1];
    expect(() => parseBundle(raw)).toThrow(/材质引用/);
    curve.v = [0];
    curve.mode = 'linear';
    expect(() => parseBundle(raw)).toThrow(/材质引用/);
  });

  it('v12 独立校验渲染器默认值和离散开关', () => {
    const raw = parseBundle(minimalBundle());
    raw.version = 12;
    raw.defaults.renderer = { khr_hat: false };
    const curve = raw.clips.c_hat_on.curves[0];
    curve.ch = 'renderer';
    expect(parseBundle(raw).defaults.renderer?.khr_hat).toBe(false);
    expect(() => parseBundle({ ...raw, version: 11 })).toThrow(/渲染器/);
    curve.mode = 'linear';
    expect(() => parseBundle(raw)).toThrow(/渲染器/);
    expect(() =>
      parseBundle({
        ...raw,
        defaults: { active: {}, renderer: { khr_hat: 1 } },
      })
    ).toThrow(/默认开关/);
  });

  it('v9 转移按秒兼容，补齐状态和子机器的缺省值', () => {
    const raw = minimalBundle({ version: 9 });
    const layer = raw.playables[0].layers[0];
    const state = layer.states['Hat/INIT'];
    layer.machines.Hat.entries.push({ ...state.transitions[0] });
    parseBundle(raw);
    expect(state.cycleOffset).toBe(0);
    expect(layer.machines.Hat.entries[0]).toMatchObject({
      hasFixedDuration: true,
      offset: 0,
      interruptionSource: 'None',
      orderedInterruption: false,
      canTransitionToSelf: false,
    });
  });

  it('v10 保留归一化转移、负偏移、镜像与零速子树，拒绝不完整的嵌套字段', () => {
    const raw = parseBundle(minimalBundle());
    raw.version = 10;
    const state = raw.playables[0].layers[0].states['Hat/INIT'];
    Object.assign(state.transitions[0], {
      duration: 0.25,
      hasFixedDuration: false,
      offset: -0.1,
      interruptionSource: 'SourceThenDestination',
      orderedInterruption: true,
    });
    const child = {
      threshold: 0,
      pos: [0, 0] as [number, number],
      speed: 0,
      cycleOffset: -0.5,
      mirror: true,
      directBlendParameter: 'Weight',
      motion: { kind: 'clip' as const, clip: 'c_hat_on' },
    };
    state.motion = {
      kind: 'tree',
      blendType: 'Simple1D',
      param: 'Input',
      children: [
        {
          ...child,
          motion: {
            kind: 'tree',
            blendType: 'Direct',
            param: '',
            children: [child],
          },
        },
      ],
    };
    const parsed = parseBundle(structuredClone(raw)).playables[0].layers[0]
      .states['Hat/INIT'];
    expect(parsed.motion).toEqual(state.motion);
    expect(parsed.transitions).toEqual(state.transitions);
    Reflect.deleteProperty(child, 'cycleOffset');
    expect(() => parseBundle(raw)).toThrow(
      /children\[0\].*children\[0\].*cycleOffset/
    );
  });

  it('v10 对机器 Any State 的未知中断模式给出路径', () => {
    const raw = parseBundle(minimalBundle());
    raw.version = 10;
    const layer = raw.playables[0].layers[0];
    layer.machines.Hat.anyState.push({
      ...layer.states['Hat/INIT'].transitions[0],
    });
    Object.assign(layer.machines.Hat.anyState[0], {
      interruptionSource: 'Bad',
    });
    expect(() => parseBundle(raw)).toThrow(/anyState.*interruptionSource/);
  });

  it('编译槽位与曲线同序，重复曲线仍保留对应位置', () => {
    const bundle = minimalBundle();
    const clip = bundle.clips.c_hat_on;
    const curve = clip.curves[0];
    clip.curves.push({ ...curve, path: 'other' }, curve);
    const table = createBindingTable(bundle);
    expect([...table.slotsOf(clip)]).toEqual([0, 1, 0]);
  });

  it('版本超出支持窗口直接报错', () => {
    expect(() => parseBundle({ ...minimalBundle(), version: 1 })).toThrow(
      /版本/
    );
    expect(() =>
      parseBundle({ ...minimalBundle(), version: BUNDLE_VERSION + 1 })
    ).toThrow(/版本/);
  });

  it('旧版本（v6）可读：缺 constraints 时补空数组', () => {
    const raw = minimalBundle();
    const old = { ...raw, version: MIN_BUNDLE_VERSION };
    delete (old as { constraints?: unknown }).constraints;
    expect(parseBundle(old).constraints).toEqual([]);
  });

  it('缺少 vrm 报错', () => {
    const bundle = minimalBundle();
    expect(() =>
      parseBundle({ ...bundle, avatar: { name: 'x', rotationY: 0 } })
    ).toThrow(/vrm/);
  });

  it('正常 bundle 可以解析并给出摘要', () => {
    const bundle = parseBundle(minimalBundle());
    expect(summarize(bundle).clips).toBe(1);
  });

  it('v7 没有 lipsync 时补成 None / 空表', () => {
    expect(parseBundle(minimalBundle()).lipsync).toEqual({
      mode: 'None',
      visemes: [],
    });
  });

  it('v8 的 lipsync 会原样保留', () => {
    const bundle = parseBundle({
      ...minimalBundle(),
      version: 8,
      lipsync: {
        mode: 'VisemeBlendShape',
        visemes: ['vrc.v_sil', 'vrc.v_aa'],
      },
    });
    expect(bundle.lipsync?.mode).toBe('VisemeBlendShape');
    expect(bundle.lipsync?.visemes).toEqual(['vrc.v_sil', 'vrc.v_aa']);
  });

  it('lipsync 结构不对时报错', () => {
    expect(() =>
      parseBundle({ ...minimalBundle(), lipsync: { visemes: [] } })
    ).toThrow(/lipsync/);
    expect(() =>
      parseBundle({ ...minimalBundle(), lipsync: { mode: 'x', visemes: [1] } })
    ).toThrow(/lipsync/);
  });
});

describe('节点索引', () => {
  const buildScene = () => {
    const root = new THREE.Group();
    root.name = 'Body';
    const arm = new THREE.Group();
    arm.name = 'khr_arm';
    const hips = new THREE.Group();
    hips.name = 'Hips';
    const hat = new THREE.Mesh();
    hat.name = 'khr_hat';
    const dup = new THREE.Bone();
    dup.name = 'Hips';

    root.add(arm, hat);
    arm.add(hips);
    hips.add(dup);
    return { root, arm, hips, hat, dup };
  };

  it('按完整路径解析，重名节点各自独立', () => {
    const { root, hips, dup } = buildScene();
    const index = buildNodeIndex(root);

    expect(index.nodes.size).toBe(5);
    expect(resolveNode(index, 'khr_arm/Hips')).toBe(hips);
    expect(resolveNode(index, 'khr_arm/Hips/Hips')).toBe(dup);
    expect(resolveNode(index, '')).toBe(root);
    expect(resolveNode(index, 'nope')).toBeNull();
  });

  it('同名但不同路径不冲突', () => {
    const { root } = buildScene();
    const index = buildNodeIndex(root);
    expect(index.duplicates).toHaveLength(0);
  });
});

describe('悬空引用检查', () => {
  it('指向不存在的 state / clip 会报出来', () => {
    const bundle = parseBundle(minimalBundle());
    expect(findDanglingRefs(bundle)).toHaveLength(0);

    bundle.playables[0].layers[0].states['Hat/INIT'].transitions[0].to =
      'Hat/NOPE';
    expect(findDanglingRefs(bundle).join()).toMatch(/Hat\/NOPE/);

    bundle.playables[0].layers[0].states['Hat/ON'].motion = {
      kind: 'clip',
      clip: 'c_none',
    };
    expect(findDanglingRefs(bundle).join()).toMatch(/c_none/);
  });
});
