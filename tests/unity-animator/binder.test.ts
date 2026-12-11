import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  createBinder,
  unityQuatToThree,
  unityVecToThree,
} from '@/lib/unity-animator/binder';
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

describe('坐标换算', () => {
  it('四元数翻转 y/z 分量并保持单位长度', () => {
    const q = unityQuatToThree(0, 0, 0.7071, 0.7071);
    expect(q.x).toBeCloseTo(0, 5);
    expect(q.y).toBeCloseTo(-0, 5);
    expect(q.z).toBeCloseTo(-0.7071, 4);
    expect(q.w).toBeCloseTo(0.7071, 4);
    expect(Math.hypot(q.x, q.y, q.z, q.w)).toBeCloseTo(1, 5);
  });

  it('位置只翻 X', () => {
    const v = unityVecToThree(1, 2, 3);
    expect([v.x, v.y, v.z]).toEqual([-1, 2, 3]);
  });
});

describe('绑定器', () => {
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

  it('显式关闭镜像时不翻转分量', () => {
    const { root, hips } = sceneWithAvatar();
    const binder = binderFor(testClip, root);
    binder.applyClipAt(testClip, 1, { mirror: false });
    expect(hips.quaternion.z).toBeCloseTo(0.7071, 3);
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
