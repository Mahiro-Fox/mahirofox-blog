/**
 * 极光页的可调参数与预设。
 *
 * 色相偏移（hue）就是教程里的 uHueOffset：三个分量分别偏移 R/G/B 通道的
 * 正弦相位，拖动它们可以得到绿、粉、蓝等不同极光配色。
 */
export type AuroraPresetId = 'classic' | 'rose' | 'glacier' | 'ember';

export interface AuroraPreset {
  /** 色相偏移向量，对应 uHueOffset */
  hue: [number, number, number];
  /** 输出亮度，对应 uExposure */
  brightness: number;
  /** 时间流速 */
  speed: number;
}

export interface AuroraParams extends AuroraPreset {
  /** 光线步进采样次数 */
  steps: number;
  /** 噪声迭代次数 */
  iterations: number;
  /** 色相随时间缓慢流动 */
  hueFlow: boolean;
  /** 无操作时视角缓慢自转 */
  autoDrift: boolean;
  /** 暂停时间推进（仍可拖拽视角） */
  paused: boolean;
  /** 1.5 倍像素比渲染 */
  highResolution: boolean;
  /** 60fps 渲染（默认 30fps 省 GPU） */
  highFrameRate: boolean;
}

/** 拖拽视角的共享状态：拖拽层写入，渲染循环读取 */
export interface AuroraViewState {
  yaw: number;
  pitch: number;
  targetYaw: number;
  targetPitch: number;
  dragging: boolean;
}

export const AURORA_PRESETS: Record<AuroraPresetId, AuroraPreset> = {
  classic: { hue: [2.15, -0.5, 1.8], brightness: 1.8, speed: 3 },
  rose: { hue: [-0.6, 1.0, -0.6], brightness: 1.6, speed: 2.4 },
  glacier: { hue: [2.6, 2.4, -0.5], brightness: 1.7, speed: 2.8 },
  ember: { hue: [0.4, 1.0, 2.6], brightness: 1.5, speed: 2.2 },
};

export const AURORA_PRESET_IDS: AuroraPresetId[] = [
  'classic',
  'rose',
  'glacier',
  'ember',
];

/** 默认档位按集成显卡设定：20 步 / 3 次迭代 / 30fps / 1x 像素比 */
export const AURORA_DEFAULTS: AuroraParams = {
  ...AURORA_PRESETS.classic,
  steps: 20,
  iterations: 3,
  hueFlow: false,
  autoDrift: true,
  paused: false,
  highResolution: false,
  highFrameRate: false,
};

/** 面板文案，由服务端按语言注入 */
export interface AuroraLabels {
  open: string;
  title: string;
  description: string;
  preset: string;
  presetHint: string;
  appearance: string;
  parameters: string;
  performance: string;
  presets: Record<AuroraPresetId, string>;
  hueX: string;
  hueY: string;
  hueZ: string;
  brightness: string;
  speed: string;
  steps: string;
  iterations: string;
  hueFlow: string;
  autoDrift: string;
  paused: string;
  highResolution: string;
  highFrameRate: string;
  reset: string;
}
