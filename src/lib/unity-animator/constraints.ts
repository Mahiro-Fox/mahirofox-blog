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
 * - 权重总和 < 1 的部分留给**静止姿势**：Unity 在约束初始化那一刻把目标的局部变换
 *   存成 `*AtRest`，之后一直用这份常量；这里同样在建约束时抓一次（父节点局部空间，
 *   跟着父节点走），**不能**用「本帧动画后的值」代替，见文件末尾注释；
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
  /** 静止姿势（建约束时抓一次，存父节点局部空间，跟着父节点走） */
  restPos: THREE.Vector3;
  restRot: THREE.Quaternion;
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

    // 静止姿势：约束启用那一刻的局部变换（Unity 的 `*AtRest`）。
    // 必须在任何动画写入之前抓，否则「权重不足 1 的部分」会跟着动画走，
    // 环形互相约束的裙子（Outer.*）就会变成一个永动的旋转泵，见文件末尾。
    const rest = captureRest(target);

    entries.push({
      kind: item.kind,
      target,
      weight: item.weight ?? 1,
      affectsPos: item.affectsPos ?? ALL_AXES,
      affectsRot: item.affectsRot ?? ALL_AXES,
      sources,
      restPos: rest.pos,
      restRot: rest.rot,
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

  /** 抓「静止姿势」：世界变换换算到父节点局部空间，父节点动了它才跟着动 */
  function captureRest(target: THREE.Object3D) {
    let top: THREE.Object3D = target;
    while (top.parent) top = top.parent;
    top.updateMatrixWorld(true);

    const pos = new THREE.Vector3();
    const rot = new THREE.Quaternion();
    target.getWorldPosition(pos);
    target.getWorldQuaternion(rot);

    const parent = target.parent;
    if (parent) {
      // 建约束时用的临时量：上面的共享 scratch 还没初始化（TDZ）
      const inverseParent = new THREE.Matrix4()
        .copy(parent.matrixWorld)
        .invert();
      pos.applyMatrix4(inverseParent);
      rot.premultiply(
        parent.getWorldQuaternion(new THREE.Quaternion()).invert()
      );
    }
    return { pos, rot };
  }

  function solve(entry: ResolvedConstraint) {
    const target = entry.target;
    const parent = target.parent;
    if (!parent) return;

    // 静止姿势（常量）换回本帧世界空间；权重不足 1 时用它补齐
    restPos.copy(entry.restPos).applyMatrix4(parent.matrixWorld);
    parent.getWorldQuaternion(parentQuat);
    restQuat.copy(parentQuat).multiply(entry.restRot);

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
