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

    const start = ring.map((bone) =>
      bone.getWorldQuaternion(new THREE.Quaternion())
    );
    for (let frame = 0; frame < 240; frame++) runtime.apply();
    root.updateMatrixWorld(true);
    const settled = ring.map((bone) =>
      bone.getWorldQuaternion(new THREE.Quaternion())
    );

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
