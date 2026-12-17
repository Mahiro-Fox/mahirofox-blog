/**
 * 约束求值：书在 AFK 里被「拿在手里」全靠这条链路，坏了就是书留在原点。
 *
 * 用例都按 Unity 实测的数字构造：`Book_center` 的 `ParentPositionOffset` 是
 * 「目标在源局部空间里的位置」，运行时必须按 `source.matrixWorld * offset` 求值。
 */

import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createConstraints } from '@/lib/unity-animator/constraints';
import type { BundleConstraint } from '@/lib/unity-animator/types';

function node(name: string, parent?: THREE.Object3D): THREE.Object3D {
  const object = new THREE.Object3D();
  object.name = name;
  if (parent) parent.add(object);
  return object;
}

/** 一棵最小骨架：root → hand，root → bookRoot → book */
function scene() {
  const root = node('root');
  const hips = node('hips', root);
  const hand = node('Hand.R', hips);
  hand.position.set(0.3, 1.2, -0.1);
  hand.quaternion.setFromEuler(new THREE.Euler(0, Math.PI / 2, 0));
  const bookRoot = node('khr_book_root', root);
  const book = node('Book_center', bookRoot);
  book.position.set(0, 0, 0.5);
  root.updateMatrixWorld(true);
  return { root, hips, hand, bookRoot, book };
}

function resolveFrom(map: Record<string, THREE.Object3D>) {
  return (path: string) => map[path] ?? null;
}

describe('约束依赖图', () => {
  it('下摆约束环共享帧首弹簧输入，下一帧重新采集，下游仍能读到最新骨架', () => {
    const root = node('root');
    const a = node('a', root),
      b = node('b', root);
    const left = node('left', a),
      right = node('right', b);
    const output = node('output', root);
    const runtime = createConstraints(
      resolveFrom({ a, b, left, right, output }),
      [
        follow('output', 'left', 'rotation'),
        { ...follow('a', 'right', 'rotation'), weight: 0.5 },
        { ...follow('b', 'left', 'rotation'), weight: 0.5 },
      ],
      new Set([left, right])
    );
    for (const angle of [0.4, -0.2, 0]) {
      // 模拟弹簧在世界坐标下求出的本帧朝向，父骨随后才由约束改写。
      left.rotation.z = angle - a.rotation.z;
      right.rotation.z = -angle - b.rotation.z;
      const local = left.rotation.z;
      runtime.apply();
      expect(a.rotation.z).toBeCloseTo(-angle / 2, 6);
      expect(b.rotation.z).toBeCloseTo(angle / 2, 6);
      expect(output.rotation.z).toBeCloseTo(local - angle / 2, 6);
      expect(runtime.stats()).toMatchObject({ cycles: 1, unconverged: 0 });
    }
  });

  function follow(
    target: string,
    path: string,
    kind: BundleConstraint['kind'] = 'position'
  ): BundleConstraint {
    return {
      target,
      kind,
      active: true,
      weight: 1,
      sources: [{ path, weight: 1, pos: [0, 0, 0], rot: [0, 0, 0, 1] }],
    };
  }

  it('位置约束在目标父空间叠加偏移，再按权重混合静止位置', () => {
    const root = node('root');
    const sleeve = node('sleeve', root);
    const arm = node('arm', root);
    arm.position.x = 4;
    arm.rotation.z = Math.PI / 2;
    const runtime = createConstraints(resolveFrom({ sleeve, arm }), [
      {
        ...follow('sleeve', 'arm'),
        weight: 0.25,
        positionOffset: [-2, 0, 0],
        positionAtRest: [1, 0, 0],
      },
    ]);
    runtime.apply();
    expect(sleeve.position.toArray()).toEqual([1.25, 0, 0]);
  });

  it.each([undefined, 0])('位置偏移为 %s 时不从同级骨骼推断偏移', (offset) => {
    const root = node('root');
    const a = node('a', root);
    const b = node('b', root);
    const arm = node('arm', root);
    a.position.x = 1;
    b.position.x = 2;
    arm.position.x = 4;
    const runtime = createConstraints(
      resolveFrom({ a, b, arm }),
      ['a', 'b'].map(
        (name): BundleConstraint => ({
          ...follow(name, 'arm'),
          positionOffset: offset === undefined ? undefined : [0, 0, 0],
          weight: 0.25,
          affectsPos: [true, true, false],
        })
      )
    );
    runtime.apply();
    expect([a.position.x, b.position.x]).toEqual([1.75, 2.5]);
    arm.position.set(8, 0, 2);
    runtime.apply();
    expect([a.position.x, b.position.x, a.position.z]).toEqual([2.75, 3.5, 0]);
  });

  it('非均匀缩放下挂件跟随真实骨骼朝向，零缩放隐藏再恢复不污染位置', () => {
    const root = node('root');
    const arm = node('arm', root);
    arm.scale.set(2, 0.5, 1);
    arm.rotation.y = 0.4;
    const hand = node('hand', arm);
    hand.rotation.z = 0.7;
    hand.position.set(1, 2, 0);
    const holder = node('holder', root);
    holder.rotation.x = -0.3;
    const prop = node('prop', holder);
    prop.position.set(0, 1, 0);
    const runtime = createConstraints(resolveFrom({ prop, hand }), [
      follow('prop', 'hand', 'parent'),
    ]);
    holder.scale.setScalar(0);
    runtime.apply();
    expect(prop.position.toArray()).toEqual([0, 1, 0]);
    holder.scale.set(1, 2, 3);
    runtime.apply();
    const rotation = holder.quaternion.clone().multiply(prop.quaternion);
    const expected = arm.quaternion.clone().multiply(hand.quaternion);
    expect(rotation.angleTo(expected)).toBeLessThan(1e-6);
    const position = prop.getWorldPosition(new THREE.Vector3());
    expect(
      position.distanceTo(hand.getWorldPosition(new THREE.Vector3()))
    ).toBeLessThan(1e-6);
  });

  it('逆序长链通过中间子骨传递本帧位置，无环只算一轮', () => {
    const root = node('root');
    const source = node('source', root);
    const a = node('a', root);
    const tip = node('tip', a);
    tip.position.x = 2;
    tip.updateMatrix();
    tip.matrixAutoUpdate = false;
    const b = node('b', root),
      c = node('c', root),
      d = node('d', root);
    const runtime = createConstraints(
      resolveFrom({ source, a, tip, b, c, d }),
      [
        follow('d', 'c'),
        follow('c', 'b'),
        follow('b', 'tip'),
        follow('a', 'source'),
      ]
    );
    for (const x of [3, -7]) {
      source.position.x = x;
      expect(runtime.apply()).toBe(4);
      expect(d.position.x).toBeCloseTo(x + 2);
      expect(runtime.stats()).toMatchObject({
        cycles: 0,
        passes: 1,
        applied: 4,
      });
    }
  });

  it('先更新目标父级，在带旋转和缩放的父空间内求位置并保留未选轴', () => {
    const root = node('root');
    const parent = node('parent', root),
      child = node('child', parent);
    const pivot = node('pivot', root),
      source = node('source', root);
    parent.scale.set(2, 3, 1);
    child.position.z = 5;
    pivot.position.set(1, 2, 0);
    pivot.rotation.z = Math.PI / 2;
    source.position.set(-2, 6, 0);
    const runtime = createConstraints(
      resolveFrom({ parent, child, pivot, source }),
      [
        { ...follow('child', 'source'), affectsPos: [true, true, false] },
        follow('parent', 'pivot', 'parent'),
      ]
    );
    runtime.apply();
    expect(child.position.x).toBeCloseTo(2);
    expect(child.position.y).toBeCloseTo(1);
    expect(child.position.z).toBe(5);
  });

  it('平移和旋转交叉引用但没有通道依赖时不会误判为环', () => {
    const root = node('root'),
      a = node('a', root),
      b = node('b', root);
    a.rotation.x = 0.3;
    b.position.x = 1;
    const runtime = createConstraints(resolveFrom({ a, b }), [
      follow('a', 'b'),
      follow('b', 'a', 'rotation'),
    ]);
    runtime.apply();
    expect(runtime.stats().cycles).toBe(0);
    expect(a.position.x).toBeCloseTo(1);
    expect(b.rotation.x).toBeCloseTo(0.3);
  });

  it('无解自环按上限停止并还原输入，后续无环节点读取还原后的值', () => {
    const root = node('root'),
      a = node('a', root),
      tip = node('tip', a),
      b = node('b', root);
    a.position.x = 3;
    tip.position.x = 1;
    const runtime = createConstraints(resolveFrom({ a, b, tip }), [
      follow('b', 'a'),
      follow('a', 'tip'),
    ]);
    for (let i = 0; i < 3; i++) {
      expect(runtime.apply()).toBe(2);
      expect(runtime.stats()).toMatchObject({
        cycles: 1,
        passes: 8,
        unconverged: 1,
      });
      expect(a.position.x).toBe(3);
      expect(b.position.x).toBe(3);
    }
  });
});

describe('约束：parent（AFK 的书）', () => {
  it('把目标摆到 源世界变换 × 局部偏移 上', () => {
    const { root, hand, book } = scene();
    const offsetPos: [number, number, number] = [-0.11, 0.14, 0.011];
    const offsetRot = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(0.3, -2.9, -2.3)
    );

    const runtime = createConstraints(
      resolveFrom({ 'Hand.R': hand, Book: book }),
      [
        {
          target: 'Book',
          kind: 'parent',
          active: true,
          weight: 1,
          sources: [
            {
              path: 'Hand.R',
              weight: 1,
              pos: offsetPos,
              rot: [offsetRot.x, offsetRot.y, offsetRot.z, offsetRot.w],
            },
          ],
        },
      ]
    );

    expect(runtime.stats().total).toBe(1);
    expect(runtime.apply()).toBe(1);

    // 期望：书的世界位置 = 手的矩阵 × 偏移
    const expected = new THREE.Vector3(...offsetPos).applyMatrix4(
      hand.matrixWorld
    );
    const actual = new THREE.Vector3();
    book.getWorldPosition(actual);
    expect(actual.distanceTo(expected)).toBeLessThan(1e-6);

    // 期望：书的世界旋转 = 手的世界旋转 × 偏移旋转
    const expectedQuat = new THREE.Quaternion();
    hand.getWorldQuaternion(expectedQuat);
    expectedQuat.multiply(offsetRot);
    const actualQuat = new THREE.Quaternion();
    book.getWorldQuaternion(actualQuat);
    expect(Math.abs(actualQuat.dot(expectedQuat))).toBeGreaterThan(0.999999);

    root.updateMatrixWorld(true);
  });

  it('手移动之后下一帧跟着走（不是只算一次）', () => {
    const { hand, book } = scene();
    const runtime = createConstraints(resolveFrom({ hand, book }), [
      {
        target: 'book',
        kind: 'parent',
        active: true,
        weight: 1,
        sources: [
          { path: 'hand', weight: 1, pos: [0, 0, 0], rot: [0, 0, 0, 1] },
        ],
      },
    ]);

    runtime.apply();
    const first = new THREE.Vector3();
    book.getWorldPosition(first);

    hand.position.set(1, 2, 3);
    runtime.apply();
    const second = new THREE.Vector3();
    book.getWorldPosition(second);

    expect(second.distanceTo(first)).toBeGreaterThan(0.5);
    expect(second.distanceTo(new THREE.Vector3(1, 2, 3))).toBeLessThan(1e-6);
  });

  it('权重 0.5 时落在 静止姿势 与 源 之间', () => {
    const { book, hand } = scene();
    book.position.set(0, 0, 0);
    hand.position.set(0, 0, 10);

    const runtime = createConstraints(resolveFrom({ book, hand }), [
      {
        target: 'book',
        kind: 'parent',
        active: true,
        weight: 0.5,
        sources: [
          { path: 'hand', weight: 1, pos: [0, 0, 0], rot: [0, 0, 0, 1] },
        ],
      },
    ]);
    runtime.apply();

    const world = new THREE.Vector3();
    book.getWorldPosition(world);
    expect(world.z).toBeCloseTo(5, 5);
  });

  it('affectsPos 关掉的轴保留动画值', () => {
    const { book, hand } = scene();
    hand.position.set(0, 0, 10);
    book.position.set(1, 0, 0);

    const runtime = createConstraints(resolveFrom({ book, hand }), [
      {
        target: 'book',
        kind: 'parent',
        active: true,
        weight: 1,
        affectsPos: [false, true, true],
        sources: [
          { path: 'hand', weight: 1, pos: [0, 0, 0], rot: [0, 0, 0, 1] },
        ],
      },
    ]);
    runtime.apply();

    expect(book.position.x).toBeCloseTo(1, 6);
    expect(book.position.z).toBeCloseTo(10, 6);
  });

  it('position 只改位置，不改旋转', () => {
    const { book, hand } = scene();
    hand.position.set(0, 3, 0);
    book.quaternion.setFromEuler(new THREE.Euler(0.2, 0.4, 0.6));
    const before = book.quaternion.clone();

    const runtime = createConstraints(resolveFrom({ book, hand }), [
      {
        target: 'book',
        kind: 'position',
        active: true,
        weight: 1,
        sources: [
          { path: 'hand', weight: 1, pos: [0, 0, 0], rot: [0, 0, 0, 1] },
        ],
      },
    ]);
    runtime.apply();

    expect(book.position.y).toBeCloseTo(3, 6);
    expect(book.quaternion.angleTo(before)).toBeLessThan(1e-6);
  });

  it('两个源按权重取平均', () => {
    const { book, root } = scene();
    const left = node('Left', root);
    const right = node('Right', root);
    left.position.set(-1, 0, 0);
    right.position.set(3, 0, 0);
    root.updateMatrixWorld(true);

    const runtime = createConstraints(resolveFrom({ book, left, right }), [
      {
        target: 'book',
        kind: 'position',
        active: true,
        weight: 1,
        sources: [
          { path: 'left', weight: 0.5, pos: [0, 0, 0], rot: [0, 0, 0, 1] },
          { path: 'right', weight: 0.5, pos: [0, 0, 0], rot: [0, 0, 0, 1] },
        ],
      },
    ]);
    runtime.apply();

    expect(book.position.x).toBeCloseTo(1, 6);
  });

  it('权重不足 1 时补的是「建约束时的姿势」，不是本帧动画值', () => {
    const { book, hand } = scene();
    book.position.set(0, 0, 0);
    hand.position.set(0, 0, 10);
    const runtime = createConstraints(resolveFrom({ book, hand }), [
      {
        target: 'book',
        kind: 'parent',
        active: true,
        weight: 0.5,
        sources: [
          { path: 'hand', weight: 1, pos: [0, 0, 0], rot: [0, 0, 0, 1] },
        ],
      },
    ]);

    // 模拟动画随后把书推到 z=8：补齐的那一半仍然是建约束时的 z=0
    book.position.z = 8;
    book.updateMatrix();
    runtime.apply();

    const world = new THREE.Vector3();
    book.getWorldPosition(world);
    expect(world.z).toBeCloseTo(5, 5);
  });

  it('环形互约束（裙子 Outer.*）会收敛，不会自激旋转', () => {
    // koharu 的裙子：一圈骨头互相拿邻居的 .001 当源，每条权重 0.5。
    // 偏移连乘不等于单位阵，只要「补齐的那一半」跟着本帧走，环就变成旋转泵。
    const root = node('root');
    const count = 8;
    const ring: THREE.Object3D[] = [];
    const tips: THREE.Object3D[] = [];
    const map: Record<string, THREE.Object3D> = {};
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2;
      const bone = node(`R${i}`, root);
      bone.position.set(Math.cos(angle) * 0.1, 0, Math.sin(angle) * 0.1);
      bone.quaternion.setFromEuler(new THREE.Euler(0.2 * i, 0.1 * i, 0));
      const tip = node(`T${i}`, bone);
      tip.position.set(0, -0.1, 0);
      ring.push(bone);
      tips.push(tip);
      map[`R${i}`] = bone;
      map[`T${i}`] = tip;
    }
    root.updateMatrixWorld(true);

    const tilt = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(0, 0.05, 0)
    );
    const list: BundleConstraint[] = ring.map((_, i) => ({
      target: `R${i}`,
      kind: 'rotation',
      active: true,
      weight: 0.5,
      sources: [
        {
          path: `T${(i + count - 1) % count}`,
          weight: 0.5,
          pos: [0, 0, 0],
          rot: [tilt.x, tilt.y, tilt.z, tilt.w],
        },
        {
          path: `T${(i + 1) % count}`,
          weight: 0.5,
          pos: [0, 0, 0],
          rot: [tilt.x, tilt.y, tilt.z, tilt.w],
        },
      ],
    }));

    const runtime = createConstraints((path) => map[path] ?? null, list);
    expect(runtime.stats().total).toBe(count);
    expect(runtime.stats().cycles).toBe(1);

    const start = ring.map((bone) =>
      bone.getWorldQuaternion(new THREE.Quaternion())
    );
    for (let frame = 0; frame < 240; frame++) runtime.apply();
    root.updateMatrixWorld(true);
    const settled = ring.map((bone) =>
      bone.getWorldQuaternion(new THREE.Quaternion())
    );
    expect(runtime.stats()).toMatchObject({
      passes: 1,
      unconverged: 0,
      applied: count,
    });

    for (let frame = 0; frame < 240; frame++) runtime.apply();
    root.updateMatrixWorld(true);
    const later = ring.map((bone) =>
      bone.getWorldQuaternion(new THREE.Quaternion())
    );

    for (let i = 0; i < count; i++) {
      // 收敛：再跑 240 帧几乎不动（自激时每帧都在转，实测旧实现 240 帧转出 90°+）
      expect(later[i].angleTo(settled[i])).toBeLessThan(0.01);
      // 有界：只被邻居拉了几度，没有跑飞（实测 ≤ 23°）
      expect(start[i].angleTo(later[i])).toBeLessThan(0.6);
    }
  });

  it('koharu 右袖在站姿下与 Unity 实测一致，重复求值不漂移', () => {
    const hand = node('Hand.R');
    const finger = node('ThumbProximal.R', hand);
    const sleeve = node('SleeveThumb.R', hand);
    // Unity 播放模式采样，四元数已换到 VRM 坐标系。
    finger.quaternion.set(-0.15467, -0.06847, -0.22282, -0.96007).normalize();
    sleeve.quaternion.set(0.007636, 0.007326, -0.059927, 0.998147).normalize();
    const runtime = createConstraints(resolveFrom({ sleeve, finger }), [
      {
        target: 'sleeve',
        kind: 'rotation',
        active: true,
        weight: 1,
        affectsRot: [true, false, true],
        rotationOffset: [-0.2436124, -0.06266874, -0.3027156, 0.9192871],
        sources: [
          { path: 'finger', weight: 1, pos: [0, 0, 0], rot: [0, 0, 0, 1] },
        ],
      },
    ]);
    const expected = new THREE.Quaternion(
      -0.09875,
      -0.00103,
      -0.07844,
      0.99202
    ).normalize();
    for (let i = 0; i < 10; i++) {
      runtime.apply();
      expect(sleeve.quaternion.angleTo(expected)).toBeLessThan(0.0002);
    }
  });

  it('半权重旋转使用显式静止姿势补齐，偏移只作用于源', () => {
    const { book, hand } = scene();
    book.rotation.y = 1;
    hand.rotation.y = 0.4;
    const runtime = createConstraints(resolveFrom({ book, hand }), [
      {
        target: 'book',
        kind: 'rotation',
        active: true,
        weight: 0.5,
        affectsRot: [false, true, false],
        rotationAtRest: [0, 0, 0, 1],
        rotationOffset: [0, Math.sin(0.1), 0, Math.cos(0.1)],
        sources: [
          { path: 'hand', weight: 1, pos: [0, 0, 0], rot: [0, 0, 0, 1] },
        ],
      },
    ]);
    runtime.apply();
    expect(book.rotation.y).toBeCloseTo(0.3, 6);
  });

  it('逐轴掩码只绕被勾选的轴转（袖子跟手指）', () => {
    // 手指绕 Z 转 30°，袖子骨只在 Z 轴上跟：结果就是 30° 的 Z 旋转
    const root = node('root');
    const hand = node('Hand', root);
    const sleeve = node('Sleeve', hand);
    const finger = node('Finger', hand);
    finger.quaternion.setFromEuler(new THREE.Euler(0, 0, Math.PI / 6));
    root.updateMatrixWorld(true);

    const runtime = createConstraints(
      resolveFrom({ Sleeve: sleeve, Finger: finger }),
      [
        {
          target: 'Sleeve',
          kind: 'rotation',
          active: true,
          weight: 1,
          affectsRot: [false, false, true],
          sources: [
            { path: 'Finger', weight: 1, pos: [0, 0, 0], rot: [0, 0, 0, 1] },
          ],
        },
      ]
    );
    runtime.apply();

    const expected = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(0, 0, Math.PI / 6)
    );
    expect(sleeve.quaternion.angleTo(expected)).toBeLessThan(0.01);
  });

  it('逐轴掩码的增量是纯 Z（旧实现把骨头甩到源的朝向）', () => {
    // 袖子骨相对手是 80° 的 Y 旋转（koharu 实测），手指朝另一个方向。
    // 旧实现拿「解的欧拉分量」顶替动画值，增量不再是绕被勾选轴的旋转，
    // 袖子被甩出 133°，袖口整个翻到手外面。
    const root = node('root');
    const hand = node('Hand', root);
    const sleeve = node('Sleeve', hand);
    sleeve.quaternion.setFromEuler(new THREE.Euler(0.12, 1.4, -0.02));
    const finger = node('Finger', hand);
    finger.quaternion.setFromEuler(new THREE.Euler(1.3, -0.4, 1.6));
    root.updateMatrixWorld(true);
    const before = sleeve.quaternion.clone();

    const runtime = createConstraints(
      resolveFrom({ Sleeve: sleeve, Finger: finger }),
      [
        {
          target: 'Sleeve',
          kind: 'rotation',
          active: true,
          weight: 1,
          affectsRot: [false, false, true],
          sources: [
            { path: 'Finger', weight: 1, pos: [0, 0, 0], rot: [0, 0, 0, 1] },
          ],
        },
      ]
    );
    runtime.apply();

    // 相对当前旋转的增量必须只绕 Z
    const delta = before.clone().invert().multiply(sleeve.quaternion);
    const euler = new THREE.Euler().setFromQuaternion(delta, 'ZXY');
    expect(Math.abs(euler.x)).toBeLessThan(1e-6);
    expect(Math.abs(euler.y)).toBeLessThan(1e-6);
  });

  it('逐轴掩码在源与当前一致时是恒等', () => {
    const root = node('root');
    const hand = node('Hand', root);
    const sleeve = node('Sleeve', hand);
    const finger = node('Finger', hand);
    sleeve.quaternion.setFromEuler(new THREE.Euler(0.12, 1.4, -0.02));
    finger.quaternion.copy(sleeve.quaternion);
    root.updateMatrixWorld(true);
    const before = sleeve.quaternion.clone();

    const runtime = createConstraints(
      resolveFrom({ Sleeve: sleeve, Finger: finger }),
      [
        {
          target: 'Sleeve',
          kind: 'rotation',
          active: true,
          weight: 1,
          affectsRot: [false, true, false],
          sources: [
            { path: 'Finger', weight: 1, pos: [0, 0, 0], rot: [0, 0, 0, 1] },
          ],
        },
      ]
    );
    runtime.apply();

    expect(sleeve.quaternion.angleTo(before)).toBeLessThan(1e-6);
  });

  it('inactive 的约束不动任何东西', () => {
    const { book, hand } = scene();
    hand.position.set(5, 5, 5);
    book.position.set(0, 0, 0.5);

    const runtime = createConstraints(resolveFrom({ book, hand }), [
      {
        target: 'book',
        kind: 'parent',
        active: false,
        weight: 1,
        sources: [
          { path: 'hand', weight: 1, pos: [0, 0, 0], rot: [0, 0, 0, 1] },
        ],
      },
    ]);

    expect(runtime.stats().total).toBe(0);
    expect(runtime.apply()).toBe(0);
    expect(book.position.z).toBeCloseTo(0.5, 6);
  });

  it('找不到节点只记账，不抛异常', () => {
    const { book } = scene();
    const runtime = createConstraints(resolveFrom({ book }), [
      {
        target: 'book',
        kind: 'parent',
        active: true,
        weight: 1,
        sources: [
          { path: 'missing', weight: 1, pos: [0, 0, 0], rot: [0, 0, 0, 1] },
        ],
      },
      {
        target: 'ghost',
        kind: 'parent',
        active: true,
        weight: 1,
        sources: [
          { path: 'book', weight: 1, pos: [0, 0, 0], rot: [0, 0, 0, 1] },
        ],
      },
    ]);

    expect(runtime.stats().total).toBe(0);
    expect(runtime.stats().missing).toEqual(['missing', 'ghost']);
    expect(runtime.apply()).toBe(0);
  });

  it('aim / scale 记为不支持，但不算错误', () => {
    const { book, hand } = scene();
    const list: BundleConstraint[] = [
      {
        target: 'book',
        kind: 'aim',
        active: true,
        weight: 1,
        sources: [
          { path: 'hand', weight: 1, pos: [0, 0, 0], rot: [0, 0, 0, 1] },
        ],
        aimAxis: [0, 0, 1],
        upAxis: [0, 1, 0],
      },
    ];
    const runtime = createConstraints(resolveFrom({ book, hand }), list);
    expect(runtime.stats().unsupported).toEqual(['aim']);
    expect(runtime.apply()).toBe(0);
  });
});
