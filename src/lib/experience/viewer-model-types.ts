/**
 * 3D 预览器模型类型：与 Go 后端 viewer_models 表的 JSON 结构保持一致。
 * 前台预览器与后台管理页共用，避免两份定义漂移。
 */

/** 可显示/隐藏的部件，nodes 是该部件包含的网格节点名 */
export interface ViewerPart {
  id: string;
  nodes: string[];
  /** 默认是否显示，为 false 时加载模型就隐藏；不配置视为显示 */
  defaultShow?: boolean;
}

/** 可切换的动画条目，name 用于界面按钮 */
export interface ViewerAnimation {
  name: string;
  url: string;
  /**
   * 该动画生效时的表情权重（VRM expression 名 → 0~1）。
   * VRMA 导出器只接受纯 humanoid clip，脸部 blendshape 走这条配置直接驱动。
   */
  expressions?: Record<string, number>;
  /**
   * 原动画还转动了头发等非 humanoid 骨骼时，在这里补上其 Unity 局部欧拉角
   * （localEulerAngles，单位度），加载后逐帧覆盖到同名骨骼。
   */
  boneRotations?: Record<string, [number, number, number]>;
}

/** 前台预览器可展示的模型 */
export interface ViewerModel {
  /** 对外 id，对应数据库 slug */
  id: string;
  name: string;
  url: string;
  /** Unity Animator Bundle 的 JSON 地址，与 VRM 地址一起使用 */
  bundleUrl?: string;
  /** 个别导出器面向 +Z，需要单独调整；VRM 不配置时按 metaVersion 自动判断 */
  rotationY?: number;
  /** VRM 动画列表，界面可切换；仅 VRM 模型生效 */
  animations?: ViewerAnimation[];
  /**
   * 取景与旋转圆心的参考节点名（大小写不敏感，先精确匹配再退回子串）。
   * 人形模型一般填骨骼 `Hips`。
   */
  pivotNode?: string;
  /**
   * 可拖拽的弹簧骨链根名前缀，如 `['Tail', 'Ear']` 会匹配所有尾巴和耳朵。
   */
  interactiveChains?: string[];
  /** 表情预设 JSON 地址（CDN），与 expressionPresetsPrefix 二选一 */
  expressionPresetsUrl?: string;
  /** R2 上存放 .anim 的目录前缀，加载模型时现场解析成预设 */
  expressionPresetsPrefix?: string;
  /** 可显示/隐藏的部件，面板上直接显示 nodes 里的节点名 */
  parts?: ViewerPart[];
  /** 预设文件变更计数，用于让 SWR 缓存失效 */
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
  bundleUrl?: string;
  thumbnailUrl?: string;
  /** 传 null 表示清空（更新接口） */
  rotationY?: number | null;
  pivotNode?: string;
  interactiveChains?: string[];
  parts?: ViewerPart[];
  animations?: ViewerAnimation[];
  expressionPresetsUrl?: string;
  expressionPresetsPrefix?: string;
  enabled?: boolean;
  sortOrder?: number;
}

/** 更新模型的入参（只传需要改的字段） */
export type ViewerModelUpdate = Partial<Omit<ViewerModelInput, 'slug'>>;

/** Animator Bundle 上传的最大体积（bundle 约 2–6MB） */
export const MAX_VIEWER_BUNDLE_SIZE = 8 * 1024 * 1024;
