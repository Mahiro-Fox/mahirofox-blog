import * as THREE from 'three';

/**
 * 初始镜头自适应：按模型可见包围盒把镜头推到合适距离，让不同大小的模型
 * 在画布里都占据差不多的比例（竖向约 84%，横向约 90%）。
 *
 * 只用于「载入完成时定一次机位」；之后用户拖动视角、调头像高度都不再自动移动镜头
 * （否则拖高度滑杆时模型屏幕尺寸不变，看起来像滑杆坏了）。
 */

/** 模型在画面里占竖向 / 横向的比例（留出边距） */
export const FRAME_FILL_Y = 0.84;
export const FRAME_FILL_X = 0.9;

/** 视线方向（目标 → 相机）：正面略俯视，和原先 [0,1.45,3.2] → [0,1.05,0] 的俯角一致 */
export const VIEW_DIRECTION: readonly [number, number, number] = [0, 0.125, 1];

/**
 * 让宽 `width`、高 `height` 的包围盒正好落在视锥内的最小相机距离。
 * 同时满足竖向与横向约束（横向按画布宽高比换算），取较大者。
 */
export function frameDistance({
  width,
  height,
  fovDeg,
  aspect,
}: {
  width: number;
  height: number;
  /** 透视相机竖向视场角（度） */
  fovDeg: number;
  /** 画布宽高比（w / h） */
  aspect: number;
}): number {
  const halfTan = Math.tan((fovDeg * Math.PI) / 360);
  const safeAspect = Math.max(aspect, 0.05);
  const vertical = height / (2 * halfTan * FRAME_FILL_Y);
  const horizontal = width / (2 * halfTan * safeAspect * FRAME_FILL_X);
  return Math.max(vertical, horizontal);
}

/**
 * 旋转轴心（OrbitControls 的 target）：
 * 水平方向取身体中轴（hips / 根节点）的 x/z，避免长后发、尾巴、背包把包围盒中心拽到身后，
 * 导致左右旋转时模型像绕着一根看不见的轴公转；竖向取包围盒中心，保持画面上下居中。
 */
export function orbitPivot(
  bounds: THREE.Box3,
  axis: { x: number; z: number } | null | undefined
): THREE.Vector3 {
  const center = bounds.getCenter(new THREE.Vector3());
  if (!axis || !Number.isFinite(axis.x) || !Number.isFinite(axis.z)) {
    return center;
  }
  return new THREE.Vector3(axis.x, center.y, axis.z);
}

/** 节点自身及所有祖先都可见才算可见（被换装开关隐藏的部件不应撑大取景范围） */
function isVisibleIn(object: THREE.Object3D, root: THREE.Object3D): boolean {
  let node: THREE.Object3D | null = object;
  while (node) {
    if (!node.visible) return false;
    if (node === root) break;
    node = node.parent;
  }
  return true;
}

/**
 * 只统计可见 Mesh 的几何包围盒并变换到世界空间（跳过被隐藏的换装件）。
 * 蒙皮网格用几何体的绑定姿势包围盒，和 rest pose 一致。
 */
export function measureVisibleBounds(root: THREE.Object3D): THREE.Box3 {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3();
  const part = new THREE.Box3();
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry || mesh.layers.mask === 0) return;
    if (!isVisibleIn(mesh, root)) return;
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    const geometryBox = mesh.geometry.boundingBox;
    if (!geometryBox) return;
    part.copy(geometryBox).applyMatrix4(mesh.matrixWorld);
    box.union(part);
  });
  if (box.isEmpty()) box.setFromObject(root);
  return box;
}
