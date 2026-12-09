/** 预览器可展示的模型列表，地址写死在 R2 上 */
export interface ViewerModel {
  id: string;
  name: string;
  url: string;
  /** 个别导出器面向 +Z，需要单独调整；默认按 VRM 的 -Z 处理 */
  rotationY?: number;
  /**
   * 取景与旋转圆心的参考节点名（大小写不敏感，先精确匹配再退回子串）。
   * 人形模型一般填骨骼 `Hips`：尾巴、场景道具再远也不会带偏圆心，也不用按名字逐个排除。
   */
  pivotNode?: string;
}

export const VIEWER_MODELS: ViewerModel[] = [
  {
    id: 'kaguya',
    name: 'Kaguya',
    url: 'https://static.mahirofox.com/uploads/model/kaguya/kaguya-ktx2.glb',
    // 尾巴伸到身体后方很远，用 Hips 骨骼定位圆心就不会被带偏
    pivotNode: 'Hips',
  },
  {
    id: 'eku',
    name: 'Eku',
    url: 'https://static.mahirofox.com/uploads/model/eku/eku-ktx2.glb',
    pivotNode: 'Hips',
  },
];
