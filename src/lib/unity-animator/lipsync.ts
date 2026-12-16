/**
 * VRChat 口型同步（Viseme）的网页端模拟。
 *
 * 为什么不能靠状态机：VRChat 的 LipSync 在 **动画求值之后** 直接写
 * `VRCAvatarDescriptor.VisemeBlendShapes` 里那 15 个 blendshape（`vrc.v_aa` 之类），
 * 根本不经过 Animator。控制器里跟 `Viseme` 有关的层（eku 的 `LipSyncController`）
 * 只负责「把嘴交还给客户端 / 收回控制权」，本身不写任何口型。
 *
 * 所以调 `Viseme` 时状态机切层是对的、口型却永远不动（docs §6.8）。这里按 VRChat
 * 的口径补上：`Viseme` 是 0–14 的 int（0 = 静音），对应 blendshape 置 1、其余置 0。
 */

import type { ApplyStats, Binder } from './binder';
import type { ParamStore } from './params';
import type { AvatarBundle, BundleLipSync } from './types';

function namesOf(lipsync: BundleLipSync | undefined) {
  return lipsync?.mode === 'VisemeBlendShape' ? (lipsync.visemes ?? []) : [];
}

function visemeIndex(value: number, count: number) {
  return Math.min(count - 1, Math.max(0, Math.round(value)));
}

/** 绑定一次写入点。动画可能每帧覆盖嘴型，因此即使参数不变也在写盘后重写。 */
export function createLipSync(bundle: AvatarBundle, binder: Binder) {
  const names = bundle.params.some((p) => p.name === 'Viseme')
    ? namesOf(bundle.lipsync)
    : [];
  const groups = names.map((name) => (name ? binder.morphSinks(name) : []));
  return (params: ParamStore, stats: ApplyStats) => {
    if (!groups.length) return;
    const selected = visemeIndex(params.get('Viseme'), groups.length);
    for (let i = 0; i < groups.length; i++) {
      for (const sink of groups[i]) {
        sink.influences[sink.index] = i === selected ? 1 : 0;
        stats.applied++;
      }
    }
  };
}

export interface VisemeValue {
  /** blendshape 名（空串表示这一档没有配形状，直接跳过） */
  name: string;
  value: number;
}

/**
 * 算出这一帧要写的 blendshape 值。
 *
 * 只处理 `VisemeBlendShape` 模式；`JawBone` 模式（靠下颌骨摆口型）与 `None` 都不写，
 * 前者本工程没有，后者本来就没有口型。
 */
export function visemeValues(
  lipsync: BundleLipSync | undefined,
  viseme: number
): VisemeValue[] {
  const names = namesOf(lipsync);
  const index = visemeIndex(viseme, names.length);
  const out: VisemeValue[] = [];
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    if (!name) continue;
    out.push({ name, value: i === index ? 1 : 0 });
  }
  return out;
}
