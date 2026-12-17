/** 层内已经完成逐片段增量换算和归一化。此处按层序覆盖或预乘父空间增量。 */
import { Quaternion } from 'three';
import type { ApplyStats, Binder } from './binder';
import type { ParamStore } from './params';
import { createPoseBuffer, type LayerPolicy } from './pose-buffer';
import { supportsAdditive } from './types';

export function createCompositor(binder: Binder, params: ParamStore) {
  const table = binder.table;
  const pose = createPoseBuffer(table, (index, out) => {
    const ref = table.refs[index];
    if (ref.ch !== 'param') return binder.base(index, out);
    out[0] = params.get(ref.target!);
    return true;
  });
  const { values, history } = pose;
  const current = new Quaternion();
  const incoming = new Quaternion();
  const identity = new Quaternion();
  const policies: LayerPolicy[] = [];
  let owner = 0;
  let additive = false;

  function beginLayer(
    index: number,
    weight: number,
    isAdditive: boolean,
    hold: boolean,
    animated?: ReadonlySet<number>
  ) {
    owner = index;
    additive = isAdditive;
    const policy = (policies[index] ??= { weight, hold });
    policy.weight = weight;
    policy.hold = hold;
    policy.animated = animated;
  }

  function apply(
    index: number,
    value: number[],
    weight: number,
    source: number,
    delta: boolean
  ) {
    const offset = pose.touch(index, source);
    const ref = table.refs[index];
    if (ref.ch === 'materialSlot') {
      if (weight >= 0.5) values[offset] = value[0];
    } else if (ref.ch === 'rot') {
      current.fromArray(values, offset);
      if (current.lengthSq() < 1e-8) current.identity();
      incoming.fromArray(value).normalize();
      if (delta) {
        incoming.slerp(identity, 1 - weight);
        current.premultiply(incoming).normalize();
      } else current.slerp(incoming, weight);
      current.toArray(values, offset);
    } else {
      for (let k = 0; k < ref.arity; k++) {
        const i = offset + k;
        values[i] += (delta ? value[k] : value[k] - values[i]) * weight;
      }
    }
  }

  function blend(index: number, value: number[], coverage: number) {
    const policy = policies[owner];
    const weight = coverage * policy.weight;
    if (weight <= 0) return;
    const ch = table.refs[index].ch;
    const delta = additive && supportsAdditive(ch);
    // 历史只保存完整覆盖的绝对值，避免把淡出尾帧或加法增量留在骨架上。
    const retain = !delta && coverage >= 0.9999 && policy.animated?.has(index);
    if (retain) history.set(value, index * 4);
    apply(index, value, weight, retain ? owner : -1, delta);
  }

  function commit(stats: ApplyStats) {
    pose.finish(policies, (index, value, weight, source) =>
      apply(index, value, weight, source, false)
    );
    // 按最终层权重提交，下一帧所有状态机读取同一份动画参数。
    pose.visit((index, value) => {
      const ref = table.refs[index];
      if (ref.ch === 'param') params.set(ref.target!, value[0]);
      else binder.applyResolved(index, value, 1, stats);
    });
    return pose.count();
  }

  return {
    beginFrame: pose.beginFrame,
    beginLayer,
    base: pose.base,
    blend,
    commit,
  };
}
