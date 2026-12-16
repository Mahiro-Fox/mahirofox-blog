import type { Object3D, Vector3 } from 'three';

interface ConstraintNode {
  target: Object3D;
  writesPosition: boolean;
  writesRotation: boolean;
  sources: ReadonlyArray<{ node: Object3D; pos: Vector3; weight: number }>;
}

/** 从读取者指向写入者。源的任一祖先都可能改变源的世界变换。 */
function dependencies(entries: ConstraintNode[]) {
  const writers = new Map<Object3D, number[]>();
  entries.forEach(({ target }, i) => {
    const list = writers.get(target);
    if (list) list.push(i);
    else writers.set(target, [i]);
  });
  return entries.map((entry, index) => {
    const deps = new Set<number>();
    const { writesPosition: position, writesRotation: rotation } = entry;
    function read(node: Object3D | null, readRotation: boolean) {
      for (let current = node; current; current = current.parent) {
        const list = writers.get(current);
        if (!list) continue;
        for (const i of list) {
          const writer = entries[i];
          if (position && writer.writesPosition) deps.add(i);
          if (
            writer.writesRotation &&
            (readRotation || (position && current !== node))
          )
            deps.add(i);
        }
      }
    }

    // 世界坐标转目标局部坐标也依赖父节点的平移和旋转。
    read(entry.target.parent, rotation || position);
    for (const source of entry.sources) {
      if (source.weight > 0)
        read(source.node, rotation || (position && source.pos.lengthSq() > 0));
    }
    // 同一目标的多条约束保留导出顺序，互不相干的通道可以独立求解。
    for (const i of writers.get(entry.target)!) {
      if (i >= index) break;
      if (
        (position && entries[i].writesPosition) ||
        (rotation && entries[i].writesRotation)
      )
        deps.add(i);
    }
    return deps;
  });
}

/** Tarjan 出栈时依赖分量已排在前面。仅多节点强连通分量和自环需要迭代。 */
export function compileConstraintGraph<T extends ConstraintNode>(entries: T[]) {
  const edges = dependencies(entries);
  const order = new Int32Array(entries.length).fill(-1);
  const low = new Int32Array(entries.length);
  const active = new Uint8Array(entries.length);
  const stack: number[] = [];
  const groups: { items: T[]; cyclic: boolean }[] = [];
  let next = 0;
  function visit(i: number) {
    order[i] = low[i] = next++;
    active[i] = 1;
    stack.push(i);
    for (const dep of edges[i]) {
      if (order[dep] === -1) {
        visit(dep);
        low[i] = Math.min(low[i], low[dep]);
      } else if (active[dep]) low[i] = Math.min(low[i], order[dep]);
    }
    if (low[i] !== order[i]) return;
    const members: number[] = [];
    let member: number;
    do {
      member = stack.pop()!;
      active[member] = 0;
      members.push(member);
    } while (member !== i);
    members.sort((a, b) => a - b);
    groups.push({
      items: members.map((index) => entries[index]),
      cyclic: members.length > 1 || edges[i].has(i),
    });
  }
  for (let i = 0; i < entries.length; i++) if (order[i] === -1) visit(i);
  return groups;
}
