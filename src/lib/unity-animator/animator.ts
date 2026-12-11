/**
 * 运行时门面：参数 + 播放层内所有层的状态机 + 顺序合成 + 写盘。
 *
 * M2 的口径（docs §6.4 / §10 M2）：
 * - **所有层都 tick，不管层权重**。koharu 的 FX 里有 8 个权重 0 的层，其中 6 个是 GATE 层，
 *   它们一个曲线都不写，只靠 `setParams` 决定别的层走哪条分支；跳过 tick 会让整条开关链路失效。
 * - 层内先按状态机给出的贡献在累加器里合成一份「这一层的值」，再按层权重顺序叠加到帧结果上。
 * - mask 在采样阶段过滤（`buildMaskFilter`），不做写盘阶段的二次判断。
 * - 层权重 = `layer.weight`（M4 再由 setLayerWeight 动态改）；`solo` 只是调试开关。
 */

import { createAccumulator } from './accumulator';
import { emptyStats, type ApplyStats, type Binder } from './binder';
import { createCompositor } from './composite';
import { curveArity, sampleCurve } from './curve';
import { buildMaskFilter } from './mask';
import { createParams, type ParamStore } from './params';
import {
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
  weight: number;
  /** mask 覆盖的路径数；-1 表示没有 mask */
  mask: number;
  /** 本帧是否真的写了曲线（权重 0 或没有运动时为 false） */
  contributing: boolean;
}

export interface AnimatorSnapshot {
  playable: string;
  layers: LayerStatus[];
  params: Record<string, number>;
  /** 本帧被写过的槽位数 */
  composited: number;
  /** 被 tick 的层数 */
  ticked: number;
}

export interface Animator {
  readonly params: ParamStore;
  setParam(name: string, value: number): void;
  toggleParam(name: string): void;
  update(delta: number): ApplyStats;
  snapshot(): AnimatorSnapshot;
  /** 未实现的行为 / 曲线计数，调试面板用 */
  ignored(): Record<string, number>;
  /** 只看某一层（其余层权重按 0 处理但仍 tick），传 null 取消 */
  setSolo(layerName: string | null): boolean;
  solo(): string | null;
  playable(): BundlePlayable | null;
}

export interface AnimatorOptions {
  /** 默认 'fx'；M3 会同时挂五个播放层 */
  playableId?: string;
}

interface Entry {
  layer: BundleLayer;
  runtime: LayerRuntime;
  filter: Uint8Array | null;
  maskCount: number;
  weight: number;
  host: LayerHost;
  /** 本层所有 clip 会写到的槽位（writeDefaults 用） */
  slots?: number[];
}

export function createAnimator(
  bundle: AvatarBundle,
  binder: Binder,
  options: AnimatorOptions = {}
): Animator {
  const params = createParams(bundle);
  const accumulator = createAccumulator(binder.table);
  const compositor = createCompositor(binder, binder.table);
  const table = binder.table;
  const scratch = [0, 0, 0, 0];
  const ignoredCounts: Record<string, number> = {};

  const selected =
    bundle.playables.find((item) => item.id === (options.playableId ?? 'fx')) ??
    bundle.playables[0] ??
    null;

  const entries: Entry[] = [];

  const resetCache = new Map<BundleState, number[]>();
  let soloName: string | null = null;
  let stats: ApplyStats = emptyStats();
  let composited = 0;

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

  function layerSlots(entry: Entry): number[] {
    if (entry.slots) return entry.slots;
    const all = new Set<number>();
    for (const state of Object.values(entry.layer.states)) {
      for (const slot of slotsOfMotion(state.motion)) all.add(slot);
    }
    entry.slots = [...all];
    return entry.slots;
  }

  /**
   * writeDefaults：该 state 没动画、但本层其它 state 会动的槽位，进入时写回静止值。
   * 只取「本层自己动过的槽位」而不是整张表——整表会把无关骨骼按静止值覆盖下层，
   * 那是 Unity「WD 会遮住下层」的副作用，不是我们想要的层内语义。
   */
  function resetSlotsFor(state: BundleState, entry: Entry): number[] {
    const cached = resetCache.get(state);
    if (cached) return cached;

    const animated = slotsOfMotion(state.motion);
    const slots = layerSlots(entry).filter((index) => !animated.has(index));
    resetCache.set(state, slots);
    return slots;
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
    onLayerWeight() {
      // M4：控制器内层权重
      ignoredCounts.setLayerWeight = (ignoredCounts.setLayerWeight ?? 0) + 1;
    },
    onPlayableWeight() {
      // M3：播放层权重（koharu 的 Action 层靠它从 1 压到 0）
      ignoredCounts.setPlayableWeight =
        (ignoredCounts.setPlayableWeight ?? 0) + 1;
    },
    onUnsupported(what) {
      ignoredCounts[what] = (ignoredCounts[what] ?? 0) + 1;
    },
  };

  /** writeDefaults 的槽位集合依赖「哪一层」，所以每层拿一份薄壳 */
  function hostFor(entry: Entry): LayerHost {
    return { ...host, resetSlots: (state) => resetSlotsFor(state, entry) };
  }

  if (selected) {
    for (const layer of selected.layers) {
      const entry: Entry = {
        layer,
        runtime: createLayerRuntime(layer),
        filter: buildMaskFilter(layer, table),
        maskCount: layer.mask
          ? (layer.mask.bones?.length ?? 0) + (layer.mask.paths?.length ?? 0)
          : -1,
        weight: layer.weight,
        host: null as unknown as LayerHost,
      };
      entry.host = hostFor(entry);
      entries.push(entry);
    }
  }

  function effectiveWeight(entry: Entry): number {
    if (soloName && entry.layer.name !== soloName) return 0;
    return entry.weight;
  }

  function update(delta: number): ApplyStats {
    stats = emptyStats();
    compositor.beginFrame();

    for (const entry of entries) {
      const weight = effectiveWeight(entry);
      // 权重 0 也要 tick：GATE 层就是靠这个改参数
      const contributions = entry.runtime.update(delta, entry.host, weight);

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

      accumulator.flush((index, values, layerWeight) => {
        compositor.blend(index, values, layerWeight);
      });
      accumulator.reset();

      const resets = entry.runtime.takeResets();
      if (resets && weight > 0) {
        for (const index of resets) {
          if (entry.filter && !entry.filter[index]) continue;
          compositor.blendRest(index, weight);
        }
      }
    }

    composited = compositor.count();
    compositor.commit(stats);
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
        return {
          ...snap,
          index: entry.layer.index,
          name: entry.layer.name,
          weight: effectiveWeight(entry),
          mask: entry.maskCount,
          contributing: effectiveWeight(entry) > 0,
        };
      });
      return {
        playable: selected?.id ?? '',
        layers,
        params: params.snapshot(),
        composited,
        ticked: entries.length,
      };
    },
    ignored() {
      return { ...ignoredCounts };
    },
    setSolo(layerName) {
      if (layerName === null) {
        soloName = null;
        return true;
      }
      const found = entries.some((entry) => entry.layer.name === layerName);
      if (found) soloName = layerName;
      return found;
    },
    solo: () => soloName,
    playable: () => selected,
  };
}
