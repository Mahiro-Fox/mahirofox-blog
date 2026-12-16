/**
 * 绑定表：把 bundle 里所有曲线收敛成「绑定槽位」。
 *
 * 槽位在建 animator 时一次算好，运行时按数字下标累加，避免每帧拼字符串键。
 * 同一个槽位代表同一组 (path, 通道, target)：所有动画里对 `khr_hat` 的 `active`
 * 写入共享一个槽位，crossfade 时两段动画的贡献才能正确相加。
 */

import { curveArity } from './curve';
import type {
  AvatarBundle,
  BundleClip,
  BundleCurve,
  CurveChannel,
} from './types';

export interface BindingRef {
  /** 调试与快照用的可读键 */
  key: string;
  path: string;
  ch: CurveChannel;
  target?: string;
  /** 元数（mat 通道可能是 1 或 4），取该槽位下所有曲线的最大值 */
  arity: number;
}

export interface ClipBindings {
  slots: Int32Array;
  // 同一材质槽可能有不同元数，必须保留每条曲线自己的宽度。
  arities: Uint8Array;
}

export interface BindingTable {
  compiled(clip: BundleClip): ClipBindings | undefined;
  refs: BindingRef[];
  /** 曲线 → 槽位下标；跨 bundle 的曲线返回 -1 */
  indexOf(curve: BundleCurve): number;
  /** 与 clip.curves 同序，在建表时编译，避免每帧逐曲线查表。 */
  slotsOf(clip: BundleClip): Int32Array;
}

export function bindingKey(curve: BundleCurve): string {
  return `${curve.ch}|${curve.path}|${curve.target ?? ''}`;
}

export function createBindingTable(bundle: AvatarBundle): BindingTable {
  const refs: BindingRef[] = [];
  const byKey = new Map<string, number>();
  const curveIndex = new WeakMap<BundleCurve, number>();
  const compiled = new WeakMap<BundleClip, ClipBindings>();

  for (const clip of Object.values(bundle.clips)) {
    const slots = new Int32Array(clip.curves.length);
    const arities = new Uint8Array(clip.curves.length);
    compiled.set(clip, { slots, arities });
    for (const [i, curve] of clip.curves.entries()) {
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
      slots[i] = index;
      const arity = curveArity(curve);
      arities[i] = arity;
      if (arity > refs[index].arity) refs[index].arity = arity;
    }
  }

  return {
    refs,
    indexOf: (curve) => curveIndex.get(curve) ?? -1,
    compiled: (clip) => compiled.get(clip),
    slotsOf: (clip) => compiled.get(clip)!.slots,
  };
}
