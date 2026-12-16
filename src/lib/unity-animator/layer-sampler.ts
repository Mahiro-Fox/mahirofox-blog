/** 层内混合统一在单位层权重下求值。槽位覆盖率和层权重在合成阶段相乘。 */
import { Quaternion } from 'three';
import { createAccumulator } from './accumulator';
import type { BindingTable } from './bindings';
import { sampleCurve } from './curve';
import type { Contribution, FrozenPose, ResetRequest } from './state-machine';
import type { BundleCurve } from './types';

export function createLayerSampler(
  table: BindingTable,
  base: (index: number, out: number[]) => boolean
) {
  const acc = createAccumulator(table);
  const sample = [0, 0, 0, 0];
  const references = new WeakMap<BundleCurve, number[]>();
  const q = new Quaternion();
  const inverse = new Quaternion();

  function delta(curve: BundleCurve, arity: number) {
    let reference = references.get(curve);
    if (!reference) {
      reference = [0, 0, 0, 0];
      sampleCurve(curve, 0, reference, arity);
      references.set(curve, reference);
    }
    if (curve.ch === 'rot') {
      inverse.fromArray(reference).normalize().invert();
      q.fromArray(sample).normalize().multiply(inverse).toArray(sample);
    } else {
      for (let k = 0; k < arity; k++) sample[k] -= reference[k];
    }
  }

  function mix(
    additive: boolean,
    filter: Uint8Array | null,
    clips: Contribution[],
    resets: ResetRequest[] | null,
    frozen: FrozenPose | undefined,
    write: (index: number, value: number[], coverage: number) => void
  ) {
    acc.reset();
    if (frozen) {
      for (const slot of frozen.slots)
        acc.add(
          slot.index,
          slot.value,
          table.refs[slot.index].arity,
          slot.coverage * frozen.weight
        );
    }
    for (const item of clips) {
      const { slots, arities } = table.compiled(item.clip)!;
      for (let i = 0; i < slots.length; i++) {
        const index = slots[i];
        if (filter && !filter[index]) continue;
        const curve = item.clip.curves[i];
        const arity = arities[i];
        sampleCurve(curve, item.time, sample, arity);
        if (additive && curve.ch !== 'active' && curve.ch !== 'mat')
          delta(curve, arity);
        acc.add(index, sample, arity, item.weight);
      }
    }
    if (resets)
      for (const request of resets) {
        for (const index of request.slots) {
          if (filter && !filter[index]) continue;
          const { ch, arity } = table.refs[index];
          if (additive && ch !== 'active' && ch !== 'mat') {
            // 加法层回到零增量，旋转的零增量是单位四元数。
            sample.fill(0);
            if (ch === 'rot') sample[3] = 1;
          } else if (!base(index, sample)) continue;
          acc.add(index, sample, arity, request.weight);
        }
      }
    acc.flush(write);
  }

  function freeze(
    additive: boolean,
    filter: Uint8Array | null,
    clips: Contribution[],
    resets: ResetRequest[],
    previous?: FrozenPose
  ): FrozenPose {
    const slots: FrozenPose['slots'] = [];
    mix(additive, filter, clips, resets, previous, (index, value, coverage) => {
      if (table.refs[index].ch === 'rot')
        q.fromArray(value).normalize().toArray(value);
      slots.push({ index, value: value.slice(), coverage });
    });
    return { slots, weight: 1 };
  }

  return { mix, freeze };
}
