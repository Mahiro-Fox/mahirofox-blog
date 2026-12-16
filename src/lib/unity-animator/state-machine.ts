/**
 * 单层状态机：子状态机、转移判定、状态时间、crossfade、BlendTree。
 *
 * 与 Unity 对齐的口径（见 docs/avatar-animator-runtime.md §6.2）：
 * - 每个活动状态有独立时钟，累计进度判定出口，采样阶段再映射到各叶子片段。
 * - transition.ts 按机器层级和中断配置选择路径，本层只提交一次并处理混合。
 * - 普通过渡推进两侧时钟，中断后从当帧的混合结果继续淡出。
 * - 每帧都会 tick，不管层权重是多少：权重 0 只代表不写骨骼，`setParams` 必须照常执行
 *   （koharu 的 6 个 GATE 层权重全是 0，它们靠改参数驱动别的层）。
 */

import {
  advanceClock,
  createStateClock,
  leafTime,
  type StateClock,
} from './state-clock';
import { createTransitionRouter, type Move } from './transition';
import type {
  BundleClip,
  BundleLayer,
  BundleState,
  BundleTransition,
} from './types';

export interface Contribution {
  clip: BundleClip;
  /** 已经按 loop 取模后的时间 */
  time: number;
  weight: number;
}

/** 中断时保存已经通过遮罩、逐片段增量换算和层内混合的稀疏姿势。 */
export interface FrozenPose {
  slots: { index: number; value: number[]; coverage: number }[];
  weight: number;
}

export interface LayerHost {
  /** 由宿主选择状态进入行为，纯控制器回放可省略。 */
  onEnter?(state: BundleState, host: LayerHost): void;
  freezePose?(
    clips: Contribution[],
    resets: ResetRequest[],
    previous?: FrozenPose
  ): FrozenPose;
  clip(key: string): BundleClip | null;
  getParam(name: string): number;
  setParam(name: string, value: number): void;
  consumeTrigger(name: string): void;
  /** 请求修改控制器内的层权重 */
  onLayerWeight?(
    playable: string,
    layer: number,
    weight: number,
    duration: number
  ): void;
  /** 请求修改播放层权重 */
  onPlayableWeight?(playable: string, weight: number, duration: number): void;
  /** 记录宿主未支持的行为和采样降级 */
  onUnsupported?(what: string): void;
  /**
   * writeDefaults：离开 `leaving` 进入 `entering` 时需要写回静止值的槽位。
   * 取「leaving 的 motion 写过、entering 不写」的槽位（由 animator 用绑定表换算并缓存）。
   */
  writeBackSlots?(leaving: BundleState, entering: BundleState): number[];
  /** 该 state 的 motion 会写到的槽位（修正「淡出收尾时被同帧新状态接走」的过滤用） */
  animatedSlots?(state: BundleState): number[];
}

export interface ResetRequest {
  /** 该 state 没有动画、需要写回静止值的槽位 */
  slots: number[];
  /** 这份静止值的权重（已乘层权重与 crossfade 进度） */
  weight: number;
}

export interface LayerSnapshot {
  state: string;
  stateName: string;
  machine: string;
  normalized: number;
  transition: { from: string; to: string; progress: number } | null;
}

export interface LayerRuntime {
  readonly layer: BundleLayer;
  update(
    delta: number,
    host: LayerHost,
    layerWeight: number,
    buffer?: LayerBuffer
  ): Contribution[];
  currentState(): BundleState | undefined;
  snapshot(): LayerSnapshot;
  /**
   * 当前 state 还有没有「可能走掉」的转移：任一转移条件此刻成立（`hasExitTime` 的
   * 只要求条件成立，时间到了自然会走）就算能走。
   *
   * 用来区分「正在收尾」和「卡死」：AFK 退出链里 `Exit Motion` 是
   * `hasExitTime = 1 + Dummy ifNot 0`，条件成立 → 能走；而 emote 播到一半被清 0 时
   * `Prepare standing` 的出口全是 `VRCEmote == 1..8`，一条都不成立 → 卡死。
   * Action 播放层的门控只该在「卡死」时收权，否则退出动画会被整层掐掉。
   */
  canProgress(host: LayerHost): boolean;
  /** 本帧的 writeDefaults「写回静止值」请求（按帧给出，只在离开状态/过渡期间产生） */
  frozenPose(): FrozenPose | undefined;
  takeResets(): ResetRequest[] | null;
  reset(): void;
}

interface Blend {
  pose?: FrozenPose;
  clips: Contribution[];
  resets: ResetRequest[];
}

/** 播放栈按层顺序消费临时结果。中断快照及独立调用不能借用这块内存。 */
export interface LayerBuffer extends Blend {
  pool: Contribution[];
}
export function createLayerBuffer(): LayerBuffer {
  return { clips: [], resets: [], pool: [] };
}

interface Fade {
  frozen?: Blend;
  fromId: string;
  fromClock: StateClock;
  elapsed: number;
  duration: number;
  /** writeDefaults：淡出状态动过、新状态不动的槽位（按进度 p 写回静止值） */
  resetSlots: number[] | null;
}

const EPS = 1e-4;

export function createLayerRuntime(layer: BundleLayer): LayerRuntime {
  const router = createTransitionRouter(layer);
  const rootMachine = layer.root ?? '';

  let currentId = layer.entry;
  let currentMachine = layer.states[currentId]?.machine ?? rootMachine;
  let clock = createStateClock();
  let fade: Fade | null = null;
  let framePose: FrozenPose | undefined;
  let frameResets: ResetRequest[] = [];
  /** 本帧发起的一次性写回（瞬时转移、淡出收尾） */
  const frameOneShots: number[][] = [];
  let candidates = router.queue(currentId, clock);
  let started = false;

  function currentState(): BundleState | undefined {
    return layer.states[currentId];
  }

  function consume(path: BundleTransition[], host: LayerHost) {
    const names = new Set<string>();
    for (const edge of path)
      for (const condition of edge.conditions) names.add(condition.param);
    for (const name of names) host.consumeTrigger(name);
  }

  function commit(move: Move, host: LayerHost) {
    const { target: toId, fromId, fromClock, transition } = move;
    const target = layer.states[toId];
    const duration =
      transition.hasFixedDuration === false &&
      Number.isFinite(fromClock.duration)
        ? transition.duration * fromClock.duration
        : transition.duration;
    // 冻结层权重为 1 的采样贡献，后续帧仍能响应播放层权重变化。
    const frozen = fade && duration > EPS ? blend(1) : undefined;
    if (frozen && host.freezePose) {
      frozen.pose = host.freezePose(frozen.clips, frozen.resets, frozen.pose);
      frozen.clips.length = 0;
      frozen.resets.length = 0;
    }
    let resetSlots: number[] | null = null;
    if (target.writeDefaults && host.writeBackSlots) {
      const slots = new Set(
        host.writeBackSlots(layer.states[currentId], target)
      );
      if (fade) {
        for (const slot of host.writeBackSlots(
          layer.states[fade.fromId],
          target
        ))
          slots.add(slot);
        for (const slot of fade.frozen?.pose?.slots ?? [])
          slots.add(slot.index);
        for (const slot of fade.resetSlots ?? []) slots.add(slot);
        for (const slot of host.animatedSlots?.(target) ?? [])
          slots.delete(slot);
      }
      if (slots.size) resetSlots = [...slots];
    }

    consume(move.path, host);
    currentId = toId;
    currentMachine = target.machine ?? rootMachine;
    clock = createStateClock(transition.offset);
    fade =
      duration > EPS
        ? { fromId, fromClock, elapsed: 0, duration, resetSlots, frozen }
        : null;
    if (!fade && resetSlots) frameOneShots.push(resetSlots);
    candidates = router.queue(currentId, clock, fade ? move : undefined);
    host.onEnter?.(target, host);
  }

  /** 把一次性写回槽位过滤掉当前状态会写的槽位，再按权重记成本帧请求 */
  function pushOneShots(weight: number, active: BundleState, host: LayerHost) {
    if (frameOneShots.length === 0) return;
    if (weight <= EPS) return;
    let animated: Set<number> | null = null;
    if (host.animatedSlots) {
      animated = new Set(host.animatedSlots(active));
    }
    for (const slots of frameOneShots) {
      if (!animated) {
        frameResets.push({ slots, weight });
        continue;
      }
      const filtered = slots.filter((index) => !animated!.has(index));
      if (filtered.length > 0) frameResets.push({ slots: filtered, weight });
    }
    frameOneShots.length = 0;
  }

  function pushState(buffer: LayerBuffer, source: StateClock, weight: number) {
    if (weight <= EPS) return;
    const { clips, pool } = buffer;
    for (const leaf of source.leaves) {
      const i = clips.length;
      const item = (pool[i] ??= { clip: leaf.clip, time: 0, weight: 0 });
      item.clip = leaf.clip;
      item.time = leafTime(source, leaf);
      item.weight = weight * leaf.weight;
      clips.push(item);
    }
  }

  function blend(weight: number, buffer = createLayerBuffer()): Blend {
    const { clips, resets } = buffer;
    buffer.pose = undefined;
    clips.length = 0;
    resets.length = 0;
    const p = fade ? fade.elapsed / fade.duration : 1;
    if (fade) {
      const source = weight * (1 - p);
      if (fade.frozen) {
        if (fade.frozen.pose)
          buffer.pose = { slots: fade.frozen.pose.slots, weight: source };
        for (const item of fade.frozen.clips)
          if (item.weight * source > EPS)
            clips.push({ ...item, weight: item.weight * source });
        for (const item of fade.frozen.resets)
          if (item.weight * source > EPS)
            resets.push({ ...item, weight: item.weight * source });
      } else pushState(buffer, fade.fromClock, source);
      if (fade.resetSlots)
        resets.push({ slots: fade.resetSlots, weight: weight * p });
    }
    pushState(buffer, clock, weight * p);
    return buffer;
  }

  function update(
    delta: number,
    host: LayerHost,
    layerWeight: number,
    buffer = createLayerBuffer()
  ): Contribution[] {
    framePose = undefined;
    frameResets = buffer.resets;
    frameResets.length = 0;
    buffer.clips.length = 0;
    frameOneShots.length = 0;
    if (!started) {
      started = true;
      const initial = router.initial(host);
      if (!initial) return buffer.clips;
      consume(initial.path, host);
      currentId = initial.target;
      const first = layer.states[currentId];
      currentMachine = first.machine ?? rootMachine;
      candidates = router.queue(currentId, clock);
      host.onEnter?.(first, host);
    }

    const state = currentState();
    if (!state) return buffer.clips;

    const advanced = clock;
    advanceClock(clock, state, host, delta);
    if (fade) {
      const from = layer.states[fade.fromId];
      if (from) advanceClock(fade.fromClock, from, host, delta);
      fade.elapsed += delta;
    }

    if (fade && fade.elapsed >= fade.duration) {
      if (fade.resetSlots) frameOneShots.push(fade.resetSlots);
      fade = null;
      candidates = router.queue(currentId, clock);
    }
    const move = router.pick(candidates, host);
    // 没有开放目标状态中断时，淡入期间跨过的出口留到过渡结束再判。
    for (const group of candidates.groups) {
      if (!group.any) group.clock.previous = group.clock.normalized;
    }
    if (move) commit(move, host);

    const active = currentState();
    if (!active) return buffer.clips;
    // 新状态在切换帧从目标偏移开始，不能重复消耗这一帧的 delta。
    if (clock !== advanced) advanceClock(clock, active, host, 0);

    const result = blend(layerWeight, buffer);
    framePose = result.pose;
    pushOneShots(layerWeight, active, host);
    return result.clips;
  }

  function snapshot(): LayerSnapshot {
    return {
      state: currentId,
      stateName: currentState()?.name ?? currentId,
      machine: currentMachine,
      normalized: clock.normalized,
      transition: fade
        ? {
            from: layer.states[fade.fromId].name,
            to: layer.states[currentId].name,
            progress: fade.elapsed / fade.duration,
          }
        : null,
    };
  }

  return {
    layer,
    update,
    currentState,
    snapshot,
    canProgress(host: LayerHost) {
      return !!fade || !!router.pick(candidates, host, true);
    },
    frozenPose: () => framePose,
    takeResets() {
      return frameResets.length > 0 ? frameResets : null;
    },
    reset() {
      currentId = layer.entry;
      currentMachine = layer.states[currentId]?.machine ?? rootMachine;
      clock = createStateClock();
      fade = null;
      frameResets = [];
      frameOneShots.length = 0;
      candidates = router.queue(currentId, clock);
      framePose = undefined;
      started = false;
    },
  };
}
