/**
 * Unity Animator 运行时的 bundle 契约。
 * 与 Unity 侧 `tools/unity-avatar-exporter/AvatarAnimatorExporter.cs` 的序列化一一对应，
 * 改字段必须两边同时改（见 docs/avatar-animator-runtime.md 第 4 节）。
 */

export type ParamType = 'float' | 'int' | 'bool' | 'trigger';

export interface BundleParam {
  name: string;
  type: ParamType;
  default: number;
}

/** 曲线通道：位置 / 四元数旋转 / 缩放 / 表情 / 显隐 / 材质属性 */
export type CurveChannel = 'pos' | 'rot' | 'scale' | 'morph' | 'active' | 'mat';

/** step 用于 m_IsActive；cubic 带 Hermite 切线，只有 pos / scale 会用到 */
export type CurveMode = 'step' | 'linear' | 'cubic';

export interface BundleCurve {
  /** Unity 里相对 Animator 根节点的完整路径，逐段匹配 VRM 节点 */
  path: string;
  ch: CurveChannel;
  /** blendShape 名或材质属性名 */
  target?: string;
  mode: CurveMode;
  /** 关键帧时间；`v` 按通道元数展开（rot 为 4、pos/scale 为 3） */
  t: number[];
  v: number[];
  i?: number[];
  o?: number[];
}

export interface BundleClip {
  name: string;
  duration: number;
  loop: boolean;
  curves: BundleCurve[];
}

export interface TreeChild {
  threshold: number;
  pos: [number, number];
  speed: number;
  motion: Motion | null;
}

/** 与 UnityEditor.Animations.BlendTreeType 的枚举名一致，导出器直接写 ToString() */
export type BlendTreeType =
  | 'Simple1D'
  | 'SimpleDirectional2D'
  | 'FreeformDirectional2D'
  | 'FreeformCartesian2D'
  | 'Direct';

export interface BlendTreeMotion {
  kind: 'tree';
  blendType: BlendTreeType;
  param: string;
  paramY?: string;
  children: TreeChild[];
}

export interface ClipMotion {
  kind: 'clip';
  clip: string;
}

export type Motion = ClipMotion | BlendTreeMotion;

export interface TransitionCondition {
  param: string;
  mode: 'if' | 'ifNot' | 'greater' | 'less' | 'equals' | 'notEqual' | string;
  threshold: number;
}

export interface BundleTransition {
  /** 目标 state；exit 转移为空串 */
  to: string;
  /** 目标是子状态机：进入该机器走它的入口转移，而不是直接跳默认 state */
  toMachine?: string;
  duration: number;
  hasExitTime: boolean;
  exitTime: number;
  /** isExit：退出当前子状态机，真正的目标由机器的 exits 决定 */
  exit?: boolean;
  conditions: TransitionCondition[];
}

/** 子状态机：入口转移（按参数挑初始 state）、本机 anyState、以及从本机出发的转移 */
export interface BundleMachine {
  name: string;
  parent?: string;
  default?: string;
  entries: BundleTransition[];
  anyState: BundleTransition[];
  exits: BundleTransition[];
}

export type BundleBehaviour =
  | {
      kind: 'setParams';
      on: 'enter';
      params: {
        name: string;
        op: string;
        value: number;
        /** op = copy 的来源参数 */
        source?: string;
        /** op = random 的取值区间 */
        min?: number;
        max?: number;
      }[];
    }
  | {
      /** 控制器内某一层的权重（VRCAnimatorLayerControl） */
      kind: 'setLayerWeight';
      on: 'enter';
      playable: string;
      layer: number;
      weight: number;
      duration: number;
    }
  | {
      /** 整个播放层（Action / FX / Gesture / Additive）的权重（VRCPlayableLayerControl） */
      kind: 'setPlayableWeight';
      on: 'enter';
      playable: string;
      weight: number;
      duration: number;
    }
  | { kind: 'noop'; type: string };

export interface BundleState {
  name: string;
  /** 所属子状态机 id */
  machine: string;
  speed: number;
  mirror: boolean;
  writeDefaults: boolean;
  speedParam?: string;
  motion: Motion | null;
  behaviours: BundleBehaviour[];
  transitions: BundleTransition[];
}

export interface LayerMask {
  /** AvatarMaskBodyPart 名（Debug 用） */
  humanoid: string[];
  /** humanoid 部分展开后的骨骼路径（导出器用 Animator.GetBoneTransform 解析） */
  bones: string[];
  /** 勾选的 transform 路径（含空串＝根节点） */
  paths: string[];
}

export interface BundleLayer {
  index: number;
  name: string;
  weight: number;
  /**
   * 层混合模式（`AnimatorLayerBlendingMode`）。
   * 是**层级**属性而不是播放层属性：`khr_Additive` 的 Base Layer 是 override，
   * 只有 `Idle` 层是 additive。
   */
  blend: 'override' | 'additive';
  mask: LayerMask | null;
  entry: string;
  /** 根子状态机 id（= 层名） */
  root: string;
  /** 子状态机表；根机器是 `root`，其余键形如 `层名/子机名` */
  machines: Record<string, BundleMachine>;
  states: Record<string, BundleState>;
}

export interface BundlePlayable {
  id: string;
  name: string;
  weight: number;
  blend: 'override' | 'additive';
  layers: BundleLayer[];
}

/**
 * VRChat 约束种类。`aim` / `scale` 已导出但运行时尚未求值（本工程只有 2 条
 * 「瞄准自己子骨」的 aim，等于空操作），会记进 `constraints().unsupported`。
 */
export type ConstraintKind =
  | 'parent'
  | 'position'
  | 'rotation'
  | 'scale'
  | 'aim';

export interface ConstraintSource {
  /** 源节点路径（相对 Animator 根） */
  path: string;
  weight: number;
  /** 目标在**源物体局部空间**里的位置（已换算到 VRM 坐标系） */
  pos: [number, number, number];
  /** 同上，四元数 */
  rot: [number, number, number, number];
}

/**
 * 一条 VRChat 约束。书被「拿在手里」全靠 `Book_center` 上那条 parent → `Hand.R`：
 * AFK 动画只开书根的显隐、从不写它的位移。约束在动画之后求值（= Unity 的 LateUpdate）。
 */
export interface BundleConstraint {
  target: string;
  kind: ConstraintKind;
  /** IsActive；false 直接跳过 */
  active: boolean;
  /** GlobalWeight，乘在每个源上 */
  weight: number;
  affectsPos?: [boolean, boolean, boolean];
  affectsRot?: [boolean, boolean, boolean];
  sources: ConstraintSource[];
  /** aim 专用（世界空间方向，已换算） */
  aimAxis?: [number, number, number];
  upAxis?: [number, number, number];
}

export interface BundleStats {
  layers: number;
  states: number;
  transitions: number;
  clips: number;
  curves: number;
  unsupportedCurves: number;
  ignoredBehaviours: number;
  humanoidClips: number;
  mirroredStates: number;
  /** VRCAnimatorLayerControl 数量 */
  layerControls?: number;
  /** VRCPlayableLayerControl 数量 */
  playableControls?: number;
  /** VRChat 约束数量（Parent / Position / Rotation / Scale / Aim） */
  constraints?: number;
  constraintSources?: number;
  unsupportedConstraints?: number;
  unsupportedTop?: { name: string; count: number }[];
}

export interface AvatarBundle {
  version: number;
  avatar: {
    name: string;
    vrm: string;
    rotationY: number;
    /** 人形骨骼名 → 节点路径（相对 Animator 根）；用于把「人形」和「道具」分开 */
    humanoid?: Record<string, string>;
  };
  params: BundleParam[];
  playables: BundlePlayable[];
  defaults: { active: Record<string, boolean> };
  /** v7：VRChat 约束（动画写完之后求值） */
  constraints?: BundleConstraint[];
  clips: Record<string, BundleClip>;
  stats: BundleStats;
}

/** 当前支持的契约版本；导出器与运行时版本不一致时直接报错，不做静默兼容 */
export const BUNDLE_VERSION = 7;

/** 通道的数值元数 */
export function channelArity(channel: CurveChannel): number {
  switch (channel) {
    case 'rot':
      return 4;
    case 'pos':
    case 'scale':
      return 3;
    case 'mat':
      // 材质颜色是四元组，标量属性（_Cutoff 之类）由 v 的长度自行判断
      return 4;
    default:
      return 1;
  }
}
