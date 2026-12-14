import type {
  AvatarBundle,
  BundleLayer,
  BundleTransition,
  Motion,
  ParamType,
} from '@/lib/unity-animator/types';

/**
 * 参数「角色」推断：从 bundle 结构里算出每个参数在状态机里干什么，
 * 而不是靠参数名的前缀表（那是单个模型的命名习惯，换个模型就失效）。
 *
 * 只有两类名字是硬编码的，且都跟模型无关：
 * 1. VRChat 客户端注入的内置参数（协议级，见 `VRC_BUILTIN_PARAMS`）；
 * 2. 网页里必须自己补的运行时初值（`VRC_RUNTIME_DEFAULTS`）。
 * 其余全部由 `analyzeParamUsage()` 从转移条件、blend tree、曲线通道里统计。
 */

/** 内置参数属于哪块固定 UI */
export type BuiltinGroup = 'gesture' | 'voice' | 'status';

/**
 * VRChat 客户端会写的内置参数（官方文档「Animator Parameters」一节的列表）。
 * 任何 VRChat 头像都吃这几个名字，皮肤/衣服的参数则千差万别——所以这里只钉协议名。
 */
export const VRC_BUILTIN_PARAMS: Record<BuiltinGroup, readonly string[]> = {
  gesture: [
    'GestureLeft',
    'GestureRight',
    'GestureLeftWeight',
    'GestureRightWeight',
    'VRCEmote',
    'AFK',
  ],
  voice: ['Voice', 'Viseme', 'VisemeBlink', 'VisemeSil'],
  status: [
    'Upright',
    'Grounded',
    'Seated',
    'InStation',
    'TrackingType',
    'VRMode',
    'VelocityX',
    'VelocityY',
    'VelocityZ',
    'AngularY',
    'IsLocal',
    'ScaleFactor',
    'ScaleFactorInverse',
    'ScaleModified',
    'ScaleFactorDelta',
    'EyeHeightAsMeters',
    'EyeHeightAsPercent',
    'MuteSelf',
  ],
};

const BUILTIN_INDEX = new Map<string, BuiltinGroup>();
for (const [group, names] of Object.entries(VRC_BUILTIN_PARAMS)) {
  for (const name of names) BUILTIN_INDEX.set(name, group as BuiltinGroup);
}

/** 内置参数返回它所属的固定分组；模型私有参数返回 null */
export function builtinGroupOf(name: string): BuiltinGroup | null {
  return BUILTIN_INDEX.get(name) ?? null;
}

/**
 * 浏览器里必须自己补的客户端参数（VRChat 客户端会写，网页不会）。
 * 值是协议语义而不是某个模型的私有设定：
 * `IsLocal = 1` 是「自己」，`Upright` / `Grounded = 1` 是站着踩在地上，
 * `TrackingType` 留 0（未初始化）——给具体设备值会让模型按错误的输入源分支。
 * 只在参数存在时生效，模型没有这些参数就跳过。
 */
export const VRC_RUNTIME_DEFAULTS: Record<string, number> = {
  IsLocal: 1,
  Upright: 1,
  Grounded: 1,
  TrackingType: 0,
};

/** 单个参数在状态机里的用法统计；计数都是「去重后的对象数」 */
export interface ParamUsage {
  name: string;
  type: ParamType;
  /** 被 transition 条件读到的次数 */
  conditions: number;
  /** 作为 transition 条件时，能到达的 state 里被它开关的节点路径数（≈ 换装开关） */
  toggledNodes: number;
  /** 作为 blend tree 参数时，树里 morph / 材质曲线的去重条数（≈ 外观滑杆） */
  drivenCurves: number;
  /** 被几个 blend tree 当参数用 */
  blendTrees: number;
  /** 被几个 state 当 Motion Time 参数用（`BreastSize` / `Thigh` 这类「扫一条短 clip」的滑杆） */
  motionTime: number;
}

interface UsageDraft {
  name: string;
  type: ParamType;
  conditions: number;
  blendTrees: number;
  motionTime: number;
  /** 去重集合：路径 / `路径|目标` */
  active: Set<string>;
  driven: Set<string>;
}

interface MotionFacts {
  /** 这棵 motion 里的 blend tree 参数 */
  treeParams: Set<string>;
  /** 这棵 motion 里的 active 曲线路径 */
  active: Set<string>;
  /** 这棵 motion 里的 morph / 材质曲线（`路径|目标` 去重） */
  driven: Set<string>;
}

function collectClipKeys(motion: Motion | null, visit: (clip: string) => void) {
  if (!motion) return;
  if (motion.kind === 'clip') {
    visit(motion.clip);
    return;
  }
  for (const child of motion.children) collectClipKeys(child.motion, visit);
}

function collectTreeParams(motion: Motion | null, out: Set<string>) {
  if (!motion || motion.kind !== 'tree') return;
  out.add(motion.param);
  if (motion.paramY) out.add(motion.paramY);
  for (const child of motion.children) collectTreeParams(child.motion, out);
}

/** 机器子树里的 state id（含孙子机器），用于 `toMachine` 转移的目标展开 */
function collectMachineStates(layer: BundleLayer): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [id, state] of Object.entries(layer.states)) {
    let machine: string | undefined = state.machine;
    while (machine) {
      const list = out.get(machine);
      if (list) list.push(id);
      else out.set(machine, [id]);
      machine = layer.machines[machine]?.parent;
    }
  }
  return out;
}

/**
 * 统计每个参数的用法。
 * - `conditions`：转移条件里出现几次（读得越多越像「运行时/状态」参数）；
 * - `toggledNodes`：作为条件时能到达的 state 里、被开关的节点路径集合（换装开关的特征）；
 * - `drivenCurves`：作为 blend tree 参数时树里的 morph / 材质曲线（外观滑杆的特征）。
 *
 * 只做静态遍历，不执行状态机；一个 bundle 算一次即可。
 */
export function analyzeParamUsage(
  bundle: AvatarBundle
): Map<string, ParamUsage> {
  const drafts = new Map<string, UsageDraft>();
  for (const param of bundle.params) {
    drafts.set(param.name, {
      name: param.name,
      type: param.type,
      conditions: 0,
      blendTrees: 0,
      motionTime: 0,
      active: new Set(),
      driven: new Set(),
    });
  }

  for (const playable of bundle.playables) {
    for (const layer of playable.layers) {
      const facts = new Map<string, MotionFacts>();
      const factsOf = (stateId: string): MotionFacts => {
        const cached = facts.get(stateId);
        if (cached) return cached;

        const result: MotionFacts = {
          treeParams: new Set(),
          active: new Set(),
          driven: new Set(),
        };
        const state = layer.states[stateId];
        collectTreeParams(state.motion, result.treeParams);
        collectClipKeys(state.motion, (clipKey) => {
          const clip = bundle.clips[clipKey];
          if (!clip) return;
          for (const curve of clip.curves) {
            if (curve.ch === 'active') result.active.add(curve.path);
            else if (curve.ch === 'morph' || curve.ch === 'mat')
              result.driven.add(`${curve.path}|${curve.target ?? ''}`);
          }
        });
        facts.set(stateId, result);
        return result;
      };

      // Motion Time 参数：state 的播放位置由它给定，动的是这个 state 自己的曲线
      for (const [stateId, state] of Object.entries(layer.states)) {
        if (!state.timeParam) continue;
        const draft = drafts.get(state.timeParam);
        if (!draft) continue;
        draft.motionTime += 1;
        const { active, driven } = factsOf(stateId);
        for (const key of active) draft.active.add(key);
        for (const key of driven) draft.driven.add(key);
      }

      // blend tree 参数：树里的 morph / 材质曲线就是它驱动的
      for (const stateId of Object.keys(layer.states)) {
        const { treeParams, active, driven } = factsOf(stateId);
        if (treeParams.size === 0) continue;
        for (const name of treeParams) {
          const draft = drafts.get(name);
          if (!draft) continue;
          draft.blendTrees += 1;
          for (const key of active) draft.active.add(key);
          for (const key of driven) draft.driven.add(key);
        }
      }

      const statesInMachine = collectMachineStates(layer);
      const applyTransition = (transition: BundleTransition) => {
        const names: string[] = [];
        for (const condition of transition.conditions) {
          const draft = drafts.get(condition.param);
          if (!draft) continue;
          draft.conditions += 1;
          names.push(draft.name);
        }
        if (names.length === 0) return;

        const targets = new Set<string>();
        if (transition.to) targets.add(transition.to);
        if (transition.toMachine) {
          for (const id of statesInMachine.get(transition.toMachine) ?? [])
            targets.add(id);
        }
        for (const id of targets) {
          if (!layer.states[id]) continue;
          const { active, driven } = factsOf(id);
          for (const name of names) {
            const draft = drafts.get(name);
            if (!draft) continue;
            for (const key of active) draft.active.add(key);
            for (const key of driven) draft.driven.add(key);
          }
        }
      };

      for (const state of Object.values(layer.states))
        for (const transition of state.transitions) applyTransition(transition);
      for (const machine of Object.values(layer.machines)) {
        for (const transition of machine.anyState) applyTransition(transition);
        for (const transition of machine.entries) applyTransition(transition);
        for (const transition of machine.exits) applyTransition(transition);
      }
    }
  }

  const usage = new Map<string, ParamUsage>();
  for (const draft of drafts.values()) {
    usage.set(draft.name, {
      name: draft.name,
      type: draft.type,
      conditions: draft.conditions,
      toggledNodes: draft.active.size,
      drivenCurves: draft.driven.size,
      blendTrees: draft.blendTrees,
      motionTime: draft.motionTime,
    });
  }
  return usage;
}

/** 常用区最多放几个开关 / 几个滑杆 */
export const MAX_QUICK_SWITCHES = 6;
export const MAX_QUICK_TUNERS = 4;

/**
 * 开关程度 = 开关节点数 / 被读次数。
 * 换装开关只被几条转移读、直接开关道具（比值高）；
 * 运行时/表情参数被上百条转移读、几乎不直接开关节点（比值接近 0）。
 */
function toggleScore(usage: ParamUsage): number {
  return usage.toggledNodes / Math.max(1, usage.conditions);
}

export interface QuickSuggestion {
  switches: string[];
  tuners: string[];
}

/**
 * 从用法里挑「最常用」的一组参数，作为常用区的初始内容（用户 pin 之后就按用户来）。
 * 两个模型上的实测：
 * - koharu：LOWTWIN/BIKINI/SHOES/BAG/GUN/HAT_ENABLE + EYE_CONTROL_* / BLUSH_ / PALE_TOTAL；
 * - eku（无 `_ENABLE` 后缀、全 CamelCase）：OneSideUp/Sweater/Spats/ChocoBand/Ear/Jacket + Head_Contact。
 */
export function suggestQuickParams(
  bundle: AvatarBundle,
  usage: Map<string, ParamUsage> = analyzeParamUsage(bundle)
): QuickSuggestion {
  const all = [...usage.values()];

  const switches = all
    .filter(
      (item) =>
        item.type === 'bool' &&
        !builtinGroupOf(item.name) &&
        item.conditions > 0 &&
        item.toggledNodes > 0
    )
    .sort(
      (a, b) =>
        toggleScore(b) - toggleScore(a) ||
        b.toggledNodes - a.toggledNodes ||
        a.name.localeCompare(b.name)
    )
    .slice(0, MAX_QUICK_SWITCHES)
    .map((item) => item.name);

  const tuners = all
    .filter(
      (item) =>
        item.type === 'float' &&
        !builtinGroupOf(item.name) &&
        item.drivenCurves > 0
    )
    .sort(
      (a, b) =>
        b.drivenCurves - a.drivenCurves ||
        b.blendTrees - a.blendTrees ||
        a.name.localeCompare(b.name)
    )
    .slice(0, MAX_QUICK_TUNERS)
    .map((item) => item.name);

  return { switches, tuners };
}

/**
 * 参数「没有任何动画读它」——拖滑杆 / 点开关不会有任何反应。
 *
 * 只看**读**：转移条件、blend tree 参数、Motion Time 参数。
 * 被 `setParams` 写入不算（那种参数是驱动程序的输出，用户改它会被下一帧覆盖）。
 * VRChat 协议参数（`Viseme` / `VelocityX`…）由客户端注入，永远标成「有用」。
 *
 * eku 的 `Finger` 就是这种：控制器里声明了、Unity 里也没接任何层，
 * 所以真机与网页都不会有反应（不是运行时的锅）。
 */
export function isUnusedParam(usage: ParamUsage): boolean {
  if (builtinGroupOf(usage.name)) return false;
  return (
    usage.conditions === 0 &&
    usage.blendTrees === 0 &&
    usage.motionTime === 0
  );
}

