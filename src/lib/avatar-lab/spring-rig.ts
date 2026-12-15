/**
 * 弹簧骨里的「假弹簧」：既没有回弹刚度、也没有重力的关节。
 *
 * VRM 弹簧骨的尾端是**世界坐标**里的积分点：stiffness 提供拉回静止方向的回复力，
 * gravityPower 提供外力；两者都是 0 时，尾端只会留在初始化时的世界坐标原地不动
 * （dragForce = 1 时速度直接清零）。骨架一旦整体位移/翻转，这根骨头就会指向那个
 * 旧的世界坐标，把整条子链带歪。
 *
 * kipfel 的 `Hair_Back`（`PB_HairBack_Root/0`，stiffness 0 / gravity 0 / drag 1）
 * 就是这种根骨，对应 VRC PhysBone 里固定根骨；AFK 躺下时它会把整片后发掀到头顶。
 * 这类关节按「刚性锚点」处理：保持绑定姿势的局部旋转、跟随父骨骼运动，其余关节照常模拟。
 */

export interface SpringJointSettingsLike {
  stiffness?: number | null;
  gravityPower?: number | null;
}

export interface SpringJointLike {
  settings: SpringJointSettingsLike;
  reset(): void;
}

export interface SpringManagerLike<J extends SpringJointLike> {
  joints: Set<J>;
  deleteJoint(joint: J): void;
}

/** 没有任何回复力与重力的关节 = 不是弹簧，是刚性锚点 */
export function isRigidSpringRoot(settings: SpringJointSettingsLike): boolean {
  const stiffness = settings.stiffness ?? 1;
  const gravityPower = settings.gravityPower ?? 0;
  return stiffness <= 0 && gravityPower <= 0;
}

/**
 * 从弹簧模拟器里摘掉刚性锚点（先 `reset()` 回绑定姿势的局部旋转），返回摘掉的个数。
 * 摘掉后它不再写骨骼旋转，父骨骼怎么动它就怎么动；挂在它下面的子链照常模拟。
 */
export function dropRigidSpringRoots<J extends SpringJointLike>(
  manager: SpringManagerLike<J> | null | undefined
): number {
  if (!manager) return 0;
  let dropped = 0;
  for (const joint of [...manager.joints]) {
    if (!isRigidSpringRoot(joint.settings)) continue;
    joint.reset();
    manager.deleteJoint(joint);
    dropped += 1;
  }
  return dropped;
}
