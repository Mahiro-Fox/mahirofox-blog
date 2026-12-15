/**
 * 运行时门面：参数 + 五个播放层内所有层的状态机 + 顺序合成 + 写盘。
 *
 * 口径（docs §6.4 / §10 M2-M3）：
 * - **所有层都 tick，不管层权重**。koharu 的 FX 里有 8 个权重 0 的层，其中 6 个是 GATE 层，
 *   它们一个曲线都不写，只靠 `setParams` 决定别的层走哪条分支；跳过 tick 会让整条开关链路失效。
 * - **五个播放层按 VRChat 的固定顺序堆叠**：Base → Additive → Gesture → Action → FX。
 *   顺序决定谁压谁，不能按 bundle 里的数组顺序随便来（导出顺序目前一致，但语义要靠常量钉住）。
 * - 层内先按状态机给出的贡献在累加器里合成一份「这一层的值」，再按有效权重叠加到帧结果上。
 *   additive 层走 `blendAdditive`（加相对静止姿势的增量），其余走 override。
 * - **播放层的初始权重见 `PLAYABLE_DEFAULT_WEIGHT`**：Base / Additive / Gesture / FX 常开，
 *   Action 默认 0，由 `VRCPlayableLayerControl` 抬起来；控制器资产里的层权重不是播放层权重。
 *   （Unity 里索引 0 的层权重恒为 1，这一点在导出时已经固化。）
 * - mask 在采样阶段过滤（`buildMaskFilter`），不做写盘阶段的二次判断。
 * - solo 只是调试开关：被 solo 掉的层权重按 0 算，但**照常 tick**（否则 GATE 链路会断）。
 */

import { createAccumulator } from './accumulator';
import { emptyStats, type ApplyStats, type Binder } from './binder';
import { createCompositor } from './composite';
import { createConstraints, type ConstraintStats } from './constraints';
import { curveArity, sampleCurve } from './curve';
import { visemeValues } from './lipsync';
import {
  buildFxHumanoidFilter,
  buildMaskFilter,
  intersectFilters,
} from './mask';
import { createParams, type ParamStore } from './params';
import {
  createLayerRuntime,
  type LayerHost,
  type LayerRuntime,
  type LayerSnapshot,
} from './state-machine';
import type {
  AvatarBundle,
  BundleClip,
  BundleLayer,
  BundlePlayable,
  BundleState,
  Motion,
} from './types';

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

export interface LayerStatus extends LayerSnapshot {
  index: number;
  name: string;
  /** 所属播放层 id（base / additive / gesture / action / fx） */
  playable: string;
  /** 有效权重 = 层权重 × 播放层权重（含淡入淡出与 solo） */
  weight: number;
  /** mask 覆盖的路径数；-1 表示没有 mask */
  mask: number;
  /** 本帧是否真的写了曲线（权重 0 或没有运动时为 false） */
  contributing: boolean;
}

export interface PlayableStatus {
  id: string;
  name: string;
  blend: 'override' | 'additive';
  /** 当前权重（淡入淡出中会与 goal 不同） */
  weight: number;
  /** 目标权重 */
  goal: number;
  layers: number;
}

export interface AnimatorSnapshot {
  /** 主播放层（默认 fx），单层模式下就是它自己 */
  playable: string;
  playables: PlayableStatus[];
  layers: LayerStatus[];
  params: Record<string, number>;
  /** 本帧被写过的槽位数 */
  composited: number;
  /** 被 tick 的层数 */
  ticked: number;
  /** 约束求值情况（v7 起；没有约束时 total 为 0） */
  constraints: ConstraintStats;
}

export interface Animator {
  readonly params: ParamStore;
  setParam(name: string, value: number): void;
  toggleParam(name: string): void;
  update(delta: number): ApplyStats;
  snapshot(): AnimatorSnapshot;
  /** 未实现的行为 / 曲线计数，调试面板用 */
  ignored(): Record<string, number>;
  /** 只看某一层（其余层权重按 0 处理但仍 tick）；`playable` 用于消歧同名层（两个 Idle） */
  setSolo(layerName: string | null, playable?: string): boolean;
  solo(): string | null;
  playable(): BundlePlayable | null;
  /** 直接设置播放层权重（不走淡入）；id 为 base / additive / gesture / action / fx */
  setPlayableWeight(id: string, weight: number, duration?: number): boolean;
  /**
   * 设置控制器内某一层的权重（`VRCAnimatorLayerControl`）。
   * `id` 是播放层名（Action / FX / ...），`layerIndex` 是该控制器内的层序号，
   * `duration` 秒内线性淡入。本工程这类行为 0 个，接口先补齐以便与 Unity 对齐。
   */
  setLayerWeight(
    id: string,
    layerIndex: number,
    weight: number,
    duration?: number
  ): boolean;
}

export interface AnimatorOptions {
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

interface PlayableState {
  id: string;
  name: string;
  blend: 'override' | 'additive';
  weight: number;
  goal: number;
  /** 淡入淡出速率（单位/秒），0 表示已到位 */
  rate: number;
  layers: number;
}

interface Entry {
  playable: PlayableState;
  layer: BundleLayer;
  /** 控制器内层序号（`VRCAnimatorLayerControl.layer` 指的就是它） */
  index: number;
  runtime: LayerRuntime;
  filter: Uint8Array | null;
  maskCount: number;
  /** 层自身权重；索引 0 恒为 1 */
  weight: number;
  /** setLayerWeight 设定的目标与淡入速率（单位/秒），rate=0 表示已到位 */
  weightGoal: number;
  weightRate: number;
  host: LayerHost;
}

const EPS = 1e-6;

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/** "Action" / "FX" / "Gesture" / "Additive" → bundle 里的播放层 id */
export function playableIdOf(name: string): string {
  return name.toLowerCase();
}

export function createAnimator(
  bundle: AvatarBundle,
  binder: Binder,
  options: AnimatorOptions = {}
): Animator {
  const params = createParams(bundle);
  const accumulator = createAccumulator(binder.table);
  const compositor = createCompositor(binder, binder.table);
  // 约束在动画写完之后求值（Unity 的 LateUpdate）：书的「拿在手里」全靠它
  const constraints = createConstraints(
    (path) => binder.node(path),
    bundle.constraints
  );
  const table = binder.table;
  const scratch = [0, 0, 0, 0];
  // writeDefaults 写回静止值时复用，避免每帧分配
  const restScratch = [0, 0, 0, 0];
  const ignoredCounts: Record<string, number> = {};
  const gateParams = (options.actionGateParams ?? []).filter(Boolean);
  // 口型同步只在模型声明了 Viseme 参数时生效（VRChat 客户端注入的那个）
  const hasViseme = bundle.params.some((item) => item.name === 'Viseme');

  /**
   * additive 层的参考姿势：Unity 默认取「该 clip 自己的第 0 帧」而不是骨架 bind pose。
   * 每个 clip 只算一次，之后按槽位查表；本工程只有 `_khr_wait_additive` 会用到。
   */
  const clipRefs = new WeakMap<BundleClip, Map<number, Float32Array>>();
  function referencesOf(clip: BundleClip): Map<number, Float32Array> {
    const cached = clipRefs.get(clip);
    if (cached) return cached;
    const map = new Map<number, Float32Array>();
    for (const curve of clip.curves) {
      const index = table.indexOf(curve);
      if (index < 0) continue;
      sampleCurve(curve, 0, scratch);
      const arity = curveArity(curve);
      const ref = new Float32Array(arity);
      for (let k = 0; k < arity; k++) ref[k] = scratch[k];
      map.set(index, ref);
    }
    clipRefs.set(clip, map);
    return map;
  }

  const stack = [...bundle.playables].sort(
    (a, b) => rankOf(a.id) - rankOf(b.id)
  );
  const active = options.playableId
    ? stack.filter((item) => item.id === options.playableId)
    : stack;

  const playables: PlayableState[] = active.map((item) => {
    const initial = PLAYABLE_DEFAULT_WEIGHT[item.id] ?? 1;
    return {
      id: item.id,
      name: item.name,
      blend: item.blend,
      weight: initial,
      goal: initial,
      rate: 0,
      layers: item.layers.length,
    };
  });

  const primary =
    active.find((item) => item.id === (options.playableId ?? 'fx')) ??
    active[0] ??
    null;

  const entries: Entry[] = [];

  // FX 层不覆盖人形骨骼（见 mask.ts 的 buildFxHumanoidFilter 与 docs §6.4）
  const humanoidPaths = new Set(
    Object.values(bundle.avatar.humanoid ?? {}).filter(Boolean)
  );
  const fxFilter = options.fxHumanoidWrites
    ? null
    : buildFxHumanoidFilter(table, humanoidPaths);

  let soloName: string | null = null;
  let soloPlayable: string | null = null;
  let stats: ApplyStats = emptyStats();
  let composited = 0;

  function rankOf(id: string): number {
    const rank = PLAYABLE_ORDER.indexOf(id);
    return rank < 0 ? PLAYABLE_ORDER.length : rank;
  }

  function slotsOfMotion(motion: Motion | null): Set<number> {
    const slots = new Set<number>();
    const visit = (item: Motion | null) => {
      if (!item) return;
      if (item.kind === 'clip') {
        const clip = bundle.clips[item.clip];
        if (!clip) return;
        for (const curve of clip.curves) {
          const index = table.indexOf(curve);
          if (index >= 0) slots.add(index);
        }
        return;
      }
      for (const child of item.children) visit(child.motion);
    };
    visit(motion);
    return slots;
  }

  /** 某个 state 的 motion 会写到的槽位（按 state 缓存；writeDefaults 写回范围用） */
  const stateSlotCache = new WeakMap<BundleState, number[]>();
  function animatedSlotsFor(state: BundleState): number[] {
    const cached = stateSlotCache.get(state);
    if (cached) return cached;
    const slots = [...slotsOfMotion(state.motion)];
    stateSlotCache.set(state, slots);
    return slots;
  }

  /**
   * writeDefaults：离开 `leaving` 进入 `entering` 时要写回静止值的槽位 =
   * leaving 动过、entering 不动的槽位。
   *
   * 不能取「整个层的槽位并集」：eku 的 FX 里 Left Hand / Right Hand / Head_Contact_Facial /
   * AFK 都和 Facial 共用同一批脸部 morph 槽位，这些层的空 state 如果按层并集写回，
   * 会把表情层每帧擦掉（切表情/手势脸完全不动）。
   */
  function writeBackSlotsFor(
    leaving: BundleState,
    entering: BundleState
  ): number[] {
    const leavingSlots = animatedSlotsFor(leaving);
    if (leavingSlots.length === 0) return [];
    const enteringSlots = new Set(animatedSlotsFor(entering));
    return leavingSlots.filter((index) => !enteringSlots.has(index));
  }

  /**
   * 门控生效中：Action 播放层不允许被抬起来（见 AnimatorOptions.actionGateParams）。
   *
   * 判定是**两个条件同时成立**：
   * 1. 所有动作参数都为 0（AFK / emote 任意一个在播就放行）；
   * 2. Action 层的状态机已经**走不动了**（`canProgress` 为假）。
   *
   * 只看参数会掐掉收尾动画：AFK 退出是 `In AFK → Exit Motion（播 3.6 s 的 afk_out）
   * → AFK Exiting → exit`，这期间 `AFK` 已经是 0，只看参数就会把整层权重淡到 0，
   * 表现成「身体直接跳回 Standing、只有脸在演退出」（真机 VRChat 是让收尾播完的）。
   * 卡死的情形（emote 播到一半被清 0，`Prepare standing` 的出口全是 `VRCEmote == 1..8`）
   * 依然会被 2 抓住。
   */
  function gatedOff(id: string): boolean {
    if (gateParams.length === 0 || playableIdOf(id) !== 'action') return false;
    const allZero = gateParams.every((name) => (params.get(name) ?? 0) === 0);
    if (!allZero) return false;
    const action = entries.find(
      (item) => item.playable.id === 'action' && item.layer.index === 0
    );
    if (!action) return false;
    return !action.runtime.canProgress(action.host);
  }

  function setPlayableWeight(
    id: string,
    weight: number,
    duration = 0
  ): boolean {
    const target = playables.find((item) => item.id === playableIdOf(id));
    if (!target) return false;
    if (weight > 0 && gatedOff(id)) {
      // 没在播 emote 时把 Action 抬到 1 = 整层盖掉 base，直接拒掉并记账
      ignoredCounts.actionGate = (ignoredCounts.actionGate ?? 0) + 1;
      return false;
    }
    const next = clamp01(weight);
    target.goal = next;
    if (duration <= EPS) {
      target.weight = next;
      target.rate = 0;
    } else {
      target.rate = (next - target.weight) / duration;
    }
    return true;
  }

  /** 淡入淡出推进；koharu 的 Action 层靠这条从 1 压到 0 再放回 1 */
  function tickPlayableWeights(delta: number) {
    for (const item of playables) {
      if (item.rate === 0) continue;
      item.weight += item.rate * delta;
      if (
        (item.rate > 0 && item.weight >= item.goal) ||
        (item.rate < 0 && item.weight <= item.goal)
      ) {
        item.weight = item.goal;
        item.rate = 0;
      }
    }
  }

  function setLayerWeight(
    id: string,
    layerIndex: number,
    weight: number,
    duration = 0
  ): boolean {
    const pid = playableIdOf(id);
    const entry = entries.find(
      (item) => item.playable.id === pid && item.index === layerIndex
    );
    if (!entry) return false;

    const next = clamp01(weight);
    entry.weightGoal = next;
    if (duration <= EPS) {
      entry.weight = next;
      entry.weightRate = 0;
    } else {
      entry.weightRate = (next - entry.weight) / duration;
    }
    return true;
  }

  function tickLayerWeights(delta: number) {
    for (const entry of entries) {
      if (entry.weightRate === 0) continue;
      entry.weight += entry.weightRate * delta;
      if (
        (entry.weightRate > 0 && entry.weight >= entry.weightGoal) ||
        (entry.weightRate < 0 && entry.weight <= entry.weightGoal)
      ) {
        entry.weight = entry.weightGoal;
        entry.weightRate = 0;
      }
    }
  }

  const host: LayerHost = {
    clip(key) {
      return bundle.clips[key] ?? null;
    },
    getParam(name) {
      return params.get(name);
    },
    setParam(name, value) {
      params.set(name, value);
    },
    consumeTrigger(name) {
      params.consumeTrigger(name);
    },
    onLayerWeight(playable, layer, weight, duration) {
      // 本工程 0 个（VRCAnimatorLayerControl）；真遇到时按 Unity 语义改层权重
      if (!setLayerWeight(playable, layer, weight, duration))
        ignoredCounts.setLayerWeight = (ignoredCounts.setLayerWeight ?? 0) + 1;
    },
    onPlayableWeight(playable, weight, duration) {
      setPlayableWeight(playable, weight, duration);
    },
    onUnsupported(what) {
      ignoredCounts[what] = (ignoredCounts[what] ?? 0) + 1;
    },
  };

  /** writeDefaults 的槽位换算依赖绑定表，每层拿一份薄壳 */
  function hostFor(_entry: Entry): LayerHost {
    return {
      ...host,
      writeBackSlots: writeBackSlotsFor,
      animatedSlots: animatedSlotsFor,
    };
  }

  const sourceById = new Map(active.map((item) => [item.id, item]));

  for (const playable of playables) {
    const source = sourceById.get(playable.id);
    if (!source) continue;
    for (let layerIndex = 0; layerIndex < source.layers.length; layerIndex++) {
      const layer = source.layers[layerIndex];
      const base = buildMaskFilter(layer, table);
      const entry: Entry = {
        playable,
        layer,
        index: layerIndex,
        runtime: createLayerRuntime(layer),
        filter: playable.id === 'fx' ? intersectFilters(base, fxFilter) : base,
        maskCount: layer.mask
          ? (layer.mask.bones?.length ?? 0) + (layer.mask.paths?.length ?? 0)
          : -1,
        // 层权重直接取导出值；索引 0 的「恒为 1」已在导出时固化（见 docs §6.4）
        weight: layer.weight,
        weightGoal: layer.weight,
        weightRate: 0,
        host: null as unknown as LayerHost,
      };
      entry.host = hostFor(entry);
      entries.push(entry);
    }
  }

  function effectiveWeight(entry: Entry): number {
    if (soloName) {
      if (entry.layer.name !== soloName) return 0;
      if (soloPlayable && entry.playable.id !== soloPlayable) return 0;
    }
    return entry.weight * entry.playable.weight;
  }

  /**
   * 口型同步：VRChat 客户端在动画求值完之后直接按 `Viseme` 写 blendshape，
   * 不经过 Animator（控制器里的 `LipSyncController` 只负责把嘴「交还」给客户端）。
   * 所以这一步必须排在合成之后，写进去的值才是最终值（见 lipsync.ts）。
   */
  function applyLipsync() {
    if (!hasViseme) return;
    for (const item of visemeValues(bundle.lipsync, params.get('Viseme'))) {
      for (const sink of binder.morphSinks(item.name)) {
        sink.influences[sink.index] = item.value;
        stats.applied++;
      }
    }
  }

  function update(delta: number): ApplyStats {
    stats = emptyStats();
    compositor.beginFrame();
    // VRChat 客户端的门控：没有动作在播时 Action 播放层归 0（见 AnimatorOptions.actionGateParams）。
    // 抬起来的动作在 setPlayableWeight 里就被拒了，这里只负责把残留权重淡出。
    if (gateParams.length > 0 && gatedOff('action')) {
      const action = playables.find((item) => item.id === 'action');
      if (action && action.weight > 0 && action.rate === 0) {
        setPlayableWeight('action', 0, 0.5);
      }
    }

    tickPlayableWeights(delta);
    tickLayerWeights(delta);

    for (const entry of entries) {
      const weight = effectiveWeight(entry);
      // 权重 0 也要 tick：GATE 层就是靠这个改参数
      const contributions = entry.runtime.update(delta, entry.host, weight);
      const additive = entry.layer.blend === 'additive';

      // additive 层的参考姿势取「本帧权重最大的那段 clip」的第 0 帧；
      // 本工程的 additive 层是单 state 单 clip，跨 clip 的 crossfade 只剩理论误差。
      let references: Map<number, Float32Array> | null = null;
      if (additive && weight > 0) {
        let dominant: BundleClip | null = null;
        let dominantWeight = -1;
        for (const contribution of contributions) {
          if (contribution.weight > dominantWeight) {
            dominant = contribution.clip;
            dominantWeight = contribution.weight;
          }
        }
        if (dominant) references = referencesOf(dominant);
      }

      if (weight > 0) {
        for (const contribution of contributions) {
          for (const curve of contribution.clip.curves) {
            const index = table.indexOf(curve);
            if (index < 0) continue;
            if (entry.filter && !entry.filter[index]) continue;
            sampleCurve(curve, contribution.time, scratch);
            accumulator.add(
              index,
              scratch,
              curveArity(curve),
              contribution.weight
            );
          }
        }
      }

      // writeDefaults「离开状态写回」的静止值按一个贡献加进累加器，和动画曲线一起按权重混合：
      // crossfade 期间 from 的动画 (1-p) 与静止值 (p) 线性交接；瞬时转移/淡出收尾按满权重
      // 写一次。只在离开时产生请求（稳态不写），详见 state-machine.ts 的 enterState 与 docs §6.5。
      const resets = entry.runtime.takeResets();
      if (resets && weight > 0) {
        for (const request of resets) {
          if (request.weight <= 0) continue;
          for (const index of request.slots) {
            if (entry.filter && !entry.filter[index]) continue;
            if (!binder.base(index, restScratch)) continue;
            const arity = Math.max(1, Math.min(4, table.refs[index].arity));
            accumulator.add(index, restScratch, arity, request.weight);
          }
        }
      }

      accumulator.flush((index, values, layerWeight) => {
        if (additive)
          compositor.blendAdditive(
            index,
            values,
            layerWeight,
            references?.get(index)
          );
        else compositor.blend(index, values, layerWeight);
      });
      accumulator.reset();
    }

    composited = compositor.count();
    compositor.commit(stats);
    // 口型在动画之后写（与 VRChat 客户端同序），否则会被 LipSyncController 的 clip 盖回去
    applyLipsync();
    // 动画写完再跑约束：父约束会把节点直接摆到源骨骼上（AFK 的书 → Hand.R）
    constraints.apply();
    return stats;
  }

  return {
    params,
    setParam(name, value) {
      params.set(name, value);
    },
    toggleParam(name) {
      params.toggle(name);
    },
    update,
    snapshot() {
      const layers: LayerStatus[] = entries.map((entry) => {
        const snap = entry.runtime.snapshot();
        const weight = effectiveWeight(entry);
        return {
          ...snap,
          index: entry.layer.index,
          name: entry.layer.name,
          playable: entry.playable.id,
          weight,
          mask: entry.maskCount,
          contributing: weight > 0,
        };
      });
      return {
        playable: primary?.id ?? '',
        playables: playables.map((item) => ({
          id: item.id,
          name: item.name,
          blend: item.blend,
          weight: item.weight,
          goal: item.goal,
          layers: item.layers,
        })),
        layers,
        params: params.snapshot(),
        composited,
        ticked: entries.length,
        constraints: constraints.stats(),
      };
    },
    ignored() {
      return { ...ignoredCounts };
    },
    setSolo(layerName, playable) {
      if (layerName === null) {
        soloName = null;
        soloPlayable = null;
        return true;
      }
      const found = entries.some(
        (entry) =>
          entry.layer.name === layerName &&
          (!playable || entry.playable.id === playable)
      );
      if (found) {
        soloName = layerName;
        soloPlayable = playable ?? null;
      }
      return found;
    },
    solo: () => soloName,
    playable: () => primary,
    setPlayableWeight,
    setLayerWeight,
  };
}
