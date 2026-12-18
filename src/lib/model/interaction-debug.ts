import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DynamicDrawUsage,
  LineBasicMaterial,
  LineSegments,
  Quaternion,
  Raycaster,
  Vector2,
  Vector3,
  type Camera,
} from 'three';
import type { ParamStore } from '@/lib/unity-animator/params';
import type { BoneDrag } from './bone-drag';
import {
  createContactProbe,
  createContactShape,
  visible,
  type bindContacts,
} from './clickable-contacts';

export type DebugHit = {
  kind: 'contact' | 'bone';
  path: string;
  active: boolean;
  values: Record<string, number>;
};
export type DebugFrame = {
  contacts: number;
  bones: number;
  hits: DebugHit[];
  last: DebugHit[];
  current: Record<string, number>;
};
export type InteractionDebug = {
  contacts: boolean;
  bones: boolean;
  report: (frame: DebugFrame) => void;
};

const cyan = new Color('#00dccd'),
  violet = new Color('#b18aff'),
  gold = new Color('#ffae14'),
  white = new Color('#ffffff');
const up = new Vector3(0, 1, 0);

// 第四个分量指定所在端盖，渲染时再应用实际半径和半轴长。
type Point = [number, number, number, number];
function capsuleLines() {
  const lines: Point[] = [];
  for (const side of [-1, 1]) {
    for (let i = 0; i < 16; i++) {
      const a = (i * Math.PI) / 8,
        b = ((i + 1) * Math.PI) / 8;
      lines.push(
        [Math.cos(a), 0, Math.sin(a), side],
        [Math.cos(b), 0, Math.sin(b), side]
      );
      if (i < 8)
        for (const x of [0, 1]) {
          const cap = (t: number): Point => [
            x * Math.cos(t),
            side * Math.sin(t),
            (1 - x) * Math.cos(t),
            side,
          ];
          lines.push(cap(a), cap(b));
        }
    }
    lines.push(
      [side, 0, 0, -1],
      [side, 0, 0, 1],
      [0, 0, side, -1],
      [0, 0, side, 1]
    );
  }
  return lines;
}
const capsule = capsuleLines();
const box: Point[] = [];
for (let n = 0; n < 8; n++) {
  const corner = (i: number): Point => [
    i & 1 ? 1 : -1,
    i & 2 ? 1 : -1,
    i & 4 ? 1 : -1,
    0,
  ];
  for (const bit of [1, 2, 4])
    if (!(n & bit)) box.push(corner(n), corner(n | bit));
}

export function createInteractionDebug(
  canvas: HTMLCanvasElement,
  camera: Camera,
  options: InteractionDebug,
  contacts: ReturnType<typeof bindContacts>,
  drag: BoneDrag,
  params: ParamStore
) {
  // 整个覆盖层共用一个动态线段缓冲，不进入头像节点索引，也不参与鼠标事件。
  const count =
    contacts.targets.length +
    drag.chains.reduce((sum, c) => sum + c.segments.length, 0);
  const capacity = (capsule.length + 2) * count * 3;
  const positions = new BufferAttribute(new Float32Array(capacity), 3).setUsage(
    DynamicDrawUsage
  );
  const colors = new BufferAttribute(new Float32Array(capacity), 3).setUsage(
    DynamicDrawUsage
  );
  const geometry = new BufferGeometry()
    .setAttribute('position', positions)
    .setAttribute('color', colors);
  const material = new LineBasicMaterial({
    vertexColors: true,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    opacity: 0.82,
    toneMapped: false,
  });
  const lines = new LineSegments(geometry, material);
  lines.frustumCulled = false;
  lines.renderOrder = 10000;
  lines.raycast = () => {};
  const probe = createContactProbe(),
    shape = createContactShape();
  const cast = new Raycaster(),
    pointer = new Vector2();
  const a = new Vector3(),
    b = new Vector3(),
    center = new Vector3(),
    axis = new Vector3(),
    point = new Vector3();
  const rotation = new Quaternion();
  let last: DebugHit[] = [];
  let hovering = false,
    cursor = 0,
    lastTime = -Infinity,
    lastKey = '';
  function move(e: PointerEvent) {
    const rect = canvas.getBoundingClientRect();
    pointer.set(
      ((e.clientX - rect.left) * 2) / rect.width - 1,
      1 - ((e.clientY - rect.top) * 2) / rect.height
    );
    hovering = Math.max(Math.abs(pointer.x), Math.abs(pointer.y)) <= 1;
  }
  function leave() {
    hovering = false;
  }
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerleave', leave);
  window.addEventListener('blur', leave);

  function vertex(v: Vector3, color: Color) {
    positions.setXYZ(cursor, v.x, v.y, v.z);
    colors.setXYZ(cursor++, color.r, color.g, color.b);
  }
  function draw(
    origin: Vector3,
    q: Quaternion,
    radius: number,
    half: number,
    color: Color,
    size?: Vector3
  ) {
    for (const [x, y, z, side] of size ? box : capsule) {
      point.set(x, y, z);
      if (size) point.multiply(size);
      else {
        point.multiplyScalar(radius);
        point.y += side * half;
      }
      vertex(point.applyQuaternion(q).add(origin), color);
    }
  }

  function update(now: number) {
    cursor = 0;
    let contactCount = 0,
      boneCount = 0;
    const hits: DebugHit[] = [];
    if (hovering) cast.setFromCamera(pointer, camera);
    const hover =
      hovering && !drag.active
        ? drag.pick(cast.ray, camera.getWorldDirection(axis))
        : null;
    const selected = drag.active ?? (hover && hover.chain.segments[hover.end]);
    for (const target of contacts.targets) {
      const { host, node, contact } = target;
      if (!visible(host)) continue;
      contactCount++;
      const active =
        target.triggered && contacts.written.has(contact.parameter);
      const hit =
        active ||
        (hovering && !drag.active && probe(cast.ray, node, contact) > 0);
      if (hit)
        hits.push({
          kind: 'contact',
          path: contact.path,
          active,
          values: { [contact.parameter]: params.get(contact.parameter) },
        });
      if (!options.contacts) continue;
      const world = shape(node, contact);
      draw(
        world.center,
        world.orientation,
        world.radius,
        world.half,
        active ? gold : hit ? white : cyan,
        contact.shapeType === 'Box' ? world.size : undefined
      );
    }
    for (const { host, segments, config } of drag.chains) {
      if (!visible(host)) continue;
      for (const segment of segments) {
        const { bone, tip, joint } = segment;
        if (!visible(bone) || joint.radius <= 0) continue;
        boneCount++;
        const hit = selected === segment;
        if (hit) {
          const values: Record<string, number> = {};
          if (config.parameter)
            for (const suffix of [
              '_IsGrabbed',
              '_Angle',
              '_Stretch',
              '_Squish',
            ]) {
              const name = config.parameter + suffix;
              if (params.typeOf(name)) values[name] = params.get(name);
            }
          hits.push({
            kind: 'bone',
            path: joint.path,
            active: !!drag.active,
            values,
          });
        }
        if (!options.bones) continue;
        bone.getWorldPosition(a);
        tip.getWorldPosition(b);
        axis.subVectors(b, a);
        const half = axis.length() / 2;
        if (!half) continue;
        const color = hit ? (drag.active ? gold : white) : violet;
        vertex(a, color);
        vertex(b, color);
        draw(
          center.lerpVectors(a, b, 0.5),
          rotation.setFromUnitVectors(up, axis.normalize()),
          joint.radius * bone.matrixWorld.getMaxScaleOnAxis(),
          half,
          color
        );
      }
    }
    geometry.setDrawRange(0, cursor);
    lines.visible = cursor > 0;
    if (cursor > 0) {
      for (const attribute of [positions, colors]) {
        attribute.clearUpdateRanges();
        attribute.addUpdateRange(0, cursor * 3);
        attribute.needsUpdate = true;
      }
    }
    // 命中切换立即上报，避免漏掉只维持一帧的 OnEnter。
    const key = hits.map((h) => h.kind + h.path + h.active).join('|');
    if (key !== lastKey || now - lastTime >= 100) {
      lastTime = now;
      lastKey = key;
      const active = hits.filter((hit) => hit.active);
      if (active.length) last = active;
      const current: Record<string, number> = {};
      if (!active.length)
        for (const hit of last)
          for (const name of Object.keys(hit.values))
            current[name] = params.get(name);
      options.report({
        contacts: contactCount,
        bones: boneCount,
        hits,
        last: active.length ? [] : last,
        current,
      });
    }
  }
  function dispose() {
    canvas.removeEventListener('pointermove', move);
    canvas.removeEventListener('pointerleave', leave);
    window.removeEventListener('blur', leave);
    lines.removeFromParent();
    geometry.dispose();
    material.dispose();
  }
  return { lines, update, dispose };
}
