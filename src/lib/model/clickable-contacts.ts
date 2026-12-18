import { Box3, Quaternion, Ray, Vector3, type Object3D } from 'three';
import type { NodeIndex } from '@/lib/unity-animator/bundle';
import type { BundleInteractions } from '@/lib/unity-animator/interactions';
import type { ParamStore } from '@/lib/unity-animator/params';

type Contact = BundleInteractions['contacts'][number];

// 调试线框和射线检测共享同一组世界空间尺寸。
export function createContactShape() {
  const center = new Vector3();
  const scale = new Vector3();
  const orientation = new Quaternion();
  const offset = new Quaternion();
  const size = new Vector3();
  const shape = { center, orientation, size, radius: 0, half: 0 };
  return (root: Object3D, contact: Contact) => {
    root.updateWorldMatrix(true, false);
    root.matrixWorld.decompose(center, orientation, scale);
    center.fromArray(contact.position).applyMatrix4(root.matrixWorld);
    orientation.multiply(offset.fromArray(contact.rotation));
    size.fromArray(contact.size).multiply(scale).multiplyScalar(0.5);
    size.set(Math.abs(size.x), Math.abs(size.y), Math.abs(size.z));
    const uniform = Math.max(
      Math.abs(scale.x),
      Math.abs(scale.y),
      Math.abs(scale.z)
    );
    shape.radius = contact.radius * uniform;
    shape.half =
      contact.shapeType === 'Capsule'
        ? Math.max(0, (contact.height * uniform) / 2 - shape.radius)
        : 0;
    return shape;
  };
}

export function createContactProbe() {
  const shape = createContactShape();
  const a = new Vector3();
  const b = new Vector3();
  const local = new Ray();
  const box = new Box3();

  // 射线穿过的最小同心盒决定深度，避免斜向观察时按世界坐标轴误判。
  function boxDepth(
    ray: Ray,
    { center, orientation, size: a }: ReturnType<typeof shape>
  ) {
    if (Math.min(a.x, a.y, a.z) <= 0) return 0;
    orientation.invert();
    local.origin
      .copy(ray.origin)
      .sub(center)
      .applyQuaternion(orientation)
      .divide(a);
    local.direction
      .copy(ray.direction)
      .applyQuaternion(orientation)
      .divide(a)
      .normalize();
    function intersects(extent: number) {
      box.min.setScalar(-extent);
      box.max.setScalar(extent);
      return local.intersectsBox(box);
    }
    if (!intersects(1)) return 0;
    let low = 0,
      high = 1;
    for (let i = 0; i < 12; i++) {
      const mid = (low + high) / 2;
      if (intersects(mid)) high = mid;
      else low = mid;
    }
    return 1 - low;
  }

  return (ray: Ray, root: Object3D, contact: Contact) => {
    const world = shape(root, contact);
    if (contact.shapeType === 'Box') return boxDepth(ray, world);
    const { center, orientation, radius, half } = world;
    if (!radius) return 0;
    if (half <= 0) return Math.max(0, 1 - ray.distanceToPoint(center) / radius);
    a.set(0, half, 0).applyQuaternion(orientation);
    b.copy(center).sub(a);
    a.add(center);
    return Math.max(
      0,
      1 - Math.sqrt(Math.max(0, ray.distanceSqToSegment(a, b))) / radius
    );
  };
}

export function visible(node: Object3D | null) {
  for (let t = node; t; t = t.parent) if (!t.visible) return false;
  return true;
}

export function bindContacts(
  contacts: Contact[],
  index: NodeIndex,
  params: ParamStore,
  tag: string,
  activeDefaults: Record<string, boolean>
) {
  const probe = createContactProbe();
  const targets = contacts.flatMap((contact) => {
    const { parameter, path, root } = contact;
    if (
      !contact.enabled ||
      !contact.allowOthers ||
      !parameter ||
      !params.typeOf(parameter) ||
      (tag && !contact.collisionTags.includes(tag)) ||
      index.duplicates.includes(path) ||
      index.duplicates.includes(root)
    )
      return [];
    const host = index.nodes.get(path);
    const node = index.nodes.get(root);
    if (!host || !node) return [];
    // 初始关闭的接收器只有在已记录关闭节点时才能随动画恢复。
    if (
      !contact.active &&
      !Object.keys(activeDefaults).some(
        (key) =>
          !activeDefaults[key] && (path === key || path.startsWith(key + '/'))
      )
    )
      return [];
    return [{ contact, host, node, inside: false, triggered: false }];
  });
  const values = new Map<string, number>();
  const written = new Set<string>();

  function sample(ray: Ray) {
    values.clear();
    let hit = false;
    for (const target of targets) {
      const { contact, host, node } = target;
      const depth = visible(host) ? probe(ray, node, contact) : 0;
      const entered = !target.inside && depth > 0;
      target.inside = depth > 0;
      target.triggered = false;
      if (!target.inside) continue;
      hit = true;
      const { receiverType, parameter } = contact;
      if (receiverType === 'OnEnter' && !entered) continue;
      target.triggered = true;
      const value = receiverType === 'Proximity' ? depth : 1;
      values.set(parameter, Math.max(value, values.get(parameter) ?? 0));
    }
    return hit;
  }

  function apply() {
    for (const name of written)
      if (!values.has(name)) params.setTransient(name, undefined);
    written.clear();
    for (const [name, value] of values) {
      params.setTransient(name, value);
      written.add(name);
    }
  }
  function release() {
    for (const target of targets) target.inside = target.triggered = false;
    values.clear();
    apply();
  }
  return { sample, apply, release, targets, written };
}
