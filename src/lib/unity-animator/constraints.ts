/**
 * VRChat 约束（`VRCParentConstraint` / Position / Rotation / Scale）的运行时求值。
 *
 * 为什么必须有：koharu 的书 `Book_center` 挂的是 `VRCParentConstraint → Hand.R`，
 * AFK 动画只写 `khr_book_root` 的显隐、从不写它的位移——书能被「拿在手里」全靠约束在
 * LateUpdate 里把它搬到手上。没有这一步，AFK 里书就留在原点、人在旁边干站着。
 *
 * 语义（与 Unity 一致）：
 * - 父约束的偏移在源局部空间，位置约束的共享偏移在目标父空间；
 * - 多个源按权重加权（旋转走渐进 slerp，和 Unity 的累加顺序一致）；
 * - 权重总和 < 1 的部分留给**静止姿势**：Unity 在约束初始化那一刻把目标的局部变换
 *   存成 `*AtRest`，之后一直用这份常量；这里同样在建约束时抓一次（父节点局部空间，
 *   跟着父节点走），**不能**用「本帧动画后的值」代替，见文件末尾注释；
 * - `GlobalWeight` 乘在每个源上，`affectsPos` / `affectsRot` 逐轴保留动画值。
 *
 * 动画写盘后按编译好的依赖图求解。无环部分一次通过，环内逐条更新并检查收敛。
 */

import * as THREE from 'three';
import { compileConstraintGraph } from './constraint-graph';
import type { BundleConstraint } from './types';

interface SpringSnapshot {
  matrix: THREE.Matrix4;
  rotation: THREE.Quaternion;
}

interface ResolvedSource {
  node: THREE.Object3D;
  snapshot?: SpringSnapshot;
  weight: number;
  pos: THREE.Vector3;
  rot: THREE.Quaternion;
}

interface ResolvedConstraint {
  writesPosition: boolean;
  writesRotation: boolean;
  target: THREE.Object3D;
  weight: number;
  affectsPos: [boolean, boolean, boolean];
  affectsRot: [boolean, boolean, boolean];
  sources: ResolvedSource[];
  /** 静止姿势（建约束时抓一次，存父节点局部空间，跟着父节点走） */
  restPos: THREE.Vector3;
  positionOffset?: THREE.Vector3;
  restRot: THREE.Quaternion;
  rotationOffset?: THREE.Quaternion;
}

export interface ConstraintStats {
  /** 参与求值的约束数 */
  total: number;
  /** 本帧已求解的约束数，环内重复计算只记一次。 */
  applied: number;
  /** 各分量实际执行轮数的最大值，无环时为 1。 */
  passes: number;
  /** 环形分量数，以及本帧到达轮数上限仍未收敛的分量数。 */
  cycles: number;
  unconverged: number;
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

const MAX_ITERATIONS = 8;
const POSITION_EPS_SQ = 1e-10;
// 约 0.0001 弧度，q 与 -q 表示相同旋转。
const ROTATION_DOT_EPS = 1.25e-9;
const ALL_AXES: [boolean, boolean, boolean] = [true, true, true];

export type NodeResolver = (path: string) => THREE.Object3D | null;

export function createConstraints(
  resolve: NodeResolver,
  list: BundleConstraint[] | undefined,
  springBones?: ReadonlySet<THREE.Object3D>
): ConstraintRuntime {
  const entries: ResolvedConstraint[] = [];
  const missing: string[] = [];
  const unsupported: string[] = [];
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
      if (source.weight <= 0) continue;
      sources.push({
        node,
        weight: source.weight,
        pos:
          item.kind === 'position' && item.positionOffset
            ? new THREE.Vector3()
            : new THREE.Vector3(...source.pos),
        rot: new THREE.Quaternion(...source.rot).normalize(),
      });
    }
    const affectsPos = item.affectsPos ?? ALL_AXES;
    const affectsRot = item.affectsRot ?? ALL_AXES;
    const writesPosition = item.kind !== 'rotation' && affectsPos.some(Boolean);
    const writesRotation = item.kind !== 'position' && affectsRot.some(Boolean);
    if (
      !sources.length ||
      item.weight <= 0 ||
      (!writesPosition && !writesRotation)
    )
      continue;
    // 直接保存目标局部值，避免非均匀缩放时通过世界矩阵分解静止姿势。
    entries.push({
      writesPosition,
      writesRotation,
      target,
      weight: item.weight ?? 1,
      affectsPos,
      affectsRot,
      sources,
      restPos:
        item.kind === 'position' && item.positionAtRest
          ? new THREE.Vector3(...item.positionAtRest)
          : target.position.clone(),
      positionOffset:
        item.kind === 'position' && item.positionOffset
          ? new THREE.Vector3(...item.positionOffset)
          : undefined,
      restRot:
        item.kind === 'rotation' && item.rotationAtRest
          ? new THREE.Quaternion(...item.rotationAtRest).normalize()
          : target.quaternion.clone(),
      rotationOffset:
        item.kind === 'rotation' && item.rotationOffset
          ? new THREE.Quaternion(...item.rotationOffset).normalize()
          : undefined,
    });
  }

  // 只刷新求解会读写的骨架。弹簧关节常关闭 matrixAutoUpdate，祖先变化时必须强制刷新子骨。
  const nodes = new Set<THREE.Object3D>();
  function include(node: THREE.Object3D) {
    if (nodes.has(node)) return;
    if (node.parent) include(node.parent);
    nodes.add(node);
  }
  const descendants = new Map<THREE.Object3D, THREE.Object3D[]>();
  for (const { target, sources } of entries) {
    include(target);
    for (const source of sources) include(source.node);
    descendants.set(target, []);
  }
  for (const node of nodes) {
    for (let p = node.parent; p; p = p.parent) descendants.get(p)?.push(node);
  }
  function publish(node: THREE.Object3D) {
    node.updateMatrix();
    node.updateWorldMatrix(false, false, true);
    for (const child of descendants.get(node)!)
      child.updateWorldMatrix(false, false, true);
  }

  const groups = compileConstraintGraph(entries).map((group) => {
    const inputs = new Map<THREE.Object3D, SpringSnapshot>();
    const targets = new Set(group.items.map((item) => item.target));
    // 弹簧只积分一次。若环内父骨反复带动弹簧源，下一帧的物理会反向纠正，
    // 即使每帧约束都收敛，仍可能形成隔帧振荡。直接受约束的目标仍参与迭代。
    if (group.cyclic && springBones?.size) {
      for (const item of group.items) {
        for (const source of item.sources) {
          const node = source.node;
          if (!springBones.has(node) || targets.has(node)) continue;
          const snapshot = inputs.get(node) ?? {
            matrix: new THREE.Matrix4(),
            rotation: new THREE.Quaternion(),
          };
          inputs.set(node, snapshot);
          source.snapshot = snapshot;
        }
      }
    }
    return {
      ...group,
      inputs,
      previous: group.cyclic
        ? [...targets].map((node) => ({
            node,
            pos: new THREE.Vector3(),
            rot: new THREE.Quaternion(),
            startPos: new THREE.Vector3(),
            startRot: new THREE.Quaternion(),
          }))
        : [],
    };
  });
  const cycles = groups.filter((group) => group.cyclic).length;
  let unconverged = 0;
  let appliedCount = 0;
  let passes = 0;
  const sourcePos = new THREE.Vector3();
  const sourceQuat = new THREE.Quaternion();
  const parentQuat = new THREE.Quaternion();
  const parentMatrix = new THREE.Matrix4();
  const localPos = new THREE.Vector3();
  const localQuat = new THREE.Quaternion();
  const angles = new THREE.Euler();
  const current = new THREE.Euler();
  const deltaQuat = new THREE.Quaternion();
  const maskedQuat = new THREE.Quaternion();
  const twistQuat = new THREE.Quaternion();
  const axisVec = new THREE.Vector3();

  /** 增量 q 绕第 axis（0=X/1=Y/2=Z）轴的 twist 分量；几乎为 0 时返回单位旋转 */
  function twist(q: THREE.Quaternion, axis: number) {
    const d = axis === 0 ? q.x : axis === 1 ? q.y : q.z;
    axisVec.set(0, 0, 0);
    if (axis === 0) axisVec.x = d;
    else if (axis === 1) axisVec.y = d;
    else axisVec.z = d;
    const len = Math.hypot(axisVec.x, axisVec.y, axisVec.z, q.w);
    if (len < 1e-8) return twistQuat.set(0, 0, 0, 1);
    return twistQuat.set(
      axisVec.x / len,
      axisVec.y / len,
      axisVec.z / len,
      q.w / len
    );
  }

  // 非均匀缩放叠加旋转会在世界矩阵中产生剪切。沿父链组合局部旋转，
  // 保持 Unity Transform.rotation 的语义，零缩放隐藏挂件时也能取得有效朝向。
  function worldRotation(node: THREE.Object3D, out: THREE.Quaternion) {
    out.copy(node.quaternion);
    for (let p = node.parent; p; p = p.parent) out.premultiply(p.quaternion);
    return out.normalize();
  }

  function solve(entry: ResolvedConstraint) {
    const { target, writesRotation } = entry;
    let writesPosition = entry.writesPosition;
    const parent = target.parent;
    if (parent) {
      if (writesRotation) worldRotation(parent, parentQuat).invert();
      if (writesPosition) {
        parentMatrix.copy(parent.matrixWorld).invert();
        // 父空间不可逆时保留局部位置，恢复缩放后再求解。
        writesPosition = parentMatrix.elements[15] !== 0;
      }
    } else {
      parentMatrix.identity();
      parentQuat.identity();
    }

    let total = 0;
    localPos.set(0, 0, 0);
    for (const source of entry.sources) {
      const weight = entry.weight * source.weight;
      if (writesRotation) {
        if (source.snapshot) sourceQuat.copy(source.snapshot.rotation);
        else worldRotation(source.node, sourceQuat);
        sourceQuat
          .multiply(entry.rotationOffset ?? source.rot)
          .premultiply(parentQuat);
        if (!total) localQuat.copy(sourceQuat);
        else localQuat.slerp(sourceQuat, weight / (total + weight));
      }
      if (writesPosition) {
        sourcePos
          .copy(source.pos)
          .applyMatrix4(source.snapshot?.matrix ?? source.node.matrixWorld)
          .applyMatrix4(parentMatrix);
        localPos.addScaledVector(sourcePos, weight);
      }
      total += weight;
    }
    if (writesPosition && entry.positionOffset)
      localPos.addScaledVector(entry.positionOffset, total);
    if (total < 1) {
      if (writesPosition) localPos.addScaledVector(entry.restPos, 1 - total);
      if (writesRotation) localQuat.slerp(entry.restRot, 1 - total);
    } else if (writesPosition && total > 1) localPos.multiplyScalar(1 / total);

    if (writesPosition) {
      target.position.set(
        entry.affectsPos[0] ? localPos.x : target.position.x,
        entry.affectsPos[1] ? localPos.y : target.position.y,
        entry.affectsPos[2] ? localPos.z : target.position.z
      );
    }
    if (writesRotation) {
      if (entry.affectsRot[0] && entry.affectsRot[1] && entry.affectsRot[2]) {
        target.quaternion.copy(localQuat);
      } else if (entry.rotationOffset) {
        // Unity 的外旋 Z → X → Y 对应 three 的内旋 YXZ。
        angles.setFromQuaternion(localQuat, 'YXZ');
        current.setFromQuaternion(target.quaternion, 'YXZ');
        if (!entry.affectsRot[0]) angles.x = current.x;
        if (!entry.affectsRot[1]) angles.y = current.y;
        if (!entry.affectsRot[2]) angles.z = current.z;
        target.quaternion.setFromEuler(angles);
      } else {
        // 旧包没有旋转偏移，保留原先的近似算法。
        // 逐轴掩码 = 只允许绕被勾选的轴转动：把「当前（动画）旋转 → 约束解」的增量
        // 按轴做 swing-twist 分解，只保留被勾选轴的 twist，再叠回当前旋转。
        // 不能直接拿解的欧拉分量去顶替动画值——那等于把骨头从动画姿势甩到别的朝向
        // （袖子 SleeveLittle 实测被甩出 133°，袖口整个翻到手外面，见 docs §6.7.2）。
        deltaQuat.copy(target.quaternion).invert().multiply(localQuat);
        maskedQuat.identity();
        for (let axis = 0; axis < 3; axis++) {
          if (entry.affectsRot[axis])
            maskedQuat.multiply(twist(deltaQuat, axis));
        }
        target.quaternion.multiply(maskedQuat);
      }
    }

    publish(target);
  }

  function apply() {
    passes = 0;
    appliedCount = 0;
    unconverged = 0;
    for (const node of nodes)
      node.updateWorldMatrix(
        !!node.parent && !nodes.has(node.parent),
        false,
        true
      );
    for (const { items, previous, cyclic, inputs } of groups) {
      appliedCount += items.length;
      if (!cyclic) {
        solve(items[0]);
        passes = Math.max(passes, 1);
        continue;
      }
      // 上游约束已提交，整组共享本帧的物理输入。其余节点继续读取最新解。
      for (const [node, snapshot] of inputs) {
        snapshot.matrix.copy(node.matrixWorld);
        worldRotation(node, snapshot.rotation);
      }
      // 按整轮比较，避免同一目标有多条约束时把中间值误判为残差。
      let firstError = 0;
      for (const { node, startPos, startRot } of previous) {
        startPos.copy(node.position);
        startRot.copy(node.quaternion);
      }
      for (let iteration = 1; iteration <= MAX_ITERATIONS; iteration++) {
        for (const { node, pos, rot } of previous) {
          pos.copy(node.position);
          rot.copy(node.quaternion);
        }
        for (const entry of items) solve(entry);
        passes = Math.max(passes, iteration);
        let error = 0;
        for (const { node, pos, rot } of previous) {
          error = Math.max(
            error,
            pos.distanceToSquared(node.position) / POSITION_EPS_SQ,
            (1 - Math.abs(rot.dot(node.quaternion))) / ROTATION_DOT_EPS
          );
        }
        if (error <= 1) break;
        if (iteration === 1) firstError = error;
        if (iteration === MAX_ITERATIONS) {
          unconverged++;
          // 自身跟随偏移子骨等无解环会逐帧累积位移。残差未下降时退回这一组的输入。
          if (error >= firstError * (1 - 1e-6)) {
            for (const { node, startPos, startRot } of previous) {
              node.position.copy(startPos);
              node.quaternion.copy(startRot);
              publish(node);
            }
          }
        }
      }
    }
    return appliedCount;
  }

  return {
    stats: () => ({
      total: entries.length,
      applied: appliedCount,
      passes,
      cycles,
      unconverged,
      missing,
      unsupported,
    }),
    apply,
  };
}

/*
 * 为什么「静止姿势」必须是常量（2026-12-14 修的裙子炸开）：
 *
 * koharu 的裙子是 `PB_outer/Outer.*` 一圈互相约束的骨环：A ← B/C 的 .001、B ← A/C 的 .001……
 * 每条权重都是 0.5（源 0.5+0.5），所以 `total = 0.5`，剩下的一半要拿「静止姿势」补齐。
 *
 * 如果这半份拿**本帧动画后的值**补：`x ← slerp(邻居·offset, x, 0.5)`，而邻居的世界旋转
 * 又随 x 一起动，环上 offsets 连乘不等于单位阵（导出/建模本来就有误差），迭代就没有不动点，
 * 整圈骨头变成一个「旋转泵」——每帧转一点，几秒钟就把裙子撑成一把伞（实测 6 s 内世界欧拉角
 * 173° → 79° → 141° → -108° → -168°，位置不动、朝向一直转）。
 *
 * Unity 里不会这样：`RotationConstraint` / `ParentConstraint` 在初始化时把目标变换存成
 * `*AtRest`，之后一直用这份常量。常量项把迭代钉住（收缩映射），环自然收敛到平滑姿势。
 * 所以这里也必须**建约束时抓一次**，并且存父节点局部空间，这样人整体走动时静止姿势跟着走。
 */
