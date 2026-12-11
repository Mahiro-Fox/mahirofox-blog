/**
 * 多层合成：同一帧里多个层写同一个槽位时，按 Unity 的 override 语义**顺序叠加**。
 *
 * 与「所有层一次性加权平均」的区别很关键：Unity 是
 *   result = lerp(result, layerValue, layerWeight)
 * 逐层往下滚，层序（`layer.index`）决定谁压谁。一次性平均会让「上层权重 1、下层权重 1」
 * 变成 50/50，帽子/鞋/包这类同目标的多层开关会互相吃掉一半。M1 只有一层，看不出差别，
 * M2 上到 34 层就必须按顺序来。
 *
 * 每帧都以静止姿势（binder 抓的绑定姿势）为起点，未被子节点触碰的槽位不写，
 * 交给 spring bone 与其它系统；这与 docs §6.1「只写有层写入的绑定」一致。
 *
 * additive 层（`khr_Additive` 的 Idle）走另一条路：加的是「相对参考姿势的增量」，不是绝对值。
 * 参考姿势**不是骨架的 bind pose，而是该 clip 自己的第 0 帧**——Unity 官方文档写得很清楚
 * （`AnimationUtility.SetAdditiveReferencePose`：*By default, an animation clip used in an
 * additive layer uses the pose at time 0 as its reference pose*）。拿 bind pose 当参考，
 * 呼吸层的「手臂在待机姿势上多转了 17°」会被整段加到 base 上，实测手臂比 Unity 多转 53.8°。
 *
 *   rot:    delta = clipQ(t) ∘ refQ⁻¹（父空间），result = slerp(identity, delta, w) ∘ 已有值
 *           —— 预乘而不是后乘，实测 51 根人形骨骼与 Unity 的平均误差 0.09°（后乘 0.86°）。
 *   其它:   result = value + (clipValue − refValue) * w
 *
 * `active`（显隐）与 `mat`（材质）在 additive 层没有「增量」语义，仍按 override 处理。
 */

import * as THREE from 'three';
import type { ApplyStats, Binder } from './binder';
import type { BindingTable } from './bindings';

export interface Compositor {
  beginFrame(): void;
  /** 叠加一层 override 结果（`values` 是层内已归一的值，`weight` 是该层的有效权重） */
  blend(index: number, values: number[], weight: number): void;
  /** 叠加一层 additive 增量；`reference` 是该层 clip 第 0 帧的值，缺省退回静止姿势 */
  blendAdditive(
    index: number,
    values: number[],
    weight: number,
    reference?: Float32Array | null
  ): void;
  /** 把槽位按 `weight` 拉回静止值（writeDefaults 用） */
  blendRest(index: number, weight: number): void;
  /** 把本帧结果写进 three */
  commit(stats: ApplyStats): void;
  /** 本帧被写过的槽位数量（调试面板用） */
  count(): number;
}

const MAX_ARITY = 4;
const EPS = 1e-4;

export function createCompositor(
  binder: Binder,
  table: BindingTable
): Compositor {
  const count = table.refs.length;
  const values = new Float32Array(count * MAX_ARITY);
  const touchedFlag = new Uint8Array(count);
  const touched = new Int32Array(count);
  const base = [0, 0, 0, 0];
  const out = [0, 0, 0, 0];
  const quatA = new THREE.Quaternion();
  const quatB = new THREE.Quaternion();
  const quatRest = new THREE.Quaternion();
  const quatRestInv = new THREE.Quaternion();
  const IDENTITY = new THREE.Quaternion();
  let size = 0;

  function arityOf(index: number): number {
    return Math.max(1, Math.min(MAX_ARITY, table.refs[index].arity));
  }

  /** 第一次触碰该槽位：以静止值为起点，之后在同一帧内逐层叠加 */
  function ensure(index: number) {
    if (touchedFlag[index]) return;
    touchedFlag[index] = 1;
    touched[size++] = index;
    const arity = arityOf(index);
    const offset = index * MAX_ARITY;
    if (binder.base(index, base)) {
      for (let k = 0; k < arity; k++) values[offset + k] = base[k];
    } else {
      for (let k = 0; k < arity; k++) values[offset + k] = 0;
    }
  }

  function blend(index: number, incoming: number[], weight: number) {
    if (weight <= EPS) return;
    ensure(index);
    const offset = index * MAX_ARITY;
    const arity = arityOf(index);

    if (table.refs[index].ch === 'rot') {
      quatA.set(
        values[offset],
        values[offset + 1],
        values[offset + 2],
        values[offset + 3]
      );
      if (quatA.lengthSq() < 1e-8) quatA.identity();
      quatB
        .set(
          incoming[0] ?? 0,
          incoming[1] ?? 0,
          incoming[2] ?? 0,
          incoming[3] ?? 1
        )
        .normalize();
      if (quatA.dot(quatB) < 0)
        quatB.set(-quatB.x, -quatB.y, -quatB.z, -quatB.w);
      const w = Math.min(1, weight);
      quatA.slerp(quatB, w);
      values[offset] = quatA.x;
      values[offset + 1] = quatA.y;
      values[offset + 2] = quatA.z;
      values[offset + 3] = quatA.w;
      return;
    }

    const w = Math.min(1, weight);
    for (let k = 0; k < arity; k++) {
      const prev = values[offset + k];
      values[offset + k] = prev + ((incoming[k] ?? prev) - prev) * w;
    }
  }

  /**
   * additive：加「相对参考姿势的增量」，参考姿势默认取该 clip 的第 0 帧（`reference`）。
   * `active`（0/1 step）与 `mat`（材质属性）在 additive 层没有「增量」语义，退回 override；
   * 既没给参考值、又绑不到静止值的槽位同样退回 override，避免写出 NaN。
   */
  function blendAdditive(
    index: number,
    incoming: number[],
    weight: number,
    reference?: Float32Array | null
  ) {
    if (weight <= EPS) return;
    const channel = table.refs[index].ch;
    if (channel === 'active' || channel === 'mat') {
      blend(index, incoming, weight);
      return;
    }
    const arity = arityOf(index);
    const w = Math.min(1, weight);
    const hasRef = !!reference && reference.length >= arity;

    if (channel === 'rot') {
      if (hasRef) {
        quatRest.set(
          reference![0],
          reference![1],
          reference![2],
          reference![3]
        );
      } else if (!binder.base(index, base)) {
        blend(index, incoming, w);
        return;
      } else {
        quatRest.set(base[0], base[1], base[2], base[3]);
      }
      if (quatRest.lengthSq() < 1e-8) {
        blend(index, incoming, w);
        return;
      }
      quatRest.normalize();
      // delta = clipQ ∘ refQ⁻¹（父空间），再按权重向单位四元数收缩
      quatB
        .set(
          incoming[0] ?? 0,
          incoming[1] ?? 0,
          incoming[2] ?? 0,
          incoming[3] ?? 1
        )
        .normalize();
      quatRestInv.copy(quatRest).invert();
      quatB.multiply(quatRestInv);
      quatB.slerp(IDENTITY, 1 - w);

      ensure(index);
      const offset = index * MAX_ARITY;
      quatA.set(
        values[offset],
        values[offset + 1],
        values[offset + 2],
        values[offset + 3]
      );
      if (quatA.lengthSq() < 1e-8) quatA.identity();
      // 预乘：增量作用在父空间，等价于 Unity 里把这层当「绕父关节再转一点」
      quatA.premultiply(quatB).normalize();
      values[offset] = quatA.x;
      values[offset + 1] = quatA.y;
      values[offset + 2] = quatA.z;
      values[offset + 3] = quatA.w;
      return;
    }

    if (!hasRef && !binder.base(index, base)) {
      blend(index, incoming, w);
      return;
    }
    ensure(index);
    const offset = index * MAX_ARITY;
    for (let k = 0; k < arity; k++) {
      const ref = hasRef ? reference![k] : base[k];
      values[offset + k] += ((incoming[k] ?? ref) - ref) * w;
    }
  }

  function blendRest(index: number, weight: number) {
    if (weight <= EPS) return;
    ensure(index);
    if (!binder.base(index, base)) return;
    blend(index, base, weight);
  }

  function commit(stats: ApplyStats) {
    for (let i = 0; i < size; i++) {
      const index = touched[i];
      const offset = index * MAX_ARITY;
      const arity = arityOf(index);
      for (let k = 0; k < arity; k++) out[k] = values[offset + k];
      binder.applyResolved(index, out, 1, stats);
    }
  }

  return {
    beginFrame() {
      for (let i = 0; i < size; i++) touchedFlag[touched[i]] = 0;
      size = 0;
    },
    blend,
    blendAdditive,
    blendRest,
    commit,
    count: () => size,
  };
}
