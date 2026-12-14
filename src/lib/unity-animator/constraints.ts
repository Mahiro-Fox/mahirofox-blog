/**
 * VRChat 约束（`VRCParentConstraint` / Position / Rotation / Scale）的运行时求值。
 *
 * 为什么必须有：koharu 的书 `Book_center` 挂的是 `VRCParentConstraint → Hand.R`，
 * AFK 动画只写 `khr_book_root` 的显隐、从不写它的位移——书能被「拿在手里」全靠约束在
 * LateUpdate 里把它搬到手上。没有这一步，AFK 里书就留在原点、人在旁边干站着。
 *
 * 语义（与 Unity 一致）：
 * - 偏移在**源物体的局部空间**：`world = source.matrixWorld * offset`；
 * - 多个源按权重加权（旋转走渐进 slerp，和 Unity 的累加顺序一致）；
 * - 权重总和 < 1 的部分留给「静止姿势」，这里用**本帧动画后的世界变换**近似
 *   （Unity 存的是 `PositionAtRest`，只有 PhysBone 参与时才会不同，见 docs §6.7）；
 * - `GlobalWeight` 乘在每个源上，`affectsPos` / `affectsRot` 逐轴保留动画值。
 *
 * 求值时机：动画写完**之后**（相当于 Unity 的 LateUpdate）。约束的源可能也是别的约束的
 * 目标（链式），所以导出时就判断出来，链式时补第二遍。
 */

import * as THREE from 'three';
import type { BundleConstraint } from './types';

interface ResolvedSource {
  node: THREE.Object3D;
  weight: number;
  pos: THREE.Vector3;
  rot: THREE.Quaternion;
}

interface ResolvedConstraint {
  kind: BundleConstraint['kind'];
  target: THREE.Object3D;
  weight: number;
  affectsPos: [boolean, boolean, boolean];
  affectsRot: [boolean, boolean, boolean];
  sources: ResolvedSource[];
}

export interface ConstraintStats {
  /** 参与求值的约束数 */
  total: number;
  /** 本帧真正写了变换的约束数（最后一趟的数字，链式会跑两趟） */
  applied: number;
  /** 实际跑了几趟：有链式依赖才需要第二趟 */
  passes: number;
  /** 目标或源在模型里找不到的路径 */
  missing: string[];
  /** 运行时还不支持的 kind（目前是 aim / scale） */
  unsupported: string[];
}

export interface ConstraintRuntime {
  stats(): ConstraintStats;
  /** 跑一遍约束；返回写入的节点数 */
  apply(): number;
}

const ALL_AXES: [boolean, boolean, boolean] = [true, true, true];

export type NodeResolver = (path: string) => THREE.Object3D | null;

export function createConstraints(
  resolve: NodeResolver,
  list: BundleConstraint[] | undefined
): ConstraintRuntime {
  const entries: ResolvedConstraint[] = [];
  const missing: string[] = [];
  const unsupported: string[] = [];
  const roots = new Set<THREE.Object3D>();
  const targets = new Set<THREE.Object3D>();

  for (const item of list ?? []) {
    if (!item || !item.active) continue;
    if (
      item.kind !== 'parent' &&
      item.kind !== 'position' &&
      item.kind !== 'rotation'
    ) {
      // 本工程只有 2 条「瞄准自己子骨」的 aim（等于空操作）与 0 条 scale，先不实现
      if (!unsupported.includes(item.kind)) unsupported.push(item.kind);
      continue;
    }

    const target = resolve(item.target);
    if (!target) {
      missing.push(item.target);
      continue;
    }

    const sources: ResolvedSource[] = [];
    for (const source of item.sources ?? []) {
      const node = resolve(source.path);
      if (!node) {
        missing.push(source.path);
        continue;
      }
      sources.push({
        node,
        weight: source.weight,
        pos: new THREE.Vector3(...source.pos),
        rot: new THREE.Quaternion(...source.rot),
      });
    }
    if (sources.length === 0) continue;

    entries.push({
      kind: item.kind,
      target,
      weight: item.weight ?? 1,
      affectsPos: item.affectsPos ?? ALL_AXES,
      affectsRot: item.affectsRot ?? ALL_AXES,
      sources,
    });
    targets.add(target);
    let top = target;
    while (top.parent) top = top.parent;
    roots.add(top);
  }

  // 源本身也是约束目标 → 有链式依赖，需要第二遍
  const chained = entries.some((entry) =>
    entry.sources.some((source) => targets.has(source.node))
  );

  let appliedCount = 0;
  let passes = 0;
  const worldPos = new THREE.Vector3();
  const worldQuat = new THREE.Quaternion();
  const sourcePos = new THREE.Vector3();
  const sourceQuat = new THREE.Quaternion();
  const restPos = new THREE.Vector3();
  const restQuat = new THREE.Quaternion();
  const parentQuat = new THREE.Quaternion();
  const parentMatrix = new THREE.Matrix4();
  const localPos = new THREE.Vector3();
  const localQuat = new THREE.Quaternion();
  const currentEuler = new THREE.Euler();
  const solvedEuler = new THREE.Euler();

  function solve(entry: ResolvedConstraint) {
    const target = entry.target;
    const parent = target.parent;
    if (!parent) return;

    // 当前（动画后的）世界变换：权重不足 1 时作为「静止姿势」的近似
    target.getWorldPosition(restPos);
    target.getWorldQuaternion(restQuat);

    worldPos.set(0, 0, 0);
    worldQuat.identity();
    let total = 0;
    let seeded = false;

    for (const source of entry.sources) {
      const weight = entry.weight * source.weight;
      if (weight <= 0) continue;

      sourcePos.copy(source.pos).applyMatrix4(source.node.matrixWorld);
      source.node.getWorldQuaternion(sourceQuat);
      sourceQuat.multiply(source.rot);

      worldPos.addScaledVector(sourcePos, weight);
      total += weight;
      // 渐进 slerp：Unity 也按源顺序逐个混合，第一源直接取用
      if (!seeded) {
        worldQuat.copy(sourceQuat);
        seeded = true;
      } else {
        worldQuat.slerp(sourceQuat, weight / total);
      }
    }

    if (total <= 0) return;
    if (total > 1) {
      worldPos.multiplyScalar(1 / total);
    } else if (total < 1) {
      worldPos.addScaledVector(restPos, 1 - total);
      worldQuat.slerp(restQuat, 1 - total);
    }

    parentMatrix.copy(parent.matrixWorld).invert();
    localPos.copy(worldPos).applyMatrix4(parentMatrix);
    parent.getWorldQuaternion(parentQuat);
    localQuat.copy(parentQuat).invert().multiply(worldQuat);

    if (entry.kind === 'parent' || entry.kind === 'position') {
      target.position.set(
        entry.affectsPos[0] ? localPos.x : target.position.x,
        entry.affectsPos[1] ? localPos.y : target.position.y,
        entry.affectsPos[2] ? localPos.z : target.position.z
      );
    }
    if (entry.kind === 'parent' || entry.kind === 'rotation') {
      if (entry.affectsRot[0] && entry.affectsRot[1] && entry.affectsRot[2]) {
        target.quaternion.copy(localQuat);
      } else {
        // 逐轴保留：以动画值的欧拉分解为参照，只覆盖被勾选的轴
        currentEuler.setFromQuaternion(target.quaternion);
        solvedEuler.setFromQuaternion(localQuat);
        if (entry.affectsRot[0]) currentEuler.x = solvedEuler.x;
        if (entry.affectsRot[1]) currentEuler.y = solvedEuler.y;
        if (entry.affectsRot[2]) currentEuler.z = solvedEuler.z;
        target.quaternion.setFromEuler(currentEuler);
      }
    }

    target.updateMatrix();
    // 让后面的约束（链式）读到本帧的新世界矩阵
    target.matrixWorld.multiplyMatrices(parent.matrixWorld, target.matrix);
    appliedCount++;
  }

  function runPass() {
    passes += 1;
    appliedCount = 0;
    for (const root of roots) root.updateMatrixWorld(true);
    for (const entry of entries) solve(entry);
  }

  return {
    stats() {
      return {
        total: entries.length,
        applied: appliedCount,
        passes,
        missing,
        unsupported,
      };
    },
    apply() {
      if (entries.length === 0) return 0;
      passes = 0;
      runPass();
      // 第二趟前 runPass 会重新算一遍世界矩阵：第一趟写的局部变换还没进 matrixWorld
      if (chained) runPass();
      return appliedCount;
    },
  };
}
