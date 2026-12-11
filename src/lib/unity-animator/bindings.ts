/**
 * 绑定表：把 bundle 里所有曲线收敛成「绑定槽位」。
 *
 * 槽位在建 animator 时一次算好，运行时按数字下标累加，避免每帧拼字符串键。
 * 同一个槽位代表同一组 (path, 通道, target)：所有动画里对 `khr_hat` 的 `active`
 * 写入共享一个槽位，crossfade 时两段动画的贡献才能正确相加。
 */

import { curveArity } from './curve';
import type { AvatarBundle, BundleCurve, CurveChannel } from './types';

export interface BindingRef {
  /** 调试与快照用的可读键 */
  key: string;
  path: string;
  ch: CurveChannel;
  target?: string;
  /** 元数（mat 通道可能是 1 或 4），取该槽位下所有曲线的最大值 */
  arity: number;
}

export interface BindingTable {
  refs: BindingRef[];
  /** 曲线 → 槽位下标；跨 bundle 的曲线返回 -1 */
  indexOf(curve: BundleCurve): number;
}

export function bindingKey(curve: BundleCurve): string {
  return `${curve.ch}|${curve.path}|${curve.target ?? ''}`;
}

export function createBindingTable(bundle: AvatarBundle): BindingTable {
  const refs: BindingRef[] = [];
  const byKey = new Map<string, number>();
  const curveIndex = new WeakMap<BundleCurve, number>();

  for (const clip of Object.values(bundle.clips)) {
    for (const curve of clip.curves) {
      if (curveIndex.has(curve)) continue;

      const key = bindingKey(curve);
      let index = byKey.get(key);
      if (index === undefined) {
        index = refs.length;
        byKey.set(key, index);
        refs.push({
          key,
          path: curve.path,
          ch: curve.ch,
          target: curve.target,
          arity: 1,
        });
      }

      curveIndex.set(curve, index);
      const arity = curveArity(curve);
      if (arity > refs[index].arity) refs[index].arity = arity;
    }
  }

  return {
    refs,
    indexOf: (curve) => curveIndex.get(curve) ?? -1,
  };
}
