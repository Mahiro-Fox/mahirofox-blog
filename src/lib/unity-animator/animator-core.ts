/** 通用 Animator。按输入顺序运行控制器，宿主可注入状态行为和帧前、帧后策略。 */
import { emptyStats, type ApplyStats, type Binder } from './binder';
import { createCompositor } from './composite';
import type { ConstraintStats } from './constraints';
import { createLayerSampler } from './layer-sampler';
import { buildMaskFilter, intersectFilters } from './mask';
import { createParams, type ParamStore } from './params';
import {
  createLayerBuffer,
  createLayerRuntime,
  type LayerHost,
  type LayerRuntime,
  type LayerSnapshot,
} from './state-machine';
import type {
  AvatarBundle,
  BundleLayer,
  BundlePlayable,
  BundleState,
  Motion,
} from './types';

export interface LayerStatus extends LayerSnapshot {
  index: number;
  name: string;
  /** 所属播放层 id */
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
  /** 主播放层，单层模式下就是它自己 */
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
  setSolo(layerName: string | null, playable?: string, index?: number): boolean;
  solo(): string | null;
  playable(): BundlePlayable | null;
  /** 设置播放层权重，duration 以秒计 */
  setPlayableWeight(id: string, weight: number, duration?: number): boolean;
  /**
   * 设置控制器内某一层的权重。
   * `id` 是播放层名（Action / FX / ...），`layerIndex` 是该控制器内的层序号，
   * `duration` 秒内线性淡入。
   */
  setLayerWeight(
    id: string,
    layerIndex: number,
    weight: number,
    duration?: number
  ): boolean;
}

/** 宿主只通过这些操作检查状态和发出权重请求，不持有内部状态机。 */
export interface PlaybackContext {
  params: ParamStore;
  playable(id: string): Readonly<PlayableStatus> | undefined;
  canProgress(id: string, layerIndex: number): boolean | undefined;
  setPlayableWeight: Animator['setPlayableWeight'];
  report(name: string): void;
}

export interface CoreOptions {
  playableId?: string;
  primaryId?: string;
  initialWeight?(playable: BundlePlayable): number;
  normalizeId?(id: string): string;
  filter?(id: string): Uint8Array | null;
  onEnter?: LayerHost['onEnter'];
  beforeUpdate?(context: PlaybackContext): void;
  allowWeight?(context: PlaybackContext, id: string, weight: number): boolean;
  afterPose?(params: ParamStore, stats: ApplyStats, delta: number): void;
  constraintStats?(): ConstraintStats;
}

interface WeightRamp {
  weight: number;
  goal: number;
  rate: number;
}

type PlayableState = PlayableStatus & WeightRamp;

interface Entry extends WeightRamp {
  playable: PlayableState;
  layer: BundleLayer;
  /** 控制器内层序号 */
  index: number;
  runtime: LayerRuntime;
  filter: Uint8Array | null;
  maskCount: number;
  host: LayerHost;
}

const EPS = 1e-6;

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/** 控制器层、播放层统一从当前值开始淡入，重复设置目标不会跳回起点。 */
function setWeight(item: WeightRamp, weight: number, duration: number) {
  item.goal = clamp01(weight);
  if (duration <= EPS) {
    item.weight = item.goal;
    item.rate = 0;
  } else item.rate = (item.goal - item.weight) / duration;
}

function advanceWeight(item: WeightRamp, delta: number) {
  if (!item.rate) return;
  item.weight += item.rate * delta;
  if ((item.goal - item.weight) * item.rate <= 0) {
    item.weight = item.goal;
    item.rate = 0;
  }
}

export function createAnimatorCore(
  bundle: AvatarBundle,
  binder: Binder,
  options: CoreOptions = {}
): Animator {
  const normalizeId = options.normalizeId ?? ((id: string) => id);
  const params = createParams(bundle);
  const compositor = createCompositor(binder, params);
  const sampler = createLayerSampler(binder.table, compositor.base);

  const table = binder.table;
  const ignoredCounts: Record<string, number> = {};
  const stack = bundle.playables;
  const active = options.playableId
    ? stack.filter((item) => item.id === options.playableId)
    : stack;

  const playables: PlayableState[] = active.map((item) => {
    const initial = clamp01(options.initialWeight?.(item) ?? item.weight);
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
    active.find(
      (item) => item.id === (options.playableId ?? options.primaryId)
    ) ??
    active[0] ??
    null;

  const entries: Entry[] = [];

  let soloName: string | null = null;
  let soloPlayable: string | null = null;
  let soloIndex: number | undefined;
  const layerBuffer = createLayerBuffer();
  let composited = 0;

  function slotsOfMotion(motion: Motion | null): Set<number> {
    const slots = new Set<number>();
    const visit = (item: Motion | null) => {
      if (!item) return;
      if (item.kind === 'clip') {
        const clip = bundle.clips[item.clip];
        if (!clip) return;
        for (const index of table.slotsOf(clip)) slots.add(index);
        return;
      }
      for (const child of item.children) visit(child.motion);
    };
    visit(motion);
    return slots;
  }

  /** 某个 state 的 motion 会写到的槽位（按 state 缓存；writeDefaults 写回范围用） */
  const stateSlotCache = new WeakMap<
    BundleState,
    { set: Set<number>; list: number[] }
  >();
  function stateSlots(state: BundleState) {
    let cached = stateSlotCache.get(state);
    if (!cached) {
      const set = slotsOfMotion(state.motion);
      cached = { set, list: [...set] };
      stateSlotCache.set(state, cached);
    }
    return cached;
  }
  function animatedSlotsFor(state: BundleState) {
    return stateSlots(state).list;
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
    const enteringSlots = stateSlots(entering).set;
    return leavingSlots.filter((index) => !enteringSlots.has(index));
  }

  const layersById = new Map<string, Entry[]>();
  const byId = new Map(playables.map((item) => [item.id, item]));
  function report(name: string) {
    ignoredCounts[name] = (ignoredCounts[name] ?? 0) + 1;
  }
  const context: PlaybackContext = {
    params,
    report,
    setPlayableWeight,
    playable: (id) => byId.get(normalizeId(id)),
    canProgress(id, index) {
      const entry = layersById.get(normalizeId(id))?.[index];
      return entry?.runtime.canProgress(entry.host);
    },
  };

  function setPlayableWeight(
    id: string,
    weight: number,
    duration = 0
  ): boolean {
    const target = byId.get(normalizeId(id));
    if (!target) return false;
    if (options.allowWeight?.(context, target.id, weight) === false)
      return false;
    setWeight(target, weight, duration);
    return true;
  }

  function setLayerWeight(
    id: string,
    layerIndex: number,
    weight: number,
    duration = 0
  ): boolean {
    const entry = layersById.get(normalizeId(id))?.[layerIndex];
    if (!entry) return false;
    setWeight(entry, weight, duration);
    return true;
  }

  const host: LayerHost = {
    onEnter: options.onEnter,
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
      if (!setLayerWeight(playable, layer, weight, duration))
        report('setLayerWeight');
    },
    onPlayableWeight(playable, weight, duration) {
      setPlayableWeight(playable, weight, duration);
    },
    onUnsupported: report,
  };

  /** writeDefaults 的槽位换算依赖绑定表，每层拿一份薄壳 */
  function hostFor(layer: BundleLayer, filter: Uint8Array | null): LayerHost {
    return {
      ...host,
      freezePose: (clips, resets, previous) =>
        sampler.freeze(
          layer.blend === 'additive',
          filter,
          clips,
          resets,
          previous
        ),
      writeBackSlots: writeBackSlotsFor,
      animatedSlots: animatedSlotsFor,
    };
  }

  for (const [i, playable] of playables.entries()) {
    const source = active[i];
    const layers: Entry[] = [];
    layersById.set(playable.id, layers);
    const playableFilter = options.filter?.(playable.id) ?? null;
    for (let layerIndex = 0; layerIndex < source.layers.length; layerIndex++) {
      const layer = source.layers[layerIndex];
      const filter = intersectFilters(
        buildMaskFilter(layer, table),
        playableFilter
      );
      const entry: Entry = {
        playable,
        layer,
        index: layerIndex,
        runtime: createLayerRuntime(layer),
        filter,
        maskCount: layer.mask
          ? (layer.mask.bones?.length ?? 0) + (layer.mask.paths?.length ?? 0)
          : -1,
        // 层权重直接取导出值；索引 0 的「恒为 1」已在导出时固化（见 docs §6.4）
        weight: layer.weight,
        goal: layer.weight,
        rate: 0,
        host: hostFor(layer, filter),
      };
      layers.push(entry);
      entries.push(entry);
    }
  }

  function effectiveWeight(entry: Entry): number {
    if (soloName) {
      if (entry.layer.name !== soloName) return 0;
      if (soloPlayable && entry.playable.id !== soloPlayable) return 0;
      if (soloIndex !== undefined && entry.layer.index !== soloIndex) return 0;
    }
    return entry.weight * entry.playable.weight;
  }

  function update(delta: number): ApplyStats {
    const stats = emptyStats();
    compositor.beginFrame();
    options.beforeUpdate?.(context);
    for (const playable of playables) advanceWeight(playable, delta);
    for (const layer of entries) advanceWeight(layer, delta);

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const weight = effectiveWeight(entry);
      // 权重 0 的 GATE 层继续跑行为。层内单位权重避免 Direct 树归一化吞掉外部层权重。
      const clips = entry.runtime.update(
        delta,
        entry.host,
        weight > 0 ? 1 : 0,
        layerBuffer
      );
      const additive = entry.layer.blend === 'additive';
      const state = entry.runtime.currentState();
      compositor.beginLayer(
        i,
        weight,
        additive,
        !!state && !state.writeDefaults,
        state && weight > 0 ? stateSlots(state).set : undefined
      );
      if (weight <= 0) continue;
      sampler.mix(
        additive,
        entry.filter,
        clips,
        entry.runtime.takeResets(),
        entry.runtime.frozenPose(),
        compositor.blend
      );
    }

    composited = compositor.commit(stats);
    options.afterPose?.(params, stats, delta);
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
        constraints: options.constraintStats?.() ?? {
          total: 0,
          applied: 0,
          passes: 0,
          cycles: 0,
          unconverged: 0,
          missing: [],
          unsupported: [],
        },
      };
    },
    ignored() {
      return { ...ignoredCounts };
    },
    setSolo(layerName, playable, index) {
      if (layerName === null) {
        soloName = null;
        soloPlayable = null;
        soloIndex = undefined;
        return true;
      }
      const found = entries.some(
        (entry) =>
          entry.layer.name === layerName &&
          (!playable || entry.playable.id === playable) &&
          (index === undefined || entry.layer.index === index)
      );
      if (found) {
        soloName = layerName;
        soloPlayable = playable ?? null;
        soloIndex = index;
      }
      return found;
    },
    solo: () => soloName,
    playable: () => primary,
    setPlayableWeight,
    setLayerWeight,
  };
}
