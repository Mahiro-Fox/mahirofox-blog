/**
 * 3D 预览器模型类型：与 Go 后端 viewer_models 表的 JSON 结构保持一致。
 * 前台预览器与后台管理页共用，避免两份定义漂移。
 */

/** 前台预览器可展示的模型 */
export interface ViewerModel {
  /** 对外 id，对应数据库 slug */
  id: string;
  name: string;
  /** VRM 模型地址 */
  url: string;
  /** Unity Animator Bundle 的 JSON 地址 */
  bundleUrl: string;
  thumbnailUrl?: string;
  /** 资源版本，用于远程资源 URL 的缓存刷新 */
  assetsVersion?: number;
}

/** 后台管理页使用的模型（含管理字段） */
export interface ViewerModelAdmin extends ViewerModel {
  thumbnailUrl?: string;
  enabled: boolean;
  sortOrder: number;
  assetsVersion: number;
  createdAt: string;
  updatedAt: string;
}

/** 创建模型的入参 */
export interface ViewerModelInput {
  slug: string;
  name: string;
  url: string;
  bundleUrl: string;
  thumbnailUrl?: string;
  enabled?: boolean;
  sortOrder?: number;
  /** 非负整数，缺省为 0 */
  assetsVersion?: number;
}

/** 更新模型的入参（只传需要改的字段） */
export type ViewerModelUpdate = Partial<Omit<ViewerModelInput, 'slug'>>;

/** Animator Bundle 上传的最大体积（bundle 约 2–6MB） */
export const MAX_VIEWER_BUNDLE_SIZE = 8 * 1024 * 1024;
