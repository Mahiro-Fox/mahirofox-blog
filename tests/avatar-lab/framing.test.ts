import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  FRAME_FILL_X,
  FRAME_FILL_Y,
  frameDistance,
  measureVisibleBounds,
  orbitPivot,
} from '@/lib/model/framing';

const FOV = 32;
const ASPECT = 1400 / 717;

describe('frameDistance', () => {
  it('竖向约束：模型高度翻倍，距离翻倍，占比恒定', () => {
    const a = frameDistance({
      width: 0.8,
      height: 1.5,
      fovDeg: FOV,
      aspect: ASPECT,
    });
    const b = frameDistance({
      width: 0.8,
      height: 3.0,
      fovDeg: FOV,
      aspect: ASPECT,
    });
    expect(b / a).toBeCloseTo(2, 6);

    const halfTan = Math.tan((FOV * Math.PI) / 360);
    // 该距离下模型投影高度 = 2·d·tan(fov/2)，应正好是画面高度的 FRAME_FILL_Y
    const projected = (height: number, d: number) => height / (2 * d * halfTan);
    expect(projected(1.5, a)).toBeCloseTo(FRAME_FILL_Y, 6);
    expect(projected(3.0, b)).toBeCloseTo(FRAME_FILL_Y, 6);
  });

  it('小模型拉近、大模型推远（不同身高占比一致）', () => {
    const kipfel = frameDistance({
      width: 0.7,
      height: 1.2,
      fovDeg: FOV,
      aspect: ASPECT,
    });
    const eku = frameDistance({
      width: 0.9,
      height: 1.6,
      fovDeg: FOV,
      aspect: ASPECT,
    });
    const big = frameDistance({
      width: 1.2,
      height: 2.4,
      fovDeg: FOV,
      aspect: ASPECT,
    });
    expect(kipfel).toBeLessThan(eku);
    expect(eku).toBeLessThan(big);
    // 相同的占比公式下，距离与高度成正比
    expect(eku / kipfel).toBeCloseTo(1.6 / 1.2, 6);
    expect(big / eku).toBeCloseTo(2.4 / 1.6, 6);
  });

  it('窄画布时横向约束接管：横向占比不超过 FRAME_FILL_X', () => {
    const aspect = 0.5;
    const width = 1.2;
    const height = 1.0;
    const d = frameDistance({ width, height, fovDeg: FOV, aspect });
    const halfTan = Math.tan((FOV * Math.PI) / 360);
    const horizontal = width / (2 * d * halfTan * aspect);
    expect(horizontal).toBeCloseTo(FRAME_FILL_X, 6);
    expect(horizontal).toBeLessThanOrEqual(1);
  });

  it('宽画布时竖向约束主导，不因画布变宽而拉近', () => {
    const wide = frameDistance({
      width: 0.8,
      height: 1.5,
      fovDeg: FOV,
      aspect: 3,
    });
    const normal = frameDistance({
      width: 0.8,
      height: 1.5,
      fovDeg: FOV,
      aspect: 1.2,
    });
    expect(wide).toBe(normal);
  });
});

describe('orbitPivot', () => {
  it('水平轴心取身体中轴（hips 的 x/z），竖向取包围盒中心', () => {
    // 长后发把包围盒中心拉到 z=-0.11，身体中轴在 z=0
    const box = new THREE.Box3(
      new THREE.Vector3(-0.4, 0, -0.4),
      new THREE.Vector3(0.4, 1, 0.16)
    );
    const pivot = orbitPivot(box, { x: 0.002, z: 0.011 });
    expect(pivot.x).toBeCloseTo(0.002, 5);
    expect(pivot.z).toBeCloseTo(0.011, 5);
    expect(pivot.y).toBeCloseTo(0.5, 5);
  });

  it('拿不到身体中轴时退回包围盒中心', () => {
    const box = new THREE.Box3(
      new THREE.Vector3(-0.4, 0, -0.4),
      new THREE.Vector3(0.4, 1, 0.2)
    );
    const pivot = orbitPivot(box, null);
    expect(pivot.x).toBeCloseTo(0, 5);
    expect(pivot.y).toBeCloseTo(0.5, 5);
    expect(pivot.z).toBeCloseTo(-0.1, 5);
  });
});

describe('measureVisibleBounds', () => {
  function meshBox(size: [number, number, number], y: number, visible = true) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size));
    mesh.position.set(0, y, 0);
    mesh.visible = visible;
    return mesh;
  }

  it('只统计可见网格，隐藏的换装件不撑大包围盒', () => {
    const root = new THREE.Group();
    root.add(meshBox([0.5, 1.2, 0.3], 0.6));
    const hidden = meshBox([4, 4, 4], 0, false);
    root.add(hidden);
    const box = measureVisibleBounds(root);
    const size = box.getSize(new THREE.Vector3());
    expect(size.y).toBeCloseTo(1.2, 5);
    expect(size.x).toBeCloseTo(0.5, 5);
  });

  it('统计网格的世界变换（缩放 / 位移生效）', () => {
    const root = new THREE.Group();
    const mesh = meshBox([1, 2, 0.5], 1);
    mesh.scale.setScalar(2);
    root.add(mesh);
    root.scale.setScalar(0.5);
    const box = measureVisibleBounds(root);
    const size = box.getSize(new THREE.Vector3());
    // 几何体高 2 → mesh 缩放 2 后高 4（中心 y=1）→ 根节点再缩 0.5：高 2，范围 -0.5..1.5
    expect(size.y).toBeCloseTo(2, 5);
    expect(box.min.y).toBeCloseTo(-0.5, 5);
    expect(box.max.y).toBeCloseTo(1.5, 5);
  });

  it('空场景不抛错', () => {
    const box = measureVisibleBounds(new THREE.Group());
    expect(box.isEmpty()).toBe(true);
  });
});
