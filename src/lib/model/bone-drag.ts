import {
  MathUtils,
  Plane,
  Quaternion,
  Vector3,
  type Object3D,
  type Ray,
} from 'three';
import type { NodeIndex } from '@/lib/unity-animator/bundle';
import type { BundleInteractions } from '@/lib/unity-animator/interactions';
import type { ParamStore } from '@/lib/unity-animator/params';
import { visible } from './clickable-contacts';
import { canGrab } from './menu';
import { isRigidSpringRoot } from './spring-rig';

type PhysBone = BundleInteractions['physBones'][number];
type Joint = PhysBone['chains'][number]['joints'][number];
type Spring = {
  child: Object3D | null;
  settings: { stiffness: number; dragForce: number };
};
type Segment = {
  bone: Object3D;
  tip: Object3D;
  joint: Exclude<Joint, { endpoint: true }>;
  base: Quaternion;
  // 相对当帧基础姿势的旋转向量（弧度）和角速度（弧度/秒）。
  offset: Vector3;
  velocity: Vector3;
  frequency: number;
  damping: number;
  maxX: number;
  maxZ: number;
  frame: Quaternion;
  axis: Vector3;
  goal: Vector3;
};
type Chain = { host: Object3D; config: PhysBone; segments: Segment[] };
type Grab = {
  chain: Chain;
  end: number;
  ratio: number;
  plane: Plane;
  anchor: Vector3;
  target: Vector3;
};

const up = new Vector3(0, 1, 0);

// 以实际子骨方向为轴，限制相对于本帧动画和物理姿势的摆动，不引入绕骨段的扭转。
function createLimiter() {
  const q = new Quaternion();
  const dir = new Vector3();
  return (segment: Segment, type: PhysBone['limitType']) => {
    const { bone, base, axis, frame, maxX, maxZ } = segment;
    q.copy(base).invert().multiply(bone.quaternion);
    dir.copy(axis).applyQuaternion(q);
    if (type !== 'None') {
      dir.applyQuaternion(q.copy(frame).invert());
      const angle = Math.acos(MathUtils.clamp(dir.y, -1, 1));
      const length = Math.hypot(dir.x, dir.z);
      let x = length > 1e-7 ? (angle * dir.z) / length : angle;
      let z = length > 1e-7 ? (-angle * dir.x) / length : 0;
      if (!maxX) x = 0;
      if (!maxZ) z = 0;
      const scale = Math.max(
        1,
        Math.hypot(maxX ? x / maxX : 0, maxZ ? z / maxZ : 0)
      );
      const swing = Math.hypot(x, z) / scale;
      const s = swing ? Math.sin(swing) / (swing * scale) : 0;
      dir.set(-z * s, Math.cos(swing), x * s).applyQuaternion(frame);
    }
    bone.quaternion
      .copy(base)
      .multiply(q.setFromUnitVectors(axis, dir.normalize()))
      .normalize();
    bone.updateMatrix();
  };
}

export function createBoneDrag(
  configs: PhysBone[],
  index: NodeIndex,
  springs: ReadonlyMap<Object3D, Spring>,
  params: ParamStore,
  activeDefaults: Record<string, boolean>
) {
  const chains: Chain[] = [];
  const resolve = (path: string) =>
    index.duplicates.includes(path) ? undefined : index.nodes.get(path);
  for (const config of configs) {
    if (!canGrab(config)) continue;
    const host = resolve(config.path);
    if (!host || !resolve(config.root)) continue;
    if (
      !config.active &&
      !Object.keys(activeDefaults).some(
        (key) =>
          !activeDefaults[key] &&
          (config.path === key || config.path.startsWith(key + '/'))
      )
    )
      continue;
    for (const { joints } of config.chains) {
      const segments: Segment[] = [];
      for (let i = 0; i < joints.length - 1; i++) {
        const joint = joints[i];
        const bone = resolve(joint.path);
        const tip = resolve(joints[i + 1].path);
        const spring = bone && springs.get(bone);
        // 刚性锚点、缺失路径和不匹配的 VRM 不能参与逆解。
        if (
          joint.endpoint ||
          !bone ||
          !tip ||
          tip.parent !== bone ||
          spring?.child !== tip ||
          isRigidSpringRoot(spring.settings) ||
          !tip.position.lengthSq()
        ) {
          if (segments.length)
            chains.push({ host, config, segments: segments.splice(0) });
          continue;
        }
        const axis = tip.position.clone().normalize();
        const frame = new Quaternion()
          .setFromUnitVectors(up, axis)
          .multiply(
            new Quaternion().fromArray(joint.limitRotation).normalize()
          );
        const maxX =
          config.limitType === 'None'
            ? Math.PI
            : MathUtils.degToRad(Math.max(0, joint.maxAngleX));
        const maxZ =
          config.limitType === 'Hinge'
            ? 0
            : config.limitType === 'Polar'
              ? MathUtils.degToRad(Math.max(0, joint.maxAngleZ))
              : maxX;
        segments.push({
          maxX,
          maxZ,
          bone,
          tip,
          joint,
          axis,
          frame,
          goal: new Vector3(),
          base: new Quaternion(),
          offset: new Vector3(),
          velocity: new Vector3(),
          // 刚度决定摆动快慢，链末端稍慢。阻力越小，余摆保留越久。
          frequency:
            (12 +
              4 * Math.sqrt(MathUtils.clamp(spring.settings.stiffness, 0, 4))) *
            (1 - 0.24 * joint.ratio),
          damping:
            0.36 + 0.36 * MathUtils.clamp(spring.settings.dragForce, 0, 1),
        });
      }
      if (segments.length) chains.push({ host, config, segments });
    }
  }

  const start = new Vector3(),
    end = new Vector3(),
    near = new Vector3(),
    point = new Vector3();
  const from = new Vector3(),
    to = new Vector3(),
    rotation = new Quaternion();
  const limit = createLimiter();
  const impulse = new Vector3();
  const previous = new Vector3();
  const error = new Vector3();
  const projected = new Vector3();

  // 拖动和回弹共用同一套二阶弹簧，松手只改变目标和刚度，不清除角速度。
  function stepSprings(
    segments: Segment[],
    heldEnd: number,
    config: PhysBone,
    delta: number
  ) {
    const steps = Math.max(1, Math.ceil(delta * 120));
    const dt = delta / steps;
    const tracking = 30 + 22 * MathUtils.clamp(config.grabMovement, 0, 1);
    for (let step = 0; step < steps; step++) {
      impulse.setScalar(0);
      for (let i = 0; i < segments.length; i++) {
        const {
          base,
          goal,
          axis,
          velocity,
          offset,
          frequency,
          damping,
          joint,
          frame,
          maxX,
          maxZ,
        } = segments[i];
        const held = i <= heldEnd;
        const omega = held ? tracking * (1 - 0.16 * joint.ratio) : frequency;
        const drag = held ? 0.84 : damping;
        previous.copy(velocity);
        // 把父节的角速度变化转入当前骨骼空间。未抓住的末段因惯性反向弯曲，随后追上。
        impulse.applyQuaternion(rotation.copy(base).invert());
        velocity.addScaledVector(impulse, held ? -0.16 : -0.55);
        error.subVectors(goal, offset);
        velocity
          .addScaledVector(error, omega * omega * dt)
          .multiplyScalar(1 / (1 + 2 * drag * omega * dt));
        velocity.addScaledVector(axis, -velocity.dot(axis)).clampLength(0, 14);
        offset.addScaledVector(velocity, dt);

        // 惯性也受摆角限制。到达边界时移除向外的速度，避免一直积累后突然弹开。
        projected.copy(offset).applyQuaternion(rotation.copy(frame).invert());
        if (!maxX) projected.x = 0;
        if (!maxZ) projected.z = 0;
        const extent = Math.hypot(
          maxX ? projected.x / maxX : 0,
          maxZ ? projected.z / maxZ : 0
        );
        if (extent > 1) projected.divideScalar(extent);
        projected.applyQuaternion(frame);
        projected.addScaledVector(axis, -projected.dot(axis));
        error.subVectors(offset, projected);
        if (error.lengthSq() > 1e-12) {
          error.normalize();
          velocity.addScaledVector(error, -Math.max(0, velocity.dot(error)));
          offset.copy(projected);
        }
        impulse.multiplyScalar(0.8).add(velocity).sub(previous);
      }
    }
    let angle = 0;
    for (const { bone, base, offset } of segments) {
      const swing = offset.length();
      angle = Math.max(angle, swing);
      bone.quaternion.copy(base);
      if (swing > 1e-8) {
        rotation.setFromAxisAngle(from.copy(offset).divideScalar(swing), swing);
        bone.quaternion.multiply(rotation);
      }
      bone.updateMatrix();
    }
    return angle;
  }
  let current: Grab | null = null;
  let applied = false;
  let released = false;
  let pendingFlick = false;

  function pick(ray: Ray, normal: Vector3) {
    let best = Infinity;
    let hit: Grab | null = null;
    for (const chain of chains) {
      if (!visible(chain.host)) continue;
      for (const [i, segment] of chain.segments.entries()) {
        const { bone, tip, joint } = segment;
        if (!visible(bone)) continue;
        bone.getWorldPosition(start);
        tip.getWorldPosition(end);
        const length = start.distanceTo(end);
        if (length < 1e-6) continue;
        const distanceSq = ray.distanceSqToSegment(start, end, near, point);
        const radius = joint.radius * bone.matrixWorld.getMaxScaleOnAxis();
        if (radius <= 0 || distanceSq > radius * radius) continue;
        const depth =
          near.distanceTo(ray.origin) -
          Math.sqrt(Math.max(0, radius * radius - distanceSq));
        if (depth >= best) continue;
        best = depth;
        const ratio = Math.max(0.15, start.distanceTo(point) / length);
        const target = start.clone().lerp(end, ratio);
        const plane = new Plane().setFromNormalAndCoplanarPoint(normal, target);
        const anchor = ray.intersectPlane(plane, new Vector3());
        if (!anchor) continue;
        if (chain.config.snapToHand) anchor.setScalar(0);
        else anchor.subVectors(target, anchor);
        hit = { chain, end: i, ratio, plane, anchor, target };
      }
    }
    return hit;
  }

  function write(grab: Grab, angle?: number) {
    const prefix = grab.chain.config.parameter;
    if (!prefix) return;
    params.setTransient(
      prefix + '_IsGrabbed',
      angle === undefined ? undefined : 1
    );
    params.setTransient(prefix + '_Angle', angle);
    // 保持骨长，不产生伸缩。
    params.setTransient(
      prefix + '_Stretch',
      angle === undefined ? undefined : 0
    );
    params.setTransient(
      prefix + '_Squish',
      angle === undefined ? undefined : 0
    );
  }

  // 只在最终显示时叠加拖动，下一帧在任何动画或弹簧采样前还原。
  function restore() {
    if (!current || !applied) return;
    for (const { bone, base } of current.chain.segments) {
      bone.quaternion.copy(base);
      bone.updateMatrix();
    }
    current.chain.segments[0].bone.updateWorldMatrix(true, true);
    applied = false;
  }
  function cancel() {
    restore();
    if (current && !released) write(current);
    current = null;
    released = false;
    pendingFlick = false;
  }
  function begin(hit: Grab) {
    const resume = current?.chain === hit.chain;
    cancel();
    current = hit;
    if (!resume)
      for (const segment of hit.chain.segments) {
        segment.offset.setScalar(0);
        segment.velocity.setScalar(0);
      }
    write(hit, 0);
  }
  function move(ray: Ray) {
    if (current && ray.intersectPlane(current.plane, point))
      current.target.copy(point).add(current.anchor);
  }
  function release(lastRay?: Ray) {
    if (!current || released) return;
    // 最后一次移动和抬键可能在同一帧内，补采尚未经过弹簧求解的位移。
    if (lastRay) {
      start.copy(current.target);
      move(lastRay);
      pendingFlick = start.distanceToSquared(current.target) > 1e-10;
    }
    write(current);
    released = true;
  }

  function finish(delta: number) {
    if (!current) return;
    const { chain, end: last, ratio, target } = current;
    const { segments, config } = chain;
    const grabbed = segments[last];
    if (
      !visible(chain.host) ||
      !visible(grabbed.bone) ||
      segments.some(
        ({ bone }) =>
          bone.scale.x === 0 || bone.scale.y === 0 || bone.scale.z === 0
      )
    ) {
      cancel();
      return;
    }
    for (const segment of segments) {
      segment.base.copy(segment.bone.quaternion);
      segment.goal.setScalar(0);
    }
    if (!released || pendingFlick) {
      // CCD 每轮先把目标传到各节父空间，再从命中点向根部更新旋转。
      // 只沿当前链换算，避免在迭代中读取弹簧尚未刷新的世界矩阵。
      for (let pass = 0; pass < 4; pass++) {
        segments[0].bone.parent!.worldToLocal(to.copy(target));
        for (let i = 0; i <= last; i++) {
          const { bone, goal } = segments[i];
          goal.copy(to).sub(bone.position);
          to.copy(goal)
            .applyQuaternion(rotation.copy(bone.quaternion).invert())
            .divide(bone.scale);
        }
        from.copy(grabbed.tip.position).multiplyScalar(ratio);
        for (let i = last; i >= 0; i--) {
          const segment = segments[i];
          const { bone, goal } = segment;
          from.multiply(bone.scale);
          if (from.lengthSq() >= 1e-12 && goal.lengthSq() >= 1e-12) {
            start.copy(from).normalize().applyQuaternion(bone.quaternion);
            rotation.setFromUnitVectors(start, goal.normalize());
            bone.quaternion.premultiply(rotation);
            limit(segment, config.limitType);
          }
          from.applyQuaternion(bone.quaternion).add(bone.position);
        }
      }
      for (let i = 0; i <= last; i++) {
        const { bone, goal, base } = segments[i];
        rotation.copy(base).invert().multiply(bone.quaternion);
        goal.set(rotation.x, rotation.y, rotation.z);
        goal.setLength(2 * Math.atan2(goal.length(), Math.max(0, rotation.w)));
      }
    }
    if (pendingFlick) {
      const dt = Math.min(delta, 1 / 120);
      stepSprings(segments, last, config, dt);
      for (const segment of segments) segment.goal.setScalar(0);
      delta -= dt;
      pendingFlick = false;
    }
    const angle = stepSprings(segments, released ? -1 : last, config, delta);
    if (!released) write(current, angle / Math.PI);
    else if (
      segments.every(
        (s) => s.offset.lengthSq() < 1e-7 && s.velocity.lengthSq() < 1e-5
      )
    ) {
      for (const { bone, base } of segments) {
        bone.quaternion.copy(base);
        bone.updateMatrix();
      }
      current = null;
      return;
    }
    applied = true;
    segments[0].bone.updateWorldMatrix(true, true);
  }
  return {
    pick,
    begin,
    move,
    release,
    cancel,
    restore,
    finish,
    chains,
    get active() {
      return current && !released ? current.chain.segments[current.end] : null;
    },
  };
}

export type BoneDrag = ReturnType<typeof createBoneDrag>;
