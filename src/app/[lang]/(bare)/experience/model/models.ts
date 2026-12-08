/** 预览器可展示的模型列表，地址写死在 R2 上 */
export interface ViewerModel {
  id: string;
  name: string;
  url: string;
  /** 个别导出器面向 +Z，需要单独调整；默认按 VRM 的 -Z 处理 */
  rotationY?: number;
  /**
   * 取景与旋转圆心要排除的部件名（大小写不敏感的子串匹配，命中祖先节点同样生效）。
   * 尾巴、场景道具这类伸出本体很远的部件会把包围盒中心带偏，逐个模型按实际节点名配置。
   */
  excludeNodes?: string[];
}

export const VIEWER_MODELS: ViewerModel[] = [
  {
    id: 'kaguya',
    name: 'Kaguya',
    url: 'https://static.mahirofox.com/uploads/model/kaguya/kaguya-ktx2.glb',
    // 尾巴伸到身体后方很远，不排除的话圆心会被拉偏约 0.3
    excludeNodes: ['tail'],
  },
  {
    id: 'eku',
    name: 'Eku',
    url: 'https://static.mahirofox.com/uploads/model/eku/eku-ktx2.glb',
    excludeNodes: ['tail'],
  },
];
