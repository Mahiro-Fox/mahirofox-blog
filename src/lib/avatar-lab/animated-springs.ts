import {
  VRMSpringBoneJoint,
  type VRMSpringBoneManager,
} from '@pixiv/three-vrm';
import { Object3D, Quaternion } from 'three';
import type { Binder } from '@/lib/unity-animator/binder';
import type { AvatarBundle, BundleCurve } from '@/lib/unity-animator/types';

// 按实际键间隔计算保形 Hermite 切线。换向时减速，经过中间姿势时保持速度。
function periodicTangents(times: number[], values: number[]) {
  const last = times.length - 1;
  const slopes = new Array<number>(values.length).fill(0);
  for (let i = 0; i < last; i++) {
    const prev = i === 0 ? last - 1 : i - 1;
    const left = times[prev + 1] - times[prev];
    const right = times[i + 1] - times[i];
    if (left <= 0 || right <= 0) continue;
    for (let k = 0; k < 4; k++) {
      const j = i * 4 + k;
      const a = (values[j] - values[prev * 4 + k]) / left;
      const b = (values[j + 4] - values[j]) / right;
      if (a * b <= 0) continue;
      const w1 = 2 * right + left;
      const w2 = right + 2 * left;
      slopes[j] = (w1 + w2) / (w1 / a + w2 / b);
    }
  }
  slopes.copyWithin(last * 4, 0, 4);
  return slopes;
}

function easeSwing(curve: BundleCurve, duration: number): BundleCurve {
  if (
    curve.mode !== 'linear' ||
    curve.t.length < 3 ||
    curve.t[0] !== 0 ||
    Math.abs(curve.t[curve.t.length - 1] - duration) > 1e-5
  )
    return curve;
  const first = new Quaternion().fromArray(curve.v).normalize();
  // 逐段对齐四元数半球。整圈旋转导致首尾异号时保留原始最短弧采样。
  const v = curve.v.slice();
  const prev = first.clone();
  const next = new Quaternion();
  for (let offset = 4; offset < v.length; offset += 4) {
    next.fromArray(v, offset);
    if (prev.dot(next) < 0) for (let k = 0; k < 4; k++) v[offset + k] *= -1;
    prev.fromArray(v, offset).normalize();
  }
  if (first.dot(prev) < 0 || first.angleTo(prev) > 1e-4) return curve;
  const tangent = periodicTangents(curve.t, v);
  return { ...curve, v, mode: 'cubic', i: tangent, o: tangent };
}

const tailBone = /(?:^|\/)(?:tail|しっぽ|尻尾)[._\d]*$/i;
// 按节点名匹配，避免 ForeArm、Bear_Keyholder 等无关骨骼。
const earBone =
  /(?:^|\/)(?:[a-z]+[_-]|kemo|cat|animal)?(?:ear|耳|みみ)(?:[._-](?:l|r|left|right|\d+))*$/i;

export function prepareSpringMotion(source: AvatarBundle) {
  const paths = new Set<string>();
  let clips: AvatarBundle['clips'] | undefined;
  for (const [key, clip] of Object.entries(source.clips)) {
    let curves: BundleCurve[] | undefined;
    for (const [index, curve] of clip.curves.entries()) {
      if (curve.ch !== 'rot') continue;
      const tail = tailBone.test(curve.path);
      if (!tail && !earBone.test(curve.path)) continue;
      // 耳朵保留原动画节奏，只有尾巴的闭合摆动需要补切线。
      paths.add(curve.path);
      if (!tail || !clip.loop || clip.duration <= 0) continue;
      const next = easeSwing(curve, clip.duration);
      if (next !== curve) {
        curves ??= clip.curves.slice();
        curves[index] = next;
      }
    }
    if (curves) {
      clips ??= { ...source.clips };
      clips[key] = { ...clip, curves };
    }
  }
  return { bundle: clips ? { ...source, clips } : source, paths };
}

/** 在独立坐标系里运行 VRM 弹簧。父矩阵是动画目标，求出的局部旋转仅表示物理偏移。 */
function followMotion(source: VRMSpringBoneJoint) {
  const bone = source.bone;
  source.reset();
  const rest = bone.quaternion.clone();
  const target = new Quaternion();
  const frame = new Object3D();
  frame.matrixAutoUpdate = false;
  const pivot = new Object3D();
  const tip = new Object3D();
  tip.position.copy(source.initialLocalChildPosition);
  frame.add(pivot);
  pivot.add(tip);
  const spring = new VRMSpringBoneJoint(
    pivot,
    tip,
    source.settings,
    source.colliderGroups
  );
  let ready = false;
  return {
    reset() {
      ready = false;
      pivot.quaternion.identity();
      pivot.updateMatrix();
    },
    restore() {
      bone.quaternion.copy(rest);
      bone.updateMatrix();
    },
    capture() {
      target.copy(bone.quaternion);
    },
    step(dt: number) {
      bone.quaternion.copy(target);
      bone.updateMatrix();
      bone.updateWorldMatrix(true, false);
      frame.matrix.copy(bone.matrixWorld);
      frame.updateMatrixWorld(true);
      if (!ready) {
        spring.setInitState();
        ready = true;
      }
      spring.update(dt);
      bone.quaternion.multiply(pivot.quaternion).normalize();
      bone.updateMatrix();
      bone.updateWorldMatrix(false, false);
    },
  };
}

/** 只接管与耳朵、尾巴的旋转绑定重叠的弹簧链。 */
export function attachAnimatedSprings(
  manager: VRMSpringBoneManager,
  binder: Pick<Binder, 'node'>,
  paths: ReadonlySet<string>
) {
  if (!paths.size) return null;
  const joints = new Map([...manager.joints].map((j) => [j.bone, j]));
  const roots = new Set<VRMSpringBoneJoint>();
  for (const path of paths) {
    const node = binder.node(path);
    if (!node) continue;
    let root = joints.get(node);
    if (!root) continue;
    while (root.bone.parent && joints.has(root.bone.parent))
      root = joints.get(root.bone.parent)!;
    roots.add(root);
  }
  const selected: VRMSpringBoneJoint[] = [];
  for (const root of roots) {
    const chain: VRMSpringBoneJoint[] = [];
    let joint: VRMSpringBoneJoint | undefined = root;
    while (joint) {
      chain.push(joint);
      joint = joint.child ? joints.get(joint.child) : undefined;
    }
    if (
      chain.some(
        (j) => j.center || j.limit || !j.initialLocalChildPosition.lengthSq()
      )
    )
      continue;
    selected.push(...chain);
  }
  if (!selected.length) return null;
  const colliders = new Set(
    selected.flatMap((j) =>
      j.colliderGroups.flatMap((group) => group.colliders)
    )
  );
  for (const joint of selected) manager.deleteJoint(joint);
  const followers = selected.map(followMotion);
  return {
    reset() {
      for (const follower of followers) follower.reset();
    },
    beforeAnimation() {
      // 没有曲线的末节也要清掉上一帧偏移，避免反馈进本帧目标。
      for (const follower of followers) follower.restore();
    },
    afterAnimation(delta: number) {
      for (const collider of colliders) collider.updateWorldMatrix(true, false);
      for (const follower of followers) follower.capture();
      // 接近 60 fps 时避免微小帧时波动使阻尼每帧切换一次和两次。
      const steps = Math.max(1, Math.round(delta * 60));
      for (let i = 0; i < steps; i++)
        for (const follower of followers) follower.step(delta / steps);
    },
    dispose() {
      for (const joint of selected) {
        joint.reset();
        manager.addJoint(joint);
      }
    },
  };
}
