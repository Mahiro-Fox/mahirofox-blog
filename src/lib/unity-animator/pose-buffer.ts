/** 帧姿势和上一轮的独占写入分开保存。静止值来自绑定时的快照，不读场景的运行时变换。 */
import type { BindingTable } from './bindings';

export interface LayerPolicy {
  weight: number;
  hold: boolean;
  animated?: ReadonlySet<number>;
}

export function createPoseBuffer(
  table: BindingTable,
  readRest: (index: number, out: number[]) => boolean
) {
  const count = table.refs.length;
  const rest = new Float32Array(count * 4);
  const valid = new Uint8Array(count);
  const values = new Float32Array(count * 4);
  const history = new Float32Array(count * 4);
  const owners = new Int32Array(count).fill(-1);
  const written = new Uint8Array(count);
  const touched = new Int32Array(count);
  const previous = new Int32Array(count);
  const scratch = [0, 0, 0, 0];
  const hasSwaps = table.refs.some((ref) => ref.ch === 'materialSlot');
  let size = 0,
    previousSize = 0;
  for (let i = 0; i < count; i++) {
    if (!readRest(i, scratch)) continue;
    valid[i] = 1;
    rest.set(scratch, i * 4);
  }

  function base(index: number, out: number[]) {
    if (!valid[index]) return false;
    // 上层退出时让下层当前帧的配件和塑形结果透出。MA 的底层默认曲线
    // 可能与穿好衣服时的静态值相反，写回静态值会闪一帧并误触发代理参数。
    if (written[index]) {
      const ch = table.refs[index].ch;
      if (
        ch === 'active' ||
        ch === 'renderer' ||
        ch === 'materialSlot' ||
        ch === 'morph' ||
        ch === 'param'
      )
        return false;
    }
    const offset = index * 4;
    for (let k = 0; k < 4; k++) out[k] = rest[offset + k];
    return true;
  }

  function beginFrame() {
    for (let i = 0; i < size; i++) written[touched[i]] = 0;
    size = 0;
  }

  function touch(index: number, owner: number) {
    const offset = index * 4;
    if (!written[index]) {
      written[index] = 1;
      touched[size++] = index;
      owners[index] = owner;
      for (let k = 0; k < 4; k++) values[offset + k] = rest[offset + k];
    } else owners[index] = -1;
    return offset;
  }

  // 只有上一帧独占且本帧无人写入的槽位才允许保持。共享槽位不能把旧的多层结果带回新帧。
  function finish(
    policies: LayerPolicy[],
    hold: (
      index: number,
      value: number[],
      weight: number,
      owner: number
    ) => void
  ) {
    for (let i = 0; i < previousSize; i++) {
      const index = previous[i];
      if (written[index]) continue;
      const owner = owners[index];
      const policy = policies[owner];
      if (policy?.hold && policy.weight > 0 && !policy.animated?.has(index)) {
        for (let k = 0; k < 4; k++) scratch[k] = history[index * 4 + k];
        hold(index, scratch, policy.weight, owner);
      } else if (valid[index]) {
        // 只归还一次，下一帧让弹簧等外部系统接手。
        touch(index, -1);
        written[index] = 2;
      }
    }
    previousSize = 0;
    for (let i = 0; i < size; i++) {
      const index = touched[i];
      if (written[index] !== 1) continue;
      // WD 已经写回静止值时，不要在下一帧重复占用这个槽位。
      if (owners[index] < 0 && valid[index]) {
        const offset = index * 4;
        let atRest = true;
        for (let k = 0; k < table.refs[index].arity; k++)
          if (values[offset + k] !== rest[offset + k]) atRest = false;
        if (atRest) continue;
      }
      previous[previousSize++] = index;
    }
  }

  function visit(write: (index: number, value: number[]) => void) {
    // 材质开关先于同帧的材质属性曲线生效。
    for (let pass = hasSwaps ? 0 : 1; pass <= 1; pass++)
      for (let i = 0; i < size; i++) {
        const index = touched[i];
        if (
          hasSwaps &&
          (table.refs[index].ch === 'materialSlot') !== (pass === 0)
        )
          continue;
        for (let k = 0; k < 4; k++) scratch[k] = values[index * 4 + k];
        write(index, scratch);
      }
  }

  return {
    base,
    beginFrame,
    touch,
    values,
    history,
    finish,
    visit,
    count: () => size,
  };
}
