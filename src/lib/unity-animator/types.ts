/**
 * Unity Animator 运行时的 bundle 契约。
 * 与 Unity 侧 `tools/unity-avatar-exporter/` 的序列化一一对应，
 * 改字段必须两边同时改（见 docs/avatar-animator-runtime.md 第 4 节）。
 */

export type ParamType = 'float' | 'int' | 'bool' | 'trigger';

export interface BundleParam {
  name: string;
  type: ParamType;
  default: number;
}

/** v11 的 param 写入 Animator 浮点参数，不绑定场景节点。 */
export type CurveChannel =
  | 'pos'
  | 'rot'
  | 'scale'
  | 'morph'
  | 'active'
  | 'renderer'
  | 'materialSlot'
  | 'mat'
  | 'param';

/** 开关与材质没有加法增量，采样、写回和跨层合成必须使用同一规则。 */
export function supportsAdditive(ch: CurveChannel): boolean {
  return (
    ch !== 'active' &&
    ch !== 'renderer' &&
    ch !== 'mat' &&
    ch !== 'materialSlot'
  );
}

/** step 用于对象和渲染器开关；cubic 带 Hermite 切线，只有 pos / scale 会用到 */
export type CurveMode = 'step' | 'linear' | 'cubic';

export interface BundleCurve {
  /** Unity 里相对 Animator 根节点的完整路径，逐段匹配 VRM 节点 */
  path: string;
  ch: CurveChannel;
  /** blendShape 名、材质属性名、十进制材质槽号或 Animator 参数名 */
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
  /** 仅供诊断，未进入运行时采样。 */
  unsupported?: {
    path: string;
    component: string;
    property: string;
    objectReference: boolean;
  }[];
}

export interface TreeChild {
  threshold: number;
  pos: [number, number];
  speed: number;
  /** v10：周期偏移、子动作镜像及 Direct 树的权重参数 */
  cycleOffset?: number;
  mirror?: boolean;
  directBlendParameter?: string;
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
  /** v11：Direct 树可选择在当前节点内归一化，旧包保持独立权重。 */
  normalizeBlendValues?: boolean;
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

export const INTERRUPTION_SOURCES = [
  'None',
  'Source',
  'Destination',
  'SourceThenDestination',
  'DestinationThenSource',
] as const;

export interface BundleTransition {
  /** 目标 state；exit 转移为空串 */
  to: string;
  /** 目标是子状态机：进入该机器走它的入口转移，而不是直接跳默认 state */
  toMachine?: string;
  duration: number;
  /** v10：true 为秒，false 为源状态时长的比例。offset 是目标状态的归一化起点。 */
  hasFixedDuration?: boolean;
  offset?: number;
  interruptionSource?: (typeof INTERRUPTION_SOURCES)[number];
  orderedInterruption?: boolean;
  canTransitionToSelf?: boolean;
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
  mirrorParam?: string;
  cycleOffset?: number;
  cycleOffsetParam?: string;
  writeDefaults: boolean;
  speedParam?: string;
  /**
   * Unity 的 Motion Time 参数（`AnimatorState.timeParameterActive`）。
   *
   * 存在时 state 的播放时间不再由 delta 推进，而是 `参数值（0–1）× clip 时长`——
   * 这是「用滑杆连续驱动一条动画」的标准写法：eku 的 `Breast` / `Thigh` 各只有
   * 一个 33 ms 的 blendshape clip（小→大），靠 `BreastSize` / `Thigh` 参数扫过去；
   * 手势层里 `Fist`/`Peace`… 也全靠 `GestureLeft/RightWeight` 定住姿势中间态。
   */
  timeParam?: string;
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
  /** Raw 合并时同一播放层可有多个源控制器。 */
  controller?: string;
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
  /** 位置约束共用的偏移与静止位置，均在目标父空间 */
  positionOffset?: ConstraintSource['pos'];
  positionAtRest?: ConstraintSource['pos'];
  /** 旋转约束共用的源偏移与目标局部静止姿势，旧包缺省 */
  rotationOffset?: ConstraintSource['rot'];
  rotationAtRest?: ConstraintSource['rot'];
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
  parameterCurves?: number;
  directTrees?: number;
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

/**
 * VRChat 的口型同步配置（`VRCAvatarDescriptor.lipSync` + `VisemeBlendShapes`）。
 *
 * 它**不走 Animator**：客户端在动画求值完之后直接写这 15 个 blendshape，
 * 所以 `Viseme` 参数在控制器里只用来切 `LipSyncController` 这类「交还口型控制权」的层。
 * 网页端要自己补这一步，否则调 `Viseme` 永远没有口型（见 docs §6.8）。
 */
export interface BundleLipSync {
  /** `VisemeBlendShape` / `JawBone` / `None`（Unity 枚举名） */
  mode: string;
  /** 15 个 viseme 对应的 blendshape 名，顺序即 Viseme 参数值（0 = sil / 静音） */
  visemes: string[];
}

/**
 * v9：VRChat 功能轮盘（Expressions Menu）。
 *
 * 菜单是作者在 Unity 里画的「设计图」：一页最多 8 个格子，格子要么换页、要么写参数。
 * 导出器把它压成「页面表 + 控件表」，运行时只负责画成 8 扇区环形菜单并写参数，
 * 不需要理解任何模型私有语义。图标按约定不导出（页面用文字 + emoji）。
 */
export type MenuControlType =
  | 'Button'
  | 'Toggle'
  | 'SubMenu'
  | 'TwoAxisPuppet'
  | 'FourAxisPuppet'
  | 'RadialPuppet';

export interface MenuControl {
  /** 格子上显示的文字（作者写的，不翻译） */
  name: string;
  type: MenuControlType;
  /** 按钮、开关或子菜单与 Puppet 的临时主参数 */
  param?: string;
  /** 控件激活时写入的值，开关再点一次回 0 */
  value?: number;
  /** 子菜单指向的页 id */
  page?: string;
  /** 径向滑杆 / 摇杆真正写的参数（1 个，或 2 / 4 个） */
  subParams?: string[];
}

export interface MenuPage {
  id: string;
  name: string;
  controls: MenuControl[];
}

/** 菜单自己声明的参数（不一定出现在动画控制器里，例如 `Skill`） */
export interface MenuParam {
  name: string;
  type: ParamType;
  default: number;
  saved?: boolean;
  synced?: boolean;
}

export interface BundleMenu {
  /** 根页 id（导出器固定 `m0`） */
  root: string;
  pages: MenuPage[];
  params: MenuParam[];
}

export const BUILD_METRICS = [
  'components',
  'layers',
  'parameters',
  'pages',
  'controls',
  'expressions',
] as const;
export type BuildCounts = Record<(typeof BUILD_METRICS)[number], number>;

export interface AvatarBundle {
  /** v14：交互区域和实际导出的 VRM 弹簧链。 */
  interactions?: import('./interactions').BundleInteractions;
  /** v13：数组下标是材质资源 ID，-1 表示 Unity 空引用。 */
  materials?: string[];
  build?: { mode: 'Raw' | 'NDMF'; before: BuildCounts; after: BuildCounts };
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
  defaults: {
    active: Record<string, boolean>;
    /** v12 网格渲染器路径及其独立的 enabled 值，包含未挂动画的渲染器。 */
    renderer?: Record<string, boolean>;
    materialSlots?: Record<string, number[]>;
    /** 渲染器路径 → BlendShape 名 → 权重，Unity 的 100 对应 1。 */
    morph?: Record<string, Record<string, number>>;
  };
  /** v7：VRChat 约束（动画写完之后求值） */
  constraints?: BundleConstraint[];
  /** v8：口型同步配置（Viseme 参数 → blendshape） */
  lipsync?: BundleLipSync;
  /** v9：功能轮盘；`null` = 这个模型没配菜单 */
  menu?: BundleMenu | null;
  /** 没有轮盘资产时，单独保留最终 Expression Parameters。 */
  expressionParams?: MenuParam[];
  clips: Record<string, BundleClip>;
  stats: BundleStats;
}

/** 当前支持的契约版本；导出器与运行时版本不一致时直接报错，不做静默兼容 */
export const BUNDLE_VERSION = 14;

/** 能接受的最老版本（v6 起曲线坐标系与 VRM 对齐）；更老的语义没对齐，直接拒绝 */
export const MIN_BUNDLE_VERSION = 6;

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
