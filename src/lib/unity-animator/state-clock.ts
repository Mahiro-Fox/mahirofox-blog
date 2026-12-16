/**
 * 每个活动状态独占时钟。状态机按累计进度判定出口，只有写入 clip 时才取模。
 * 过渡中的两侧各自推进；本帧树权重同时决定有效时长和采样贡献。
 */
import { createTreeSampler } from './blend-tree';
import type { BundleClip, BundleState } from './types';

interface MotionHost {
  getParam(name: string): number;
  clip(key: string): BundleClip | null;
  onUnsupported?(what: string): void;
}

interface Leaf {
  clip: BundleClip;
  weight: number;
  speed: number;
  cycleOffset: number;
}

export interface StateClock {
  previous: number;
  normalized: number;
  phase: number;
  duration: number;
  looping: boolean;
  controlled: boolean;
  direction: number;
  leaves: Leaf[];
  sampleTree?: ReturnType<typeof createTreeSampler>;
  reported?: string;
}

export function createStateClock(offset = 0): StateClock {
  return {
    previous: 0,
    normalized: offset,
    phase: offset,
    duration: 0,
    looping: false,
    controlled: false,
    direction: 0,
    leaves: [],
  };
}

function resolveMotion(
  clock: StateClock,
  state: BundleState,
  host: MotionHost
) {
  const motion = state.motion;
  if (!motion) return;
  if (motion.kind === 'clip') {
    if (clock.leaves.length) return;
    const clip = host.clip(motion.clip);
    if (!clip) return;
    clock.leaves.push({ clip, weight: 1, speed: 1, cycleOffset: 0 });
    clock.duration = clip.duration;
    clock.looping = clip.loop && clip.duration > 0;
    return;
  }

  clock.sampleTree ??= createTreeSampler(motion);
  const { samples, fallback } = clock.sampleTree((name) => host.getParam(name));
  if (fallback && clock.reported !== fallback) {
    clock.reported = fallback;
    host.onUnsupported?.('tree:' + fallback);
  }
  let count = 0;
  clock.looping = false;
  let duration = 0;
  let weight = 0;
  let frozen = false;
  for (const sample of samples) {
    const clip = host.clip(sample.clip);
    if (!clip) continue;
    const leaf = (clock.leaves[count++] ??= {
      clip,
      weight: 0,
      speed: 0,
      cycleOffset: 0,
    });
    leaf.clip = clip;
    leaf.weight = sample.weight;
    leaf.speed = sample.speed;
    leaf.cycleOffset = sample.cycleOffset;
    if (clip.duration <= 0) continue;
    if (sample.speed === 0) {
      frozen = true;
      continue;
    }
    duration += (sample.weight * clip.duration) / Math.abs(sample.speed);
    weight += sample.weight;
    clock.looping ||= clip.loop;
  }
  clock.leaves.length = count;
  // 静态叶子不拉短运动周期。全为零速时保持相位，区别于零时长的瞬时状态。
  clock.duration = weight > 0 ? duration / weight : frozen ? Infinity : 0;
}

export function advanceClock(
  clock: StateClock,
  state: BundleState,
  host: MotionHost,
  delta: number
) {
  resolveMotion(clock, state, host);
  const speed =
    state.speed * (state.speedParam ? host.getParam(state.speedParam) : 1);
  // 负速入场从尾帧开始；中途改变速率只改变增量，不重新定位。
  if (!clock.direction && speed !== 0) clock.direction = Math.sign(speed);
  clock.controlled = !!state.timeParam;
  if (state.timeParam) {
    clock.normalized = Math.min(1, Math.max(0, host.getParam(state.timeParam)));
  } else if (clock.duration === 0) {
    clock.normalized = 1;
  } else {
    clock.normalized += (delta * speed * clock.direction) / clock.duration;
  }
  const offset = state.cycleOffsetParam
    ? host.getParam(state.cycleOffsetParam)
    : (state.cycleOffset ?? 0);
  clock.phase =
    (!clock.controlled && clock.direction < 0
      ? 1 - clock.normalized
      : clock.normalized) + offset;
}

/** previous 是上一次允许检查转移时的进度，避免淡入期间跨过出口后永远无法退出。 */
export function reachedExit(clock: StateClock, exitTime: number) {
  const end = clock.normalized + 1e-9;
  if (exitTime <= 0) return true;
  if (!clock.looping || clock.controlled) return end >= exitTime;
  const start = clock.previous + 1e-9;
  if (exitTime >= 1) return start < exitTime && end >= exitTime;
  return Math.floor(end - exitTime) > Math.floor(start - exitTime);
}

export function leafTime(clock: StateClock, leaf: Leaf) {
  const { clip, speed, cycleOffset } = leaf;
  if (clip.duration <= 0) return 0;
  const phase =
    (speed < 0 ? 1 - clock.phase : speed === 0 ? 0 : clock.phase) + cycleOffset;
  // 手动时间 1 必须能选中末帧（如完整握拳），倒放入场也从末帧采样。
  if (
    !clip.loop ||
    (phase === 1 && (clock.controlled || clock.normalized === 0))
  )
    return Math.max(0, Math.min(1, phase)) * clip.duration;
  return (phase - Math.floor(phase)) * clip.duration;
}
