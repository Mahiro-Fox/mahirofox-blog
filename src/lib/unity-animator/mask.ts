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
    if (ref.ch === 'morph' || ref.ch === 'mat') {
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
