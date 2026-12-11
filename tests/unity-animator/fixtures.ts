/** 测试用最小 bundle 与状态机 fixture，避免每个用例重抄一遍契约字段 */

import type {
  AvatarBundle,
  BundleClip,
  BundleLayer,
  BundleMachine,
  BundleParam,
  BundlePlayable,
  BundleState,
} from '@/lib/unity-animator/types';

export function clip(
  name: string,
  overrides: Partial<BundleClip> = {}
): BundleClip {
  return { name, duration: 1, loop: true, curves: [], ...overrides };
}

export function state(
  name: string,
  overrides: Partial<BundleState> = {}
): BundleState {
  return {
    name,
    machine: '',
    speed: 1,
    mirror: false,
    writeDefaults: false,
    motion: null,
    behaviours: [],
    transitions: [],
    ...overrides,
  };
}

export function layer(
  name: string,
  entry: string,
  states: BundleState[],
  overrides: Partial<BundleLayer> = {}
): BundleLayer {
  const entryId = `${name}/${entry}`;
  const scoped = states.map((item) => ({
    ...item,
    machine: item.machine || name,
  }));
  const { machines: machineOverrides, ...rest } = overrides;

  const machines: Record<string, BundleMachine> = {
    ...(machineOverrides ?? {}),
  };
  const base: BundleMachine = {
    name,
    default: entryId,
    entries: [],
    anyState: [],
    exits: [],
  };
  machines[name] = { ...base, ...(machines[name] ?? {}) };

  return {
    index: 0,
    name,
    weight: 1,
    blend: 'override',
    mask: null,
    entry: entryId,
    root: name,
    states: Object.fromEntries(
      scoped.map((item) => [`${name}/${item.name}`, item])
    ),
    ...rest,
    machines,
  };
}

export function makeBundle(input: {
  params?: BundleParam[];
  clips?: Record<string, BundleClip>;
  layers?: BundleLayer[];
  playableWeight?: number;
  /** 多播放层场景（M3 五层堆栈）；传了就忽略 `layers` */
  playables?: BundlePlayable[];
  /** 人形骨骼名 → 路径（FX 层过滤用） */
  humanoid?: Record<string, string>;
}): AvatarBundle {
  const playable: BundlePlayable = {
    id: 'fx',
    name: 'FX',
    weight: input.playableWeight ?? 1,
    blend: 'override',
    layers: input.layers ?? [],
  };
  const playables = input.playables ?? [playable];

  return {
    version: 5,
    avatar: {
      name: 'test',
      vrm: '/test.vrm',
      rotationY: 0,
      humanoid: input.humanoid,
    },
    params: input.params ?? [],
    playables,
    defaults: { active: {} },
    clips: input.clips ?? {},
    stats: {
      layers: playables.reduce((sum, item) => sum + item.layers.length, 0),
      states: 0,
      transitions: 0,
      clips: Object.keys(input.clips ?? {}).length,
      curves: 0,
      unsupportedCurves: 0,
      ignoredBehaviours: 0,
      humanoidClips: 0,
      mirroredStates: 0,
    },
  };
}

/** 单个播放层的小包装，供五层堆栈的用例拼装 */
export function playable(
  id: string,
  layers: BundleLayer[],
  blend: 'override' | 'additive' = 'override'
): BundlePlayable {
  return { id, name: id.toUpperCase(), weight: 1, blend, layers };
}
