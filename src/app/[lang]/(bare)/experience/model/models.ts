/** 预览器可展示的模型列表，地址写死在 R2 上 */
export interface ViewerModel {
  id: string;
  name: string;
  url: string;
  /** 个别导出器面向 +Z，需要单独调整；默认按 VRM 的 -Z 处理 */
  rotationY?: number;
}

export const VIEWER_MODELS: ViewerModel[] = [
  {
    id: 'kaguya',
    name: 'Kaguya',
    url: 'https://static.mahirofox.com/uploads/model/kaguya/kaguya.glb',
  },
  {
    id: 'eku',
    name: 'Eku',
    url: 'https://static.mahirofox.com/uploads/model/eku/eku.glb',
  },
];
