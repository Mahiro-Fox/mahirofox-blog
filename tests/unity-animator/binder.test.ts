import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createBinder, emptyStats } from '@/lib/unity-animator/binder';
import { createBindingTable } from '@/lib/unity-animator/bindings';
import { buildNodeIndex } from '@/lib/unity-animator/bundle';
import type { BundleClip } from '@/lib/unity-animator/types';
import { clip, makeBundle } from './fixtures';

function sceneWithAvatar() {
  const root = new THREE.Group();
  root.name = 'Body';

  const hat = new THREE.Mesh();
  hat.name = 'khr_hat';

  const body = new THREE.Mesh();
  body.name = 'BodyMesh';
  body.morphTargetDictionary = { eye_blink: 0, eye_blink_L: 1 };
  body.morphTargetInfluences = [0, 0];

  const arm = new THREE.Group();
  arm.name = 'khr_arm';
  const hips = new THREE.Group();
  hips.name = 'Hips';
  arm.add(hips);
  root.add(hat, body, arm);

  return { root, hat, body, hips };
}

const testClip: BundleClip = {
  name: 'test',
  duration: 1,
  loop: false,
  curves: [
    { path: 'khr_hat', ch: 'active', mode: 'step', t: [0], v: [0] },
    {
      path: 'BodyMesh',
      ch: 'morph',
      target: 'eye_blink',
      mode: 'linear',
      t: [0, 1],
      v: [0, 1],
    },
    {
      path: 'khr_arm/Hips',
      ch: 'rot',
      mode: 'linear',
      t: [0, 1],
      v: [0, 0, 0, 1, 0, 0, 0.7071, 0.7071],
    },
    { path: 'khr_arm/Hips', ch: 'pos', mode: 'linear', t: [0], v: [0, 1, 0] },
  ],
};

function binderFor(target: BundleClip, root = sceneWithAvatar().root) {
  const table = createBindingTable(makeBundle({ clips: { c: target } }));
  return createBinder(buildNodeIndex(root), table);
}

// 坐标换算已经挪到导出器（bundle v6 起曲线值就是 VRM 空间），运行时原样写入，
// 所以这里不再有「镜像 / 不镜像」的分支需要钉。实测依据见 docs §6.6 的骨骼对照表。

describe('绑定器', () => {
  it('渲染器开关保留多材质网格的相机层，不影响子件和对象激活', () => {
    const root = new THREE.Group();
    const coat = new THREE.Group();
    coat.name = 'Coat';
    const a = new THREE.Mesh();
    const b = new THREE.Mesh();
    b.layers.set(3);
    const pin = new THREE.Mesh();
    pin.name = 'Pin';
    coat.add(a, b, pin);
    root.add(coat);
    const toggle = clip('toggle', {
      curves: [
        { path: 'Coat', ch: 'active', mode: 'step', t: [0, 1], v: [0, 1] },
        { path: 'Coat', ch: 'renderer', mode: 'step', t: [0, 2], v: [1, 0] },
      ],
    });
    const table = createBindingTable(makeBundle({ clips: { toggle } }));
    const binder = createBinder(
      buildNodeIndex(root),
      table,
      undefined,
      undefined,
      { Coat: false, 'Coat/Pin': true }
    );
    const masks = () => [a.layers.mask, b.layers.mask, pin.layers.mask];
    expect(masks()).toEqual([0, 0, 1]);
    for (let i = 0; i < 2; i++) {
      binder.applyClipAt(toggle, 0);
      expect(coat.visible).toBe(false);
      expect(masks()).toEqual([1, 8, 1]);
      binder.applyClipAt(toggle, 1);
      expect(coat.visible).toBe(true);
      binder.applyClipAt(toggle, 2);
      expect(masks()).toEqual([0, 0, 1]);
    }
    binder.applyClipAt(toggle, 0);
    table.refs.forEach((_, i) => binder.resetBinding(i, emptyStats()));
    expect(coat.visible).toBe(true);
    expect(masks()).toEqual([0, 0, 1]);
  });

  it('按构建后的目标曲线同步身体和服装，保留独立子件的同名形状', () => {
    const { root, body } = sceneWithAvatar();
    const cloth = new THREE.Mesh();
    cloth.name = 'Cloth';
    const pin = new THREE.Mesh();
    pin.name = 'Pin';
    for (const mesh of [body, cloth, pin]) {
      mesh.morphTargetDictionary = { Fit: 0 };
      mesh.morphTargetInfluences = [0.9];
    }
    body.add(cloth, pin);
    const paths = ['BodyMesh', 'BodyMesh/Cloth', 'BodyMesh/Pin'];
    const sync = clip('sync', {
      curves: paths.slice(0, 2).map((path) => ({
        path,
        ch: 'morph' as const,
        target: 'Fit',
        mode: 'linear' as const,
        t: [0, 1],
        v: [0, 1],
      })),
    });
    const table = createBindingTable(makeBundle({ clips: { sync } }));
    const binder = createBinder(
      buildNodeIndex(root),
      table,
      undefined,
      { BodyMesh: { Fit: 0 }, 'BodyMesh/Cloth': { Fit: 0.25 } },
      Object.fromEntries(paths.map((path) => [path, true]))
    );
    const weights = () =>
      [body, cloth, pin].map((mesh) => mesh.morphTargetInfluences![0]);
    expect(weights()).toEqual([0, 0.25, 0.9]);
    binder.applyClipAt(sync, 0.5);
    expect(weights()).toEqual([0.5, 0.5, 0.9]);
    table.refs.forEach((_, i) => binder.resetBinding(i, emptyStats()));
    expect(weights()).toEqual([0, 0.25, 0.9]);
  });

  it('写入 visible / morph / 骨骼 TRS', () => {
    const { root, hat, body, hips } = sceneWithAvatar();
    const binder = binderFor(testClip, root);

    const stats = binder.applyClipAt(testClip, 0.5);
    expect(stats.applied).toBe(4);
    expect(stats.missingNode).toBe(0);

    expect(hat.visible).toBe(false);
    expect(body.morphTargetInfluences![0]).toBeCloseTo(0.5, 5);
    expect(hips.quaternion.z).toBeCloseTo(0.3827, 3);
    expect(hips.position.x).toBeCloseTo(-0, 6);
    expect(hips.position.y).toBeCloseTo(1, 6);
  });

  it('路径找不到时计入 missingNode 而不是抛错', () => {
    const missing: BundleClip = {
      ...clip('missing'),
      curves: [
        { path: 'nope', ch: 'rot', mode: 'linear', t: [0], v: [0, 0, 0, 1] },
      ],
    };
    const binder = binderFor(missing);
    const stats = binder.applyClipAt(missing, 0);
    expect(stats.missingNode).toBe(1);
  });

  it('morph 名不存在时计入 missingMorph', () => {
    const unknown: BundleClip = {
      ...clip('morph'),
      curves: [
        {
          path: 'BodyMesh',
          ch: 'morph',
          target: 'nope',
          mode: 'linear',
          t: [0],
          v: [1],
        },
      ],
    };
    const binder = binderFor(unknown);
    const stats = binder.applyClipAt(unknown, 0);
    expect(stats.missingMorph).toBe(1);
  });
});

describe('权重混合', () => {
  it('rot 权重 0.5 落在静止姿势与目标姿势之间', () => {
    const { root, hips } = sceneWithAvatar();
    const binder = binderFor(testClip, root);
    const index = binder.table.indexOf(testClip.curves[2]);

    const stats = {
      applied: 0,
      missingNode: 0,
      missingMorph: 0,
      missingMaterial: 0,
    };
    binder.applyResolved(index, [0, 0, 0.7071, 0.7071], 0.5, stats);

    // 90° → 45°，z = sin(22.5°)
    expect(hips.quaternion.z).toBeCloseTo(0.3827, 3);
    expect(hips.quaternion.w).toBeCloseTo(0.9239, 3);
  });

  it('weight=1 时直接写目标值', () => {
    const { root, hips } = sceneWithAvatar();
    const binder = binderFor(testClip, root);
    const index = binder.table.indexOf(testClip.curves[2]);

    const stats = {
      applied: 0,
      missingNode: 0,
      missingMorph: 0,
      missingMaterial: 0,
    };
    binder.applyResolved(index, [0, 0, 0.7071, 0.7071], 1, stats);

    expect(hips.quaternion.z).toBeCloseTo(0.7071, 3);
  });

  it('active 用 0.5 阈值判定，权重不足时保持可见', () => {
    const { root, hat } = sceneWithAvatar();
    const binder = binderFor(testClip, root);
    const index = binder.table.indexOf(testClip.curves[0]);

    const stats = {
      applied: 0,
      missingNode: 0,
      missingMorph: 0,
      missingMaterial: 0,
    };
    // 静止值 true(1) → 目标 false(0)，权重 0.3 → 0.7，仍可见
    binder.applyResolved(index, [0], 0.3, stats);
    expect(hat.visible).toBe(true);

    binder.applyResolved(index, [0], 1, stats);
    expect(hat.visible).toBe(false);
  });

  it('morph 权重混合到静止值', () => {
    const { root, body } = sceneWithAvatar();
    const binder = binderFor(testClip, root);
    const index = binder.table.indexOf(testClip.curves[1]);

    const stats = {
      applied: 0,
      missingNode: 0,
      missingMorph: 0,
      missingMaterial: 0,
    };
    binder.applyResolved(index, [1], 0.4, stats);

    expect(body.morphTargetInfluences![0]).toBeCloseTo(0.4, 5);
  });
});
