/**
 * 权重累加器：把多个来源（crossfade 的前后两段、将来的多层）的采样值合成一份。
 *
 * 口径与 Unity 的 override 层一致：
 *   result = base * max(0, 1 - Σw) + Σ(w_i * v_i)，再除以 max(1, Σw)
 * 即总权重不足 1 时余量回到静止姿势，超过 1 时按比例归一。
 *
 * 全程用预分配的 Float32Array，每帧不产生新对象（`flush` 回传的数组是复用的，
 * 写入方必须当场消费，不要保存引用）。
 */

import type { BindingTable } from './bindings';

export interface Accumulator {
  reset(): void;
  add(index: number, values: number[], arity: number, weight: number): void;
  flush(write: (index: number, values: number[], weight: number) => void): void;
}

const MAX_ARITY = 4;

export function createAccumulator(table: BindingTable): Accumulator {
  const count = table.refs.length;
  const sum = new Float32Array(count * MAX_ARITY);
  const weights = new Float32Array(count);
  const strongest = new Float64Array(count);
  const touched = new Int32Array(count);
  const touchedAt = new Uint8Array(count);
  const out = [0, 0, 0, 0];
  let size = 0;

  function reset() {
    for (let i = 0; i < size; i++) {
      const index = touched[i];
      const base = index * MAX_ARITY;
      // 权重清零不足以让下一帧从零开始：sum 会跨帧累加，
      // 表现为 `m_IsActive` 写成「帧号」而不是 0/1（无头实测抓到过）。
      sum[base] = 0;
      sum[base + 1] = 0;
      sum[base + 2] = 0;
      sum[base + 3] = 0;
      weights[index] = 0;
      strongest[index] = 0;
      touchedAt[index] = 0;
    }
    size = 0;
  }

  function add(index: number, values: number[], arity: number, weight: number) {
    if (weight <= 0 || index < 0 || index >= count) return;

    if (!touchedAt[index]) {
      touchedAt[index] = 1;
      touched[size++] = index;
    }

    const base = index * MAX_ARITY;
    // 引用没有中间值。相同权重时采用后加入的目标片段。
    if (table.refs[index].ch === 'materialSlot') {
      if (weight >= strongest[index]) {
        strongest[index] = weight;
        sum[base] = values[0];
      }
      weights[index] += weight;
      return;
    }
    const slotArity = Math.min(MAX_ARITY, Math.max(arity, 1));

    // 四元数按半球对齐，避免 0.5/0.5 的两段跨长弧相加后归零
    let sign = 1;
    if (table.refs[index].ch === 'rot' && weights[index] > 0) {
      let dot = 0;
      for (let k = 0; k < MAX_ARITY; k++)
        dot += sum[base + k] * (values[k] ?? 0);
      if (dot < 0) sign = -1;
    }

    for (let k = 0; k < slotArity; k++) {
      sum[base + k] += (values[k] ?? 0) * weight * sign;
    }
    weights[index] += weight;
  }

  function flush(
    write: (index: number, values: number[], weight: number) => void
  ) {
    for (let i = 0; i < size; i++) {
      const index = touched[i];
      const total = weights[index];
      if (total <= 0) continue;

      const base = index * MAX_ARITY;
      const arity = Math.max(1, table.refs[index].arity);
      const scale = table.refs[index].ch === 'materialSlot' ? 1 : 1 / total;
      for (let k = 0; k < arity; k++) out[k] = sum[base + k] * scale;

      write(index, out, Math.min(1, total));
    }
  }

  return { reset, add, flush };
}
