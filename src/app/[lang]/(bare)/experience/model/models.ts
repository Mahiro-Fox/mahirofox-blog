/** 可切换的动画条目，name 用于界面按钮 */
export interface ViewerAnimation {
  name: string;
  url: string;
  /**
   * 该动画生效时的表情权重（VRM expression 名 → 0~1），如 `{ blink: 1 }` 让角色闭眼。
   * Mochiya 的 VRMA 导出器只接受纯 humanoid clip，脸部 blendshape 走这条配置直接驱动。
   */
  expressions?: Record<string, number>;
}

/** 预览器可展示的模型列表，地址写死在配置里（R2 或 public） */
export interface ViewerModel {
  id: string;
  name: string;
  url: string;
  /** 个别导出器面向 +Z，需要单独调整；VRM 不配置时按 metaVersion 自动判断 */
  rotationY?: number;
  /** VRM 动画列表，界面可切换；仅 VRM 模型生效 */
  animations?: ViewerAnimation[];
  /**
   * 取景与旋转圆心的参考节点名（大小写不敏感，先精确匹配再退回子串）。
   * 人形模型一般填骨骼 `Hips`：尾巴、场景道具再远也不会带偏圆心，也不用按名字逐个排除。
   */
  pivotNode?: string;
}

export const VIEWER_MODELS: ViewerModel[] = [
  // {
  //   id: 'kaguya',
  //   name: 'Kaguya',
  //   url: 'https://static.mahirofox.com/uploads/model/kaguya/kaguya-ktx2.glb',
  //   // 尾巴伸到身体后方很远，用 Hips 骨骼定位圆心就不会被带偏
  //   pivotNode: 'Hips',
  // },
  {
    id: 'eku',
    name: 'Eku',
    url: 'https://static.mahirofox.com/uploads/model/eku/eku.vrm',
    // 本地导出的 VRMA；脸部 FX 用 expressions 驱动，VRMA 导出器不支持 blendshape
    animations: [
      // 睡觉姿势需要闭眼，blink 是 Eku.vrm 自带的 preset
      {
        name: 'AFK',
        url: 'https://static.mahirofox.com/uploads/model/eku/AFK_Action_Loop_VRSuya.vrma',
        expressions: { blink: 1 },
      },
      {
        name: 'Crouching',
        url: 'https://static.mahirofox.com/uploads/model/eku/Crouching.vrma',
      },
      {
        name: 'Prone',
        url: 'https://static.mahirofox.com/uploads/model/eku/prone.vrma',
      },
      {
        name: 'Standing',
        url: 'https://static.mahirofox.com/uploads/model/eku/Standing.vrma',
      },
    ],
    pivotNode: 'Hips',
  },
];
