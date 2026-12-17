/**
 * AvatarMask → 绑定槽位过滤器。
 *
 * Unity 的层 mask 是「这条曲线要不要写」的开关，不是权重混合：没勾中的骨骼/物件保持上一层
 * （或静止姿势）的值。所以这里做成一张 `Uint8Array`，采样阶段直接跳过不匹配的曲线，
 * 比在写盘阶段再判断省一次遍历。
 *
 * 匹配规则（与 Unity 语义对齐）：
 * - `mask.bones`（humanoid 部分展开的骨骼路径）与 `mask.paths`（勾选的 transform 路径）
 *   都是**精确路径**比较。导出器已经把这些路径按层级展开好，所以不做前缀推断——
 *   前缀推断会把 `PB_wing_head` 下没勾中的子骨骼也放进来，正好是 Unity 不做的事。
 * - `morph` / `mat` 通道不受 mask 影响。AvatarMask 的 UI 里只有 humanoid 与 transform 两段，
 *   没有 blendShape / 材质属性；本项目里 ACTION 层（唯一带 mask 的 FX 层）动的是骨骼与翅膀变换，
 *   这条假设不影响验收项，但记录在 docs §12 风险表里待真机复核。
 */

import type { BindingTable } from './bindings';
import type { BundleLayer } from './types';

export function buildMaskFilter(
  layer: BundleLayer,
  table: BindingTable
): Uint8Array | null {
  const mask = layer.mask;
  if (!mask) return null;

  const allow = new Set<string>();
  for (const path of mask.bones ?? []) allow.add(path);
  for (const path of mask.paths ?? []) allow.add(path);

  const flags = new Uint8Array(table.refs.length);
  for (let i = 0; i < table.refs.length; i++) {
    const ref = table.refs[i];
    if (
      ref.ch === 'param' ||
      ref.ch === 'morph' ||
      ref.ch === 'mat' ||
      ref.ch === 'materialSlot'
    ) {
      flags[i] = 1;
      continue;
    }
    flags[i] = allow.has(ref.path) ? 1 : 0;
  }
  return flags;
}

/** 该层是否真的在限制绑定（用于面板显示 / 统计） */
export function maskCovers(layer: BundleLayer): number {
  if (!layer.mask) return -1;
  return (layer.mask.bones?.length ?? 0) + (layer.mask.paths?.length ?? 0);
}

/**
 * FX 播放层的人形骨骼过滤器。
 *
 * 为什么需要：Unity 里 FX 是最后叠加的播放层，但它的职责是表情 / 材质 / 道具。koharu 的
 * FX/ACTION 层恒定按权重 1 写全身（`IDLE Stand` = `c__khr_wait_base`，52 条曲线含手指，
 * 整层 7561 条人形曲线），照 Unity 的顺序叠加会把 **base 的移动和 Gesture 的手势一起压死**
 * ——实测 `VelocityZ=2` 时 `UpperLeg.L` 一动不动、`GestureLeft=1` 时手指不变。
 * 而 VRChat 里这个头像走路和手势都正常，说明 FX 层的人形 transform 写入不参与混合
 * （docs §6.4 有实测数据）。
 *
 * 只挡「人形骨骼自己的 transform 通道」：挂在 `Hand.R` 下的枪、`khr_hat` 这类道具，
 * 以及 morph / active / 材质通道都不受影响，FX 的本职工作照旧。
 */
export function buildFxHumanoidFilter(
  table: BindingTable,
  humanoid: ReadonlySet<string>
): Uint8Array | null {
  if (humanoid.size === 0) return null;
  const flags = new Uint8Array(table.refs.length).fill(1);
  let blocked = 0;
  for (let i = 0; i < table.refs.length; i++) {
    const ref = table.refs[i];
    if (ref.ch !== 'rot' && ref.ch !== 'pos' && ref.ch !== 'scale') continue;
    if (humanoid.has(ref.path)) {
      flags[i] = 0;
      blocked += 1;
    }
  }
  return blocked > 0 ? flags : null;
}

/** 合并两张过滤器（都允许才允许） */
export function intersectFilters(
  a: Uint8Array | null,
  b: Uint8Array | null
): Uint8Array | null {
  if (!a) return b;
  if (!b) return a;
  const merged = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) merged[i] = a[i] && b[i] ? 1 : 0;
  return merged;
}
