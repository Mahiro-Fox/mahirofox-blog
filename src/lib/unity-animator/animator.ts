/** Avatar Lab 默认入口。VRChat 的播放顺序、权重门控和后处理只在这里装配。 */
import type { Object3D } from 'three';
import {
  createAnimatorCore,
  type Animator,
  type PlaybackContext,
} from './animator-core';
import type { Binder } from './binder';
import { createConstraints } from './constraints';
import { createLipSync } from './lipsync';
import { buildFxHumanoidFilter } from './mask';
import { avatarParams } from './params';
import type { AvatarBundle } from './types';
import { runVrcBehaviours } from './vrc-behaviours';

export {
  createAnimatorCore,
  type Animator,
  type AnimatorSnapshot,
  type LayerStatus,
  type PlayableStatus,
  type CoreOptions,
} from './animator-core';

/** VRChat 五层的堆叠顺序；不在表里的播放层排在最后 */
export const PLAYABLE_ORDER = ['base', 'additive', 'gesture', 'action', 'fx'];

/**
 * 播放层初始权重。VRChat 运行时口径：Base / Additive / Gesture / FX 常开，
 * **Action 默认 0**，由 Action 状态里的 `VRCPlayableLayerControl` 抬到 1（koharu 有 42 条）。
 * 控制器资产里的 defaultWeight 是「层」的字段，不是播放层的，不能直接拿来当初始值。
 */
export const PLAYABLE_DEFAULT_WEIGHT: Record<string, number> = {
  base: 1,
  additive: 1,
  gesture: 1,
  action: 0,
  fx: 1,
};

export interface AnimatorOptions {
  /** 宿主在本帧姿势与口型写入后、约束读取物理输入前推进骨架。 */
  beforeConstraints?(delta: number): void;
  /** 本帧由物理系统驱动的弹簧关节，用于隔离约束环的物理输入。 */
  springBones?: ReadonlySet<Object3D>;
  /**
   * 只挂某一个播放层（调试/单层定位用）；不传则按五层堆栈。
   * M2 的调试台传的就是 'fx'。
   */
  playableId?: string;
  /**
   * 允许 FX 层写人形骨骼（默认 false）。默认行为与 VRChat 一致：
   * FX 只负责表情 / 材质 / 道具，不抢 base 的移动与 Gesture 的手势。
   * 打开只用于对照「按 Unity 顺序叠加会怎样」。
   */
  fxHumanoidWrites?: boolean;
  /**
   * VRChat 客户端的 Action 播放层门控：这些参数**全为 0** 时认为「没有动作在播」，
   * 把 Action 播放层权重压回 0，并拒绝行为再把它抬起来。
   *
   * koharu 的 `Prepare standing` 只有 `VRCEmote == 17..24` 的出口，emote 播到一半被清 0 时
   * 会停在那里，而它的 state 行为已经把 Action 权重抬到 1 —— Action 层带全身 humanoid mask，
   * 权重 1 会整层盖掉 base（走路僵住）。真实客户端自己管这个播放层，网页端得补一手。
   *
   * **不能只认 `VRCEmote`**：AFK 走的是另一条链路（`AFK` 参数 → `AFK Entering` 把 Action
   * 抬到 1），只按 emote 判断的话 AFK 的全身动作会被一起拒掉，只剩 FX 的脸部表情在动。
   * 页面传 `['VRCEmote', 'AFK']`；不传则完全按控制器逻辑跑。
   */
  actionGateParams?: string[];
}

/** "Action" / "FX" / "Gesture" / "Additive" → bundle 里的播放层 id */
export function playableIdOf(name: string): string {
  return name.toLowerCase();
}

function rankOf(id: string): number {
  const rank = PLAYABLE_ORDER.indexOf(id);
  return rank < 0 ? PLAYABLE_ORDER.length : rank;
}

export function createAnimator(
  bundle: AvatarBundle,
  binder: Binder,
  options: AnimatorOptions = {}
): Animator {
  const gateParams = (options.actionGateParams ?? []).filter(Boolean);
  const lipSync = createLipSync(bundle, binder);
  const constraints = createConstraints(
    (path) => binder.node(path),
    bundle.constraints,
    options.springBones
  );
  const humanoidPaths = new Set(
    Object.values(bundle.avatar.humanoid ?? {}).filter(Boolean)
  );
  const fxFilter = options.fxHumanoidWrites
    ? null
    : buildFxHumanoidFilter(binder.table, humanoidPaths);
  const playables = [...bundle.playables].sort(
    (a, b) => rankOf(a.id) - rankOf(b.id)
  );

  // AFK 清零后仍需走完 Exit Motion。只有所有动作参数归零且首层无可用出口时才收权。
  function gatedOff(context: PlaybackContext) {
    return (
      gateParams.length > 0 &&
      gateParams.every((name) => context.params.get(name) === 0) &&
      context.canProgress('action', 0) === false
    );
  }

  return createAnimatorCore(
    { ...bundle, params: avatarParams(bundle), playables },
    binder,
    {
      playableId: options.playableId,
      primaryId: 'fx',
      initialWeight: (item) => PLAYABLE_DEFAULT_WEIGHT[item.id] ?? 1,
      normalizeId: playableIdOf,
      filter: (id) => (id === 'fx' ? fxFilter : null),
      onEnter: runVrcBehaviours,
      allowWeight(context, id, weight) {
        if (id !== 'action' || weight <= 0 || !gatedOff(context)) return true;
        context.report('actionGate');
        return false;
      },
      beforeUpdate(context) {
        const action = context.playable('action');
        if (
          action &&
          action.weight > 0 &&
          action.weight === action.goal &&
          gatedOff(context)
        )
          context.setPlayableWeight('action', 0, 0.5);
      },
      afterPose(params, stats, delta) {
        lipSync(params, stats);
        options.beforeConstraints?.(delta);
        constraints.apply();
      },
      constraintStats: () => constraints.stats(),
    }
  );
}
