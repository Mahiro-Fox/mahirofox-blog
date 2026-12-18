import type { VRM } from '@pixiv/three-vrm';
import type { Object3D } from 'three';
import type { Binder } from '@/lib/unity-animator/binder';
import { attachAnimatedSprings } from './animated-springs';
import { dropRigidSpringRoots } from './spring-rig';

/** 每个 VRM 实例独占一套调度器。各子系统单独推进，禁止同时调用 vrm.update。 */
export function createVrmScheduler(
  vrm: VRM | null,
  binder: Pick<Binder, 'node'>,
  paths: ReadonlySet<string>,
  written: Set<Object3D>
) {
  const manager = vrm?.springBoneManager;
  // 在摘除刚性锚点和动画跟随链之前记录完整映射，供兼容性诊断核对。
  const springSegments = new Map(
    [...(manager?.joints ?? [])].map((j) => [j.bone, j])
  );
  dropRigidSpringRoots(manager);
  const followers = manager
    ? attachAnimatedSprings(manager, binder, paths)
    : null;
  const joints = [...(manager?.joints ?? [])];
  const springBones = new Set(joints.map((j) => j.bone));
  // 仅在动画和弹簧交接时更新管理器的依赖排序。
  const suspended = new Set<(typeof joints)[number]>();
  const materials = [...new Set(vrm?.materials)];
  function begin(delta: number, humanoidUpdate: boolean) {
    written.clear();
    if (!vrm) return;
    vrm.humanoid.autoUpdateHumanBones = humanoidUpdate;
    vrm.humanoid.update();
    vrm.lookAt?.update(delta);
    // 表情管理器会先清空自身绑定。放在动画和 Viseme 之前，避免冲掉最终写入。
    vrm.expressionManager?.update();
    followers?.beforeAnimation();
  }

  function updateSkeleton(delta: number) {
    vrm?.nodeConstraintManager?.update();
    if (!manager) return;
    for (const joint of joints) {
      if (written.has(joint.bone)) {
        if (!suspended.has(joint)) {
          manager.deleteJoint(joint);
          suspended.add(joint);
        }
      } else if (suspended.delete(joint)) {
        // 重新接手时从当前父级重建尾端积分点，丢弃暂停前的速度。
        joint.bone.updateWorldMatrix(true, false, true);
        joint.reset();
        manager.addJoint(joint);
      }
    }
    manager.update(delta);
  }

  function finish(delta: number) {
    followers?.afterAnimation(delta);
    for (const material of materials) {
      if ('update' in material && typeof material.update === 'function')
        material.update(delta);
    }
  }
  function reset() {
    if (!manager) return;
    for (const joint of suspended) manager.addJoint(joint);
    suspended.clear();
    manager.reset();
    followers?.reset();
  }
  function dispose() {
    followers?.dispose();
    for (const joint of suspended) manager?.addJoint(joint);
    suspended.clear();
    written.clear();
  }
  return {
    begin,
    updateSkeleton,
    finish,
    reset,
    dispose,
    springBones,
    springSegments,
  };
}
