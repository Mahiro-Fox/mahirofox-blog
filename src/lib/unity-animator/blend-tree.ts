/**
 * BlendTree 子节点权重。
 *
 * 只对本项目真实出现的类型做到「可解释」，其余走同一条兜底路径并在 stats 里计数：
 * - `Simple1D`（BLUSH_TOTAL / PALE_TOTAL）：按 `threshold` 找相邻两段线性插值，端点外直接取端值。
 * - `FreeformDirectional2D`（locomotion 8 向、eye control 4 向）：先把子节点按方向分扇区，
 *   同一扇区里按模长做 1D 插值（走/跑同向时靠这个区分速度），再按角度在相邻两扇区间插值；
 *   存在原点子节点时，按 `1 - r/rRef` 向原点过渡（eye control 的 (0,0) 就是「看正前方」）。
 * - `SimpleDirectional2D` / `FreeformCartesian2D` / `Direct`：没有实测样本，统一退化为方向算法，
 *   由调用方计入 `ignored`，避免「看着对但没人验过」的数悄悄上线。
 *
 * 子节点可以嵌套 tree，导出器已拍平成本层 clip；这里只处理 clip 子节点，嵌套树按未支持计数。
 */

import type { BlendTreeMotion, TreeChild } from './types';

export interface TreeSample {
  /** bundle.clips 的键 */
  clip: string;
  /** 已归一到 1 的权重 */
  weight: number;
  /** 子节点播放速率（Unity 的 child.timeScale） */
  speed: number;
}

export interface TreeSampleResult {
  samples: TreeSample[];
  /** 走了兜底算法的 blendType，供调用方计数 */
  fallback?: string;
}

const EPS = 1e-5;

/** 1D：按 threshold 求相邻两段 */
function weights1D(children: TreeChild[], param: number, out: number[]) {
  const order = children.map((child, index) => ({
    index,
    threshold: child.threshold,
  }));
  order.sort((a, b) => a.threshold - b.threshold);

  const first = order[0];
  const last = order[order.length - 1];
  if (param <= first.threshold) {
    out[first.index] = 1;
    return;
  }
  if (param >= last.threshold) {
    out[last.index] = 1;
    return;
  }

  for (let i = 0; i < order.length - 1; i++) {
    const low = order[i];
    const high = order[i + 1];
    if (param < low.threshold || param > high.threshold) continue;
    const span = high.threshold - low.threshold;
    // threshold 重合时 Unity 取后者；span 为 0 直接归后者
    const t = span <= EPS ? 1 : (param - low.threshold) / span;
    out[low.index] = 1 - t;
    out[high.index] = t;
    return;
  }
}

interface Ray {
  index: number;
  radius: number;
}

/** 同一条射线上按模长 1D 插值（子节点已按 radius 升序） */
function weightsAlongRay(
  ray: Ray[],
  radius: number,
  scale: number,
  out: number[]
) {
  if (ray.length === 0) return;
  if (ray.length === 1 || radius <= ray[0].radius) {
    out[ray[0].index] += scale;
    return;
  }
  const last = ray[ray.length - 1];
  if (radius >= last.radius) {
    out[last.index] += scale;
    return;
  }
  for (let i = 0; i < ray.length - 1; i++) {
    const low = ray[i];
    const high = ray[i + 1];
    if (radius < low.radius || radius > high.radius) continue;
    const span = high.radius - low.radius;
    const t = span <= EPS ? 1 : (radius - low.radius) / span;
    out[low.index] += scale * (1 - t);
    out[high.index] += scale * t;
    return;
  }
}

function weightsDirectional(
  children: TreeChild[],
  x: number,
  y: number,
  out: number[]
) {
  const center: Ray[] = [];
  const rays = new Map<string, { angle: number; items: Ray[] }>();

  children.forEach((child, index) => {
    const [cx, cy] = child.pos;
    const radius = Math.hypot(cx, cy);
    if (radius < 1e-4) {
      center.push({ index, radius: 0 });
      return;
    }
    // 角度量化到 1e-4 rad：同一方向的子节点（走/跑同向）落到同一条射线
    const key = Math.atan2(cy, cx).toFixed(4);
    const bucket = rays.get(key) ?? { angle: Math.atan2(cy, cx), items: [] };
    bucket.items.push({ index, radius });
    rays.set(key, bucket);
  });

  const sorted = [...rays.values()].sort((a, b) => a.angle - b.angle);
  for (const bucket of sorted) bucket.items.sort((a, b) => a.radius - b.radius);

  const radius = Math.hypot(x, y);

  if (sorted.length === 0) {
    // 全部子节点都在原点：只能取第一个
    if (center.length > 0) out[center[0].index] = 1;
    return;
  }

  if (radius < EPS) {
    if (center.length > 0) out[center[0].index] = 1;
    else
      for (const item of sorted[0].items)
        out[item.index] += 1 / sorted[0].items.length;
    return;
  }

  // 角度落在哪两个扇区之间（首尾成环）
  const angle = Math.atan2(y, x);
  let low = sorted[sorted.length - 1];
  let high = sorted[0];
  let t = 0;
  if (sorted.length === 1) {
    low = high = sorted[0];
  } else {
    let found = false;
    for (let i = 0; i < sorted.length; i++) {
      const a = sorted[i];
      const b = sorted[(i + 1) % sorted.length];
      const start = a.angle;
      let end = b.angle;
      if (end <= start) end += Math.PI * 2;
      let probe = angle;
      if (probe < start) probe += Math.PI * 2;
      if (probe >= start && probe <= end) {
        low = a;
        high = b;
        t = end - start <= EPS ? 0 : (probe - start) / (end - start);
        found = true;
        break;
      }
    }
    if (!found) {
      // 浮点边界：退到最近的扇区
      low = high = sorted.reduce((best, item) =>
        Math.abs(item.angle - angle) < Math.abs(best.angle - angle)
          ? item
          : best
      );
    }
  }

  // 原点子节点：按「当前半径 / 最近扇区半径」线性淡出
  const refRadius = Math.min(low.items[0].radius, high.items[0].radius);
  const centerWeight =
    center.length > 0
      ? Math.max(0, Math.min(1, 1 - radius / Math.max(refRadius, EPS)))
      : 0;
  if (centerWeight > 0) out[center[0].index] += centerWeight;

  const rest = 1 - centerWeight;
  const lowWeight = low === high ? rest : rest * (1 - t);
  const highWeight = low === high ? 0 : rest * t;

  weightsAlongRay(low.items, radius, lowWeight, out);
  if (high !== low) weightsAlongRay(high.items, radius, highWeight, out);
}

function collectTree(
  tree: BlendTreeMotion,
  param: (name: string) => number,
  out: TreeSample[],
  state: { fallback?: string }
) {
  const weights = new Array<number>(tree.children.length).fill(0);

  if (tree.blendType === 'Simple1D') {
    weights1D(tree.children, param(tree.param), weights);
  } else if (tree.blendType === 'FreeformDirectional2D') {
    weightsDirectional(
      tree.children,
      param(tree.param),
      param(tree.paramY ?? tree.param),
      weights
    );
  } else {
    // 没有实测样本的类型：方向算法兜底，但记下来
    state.fallback = tree.blendType;
    weightsDirectional(
      tree.children,
      param(tree.param),
      param(tree.paramY ?? tree.param),
      weights
    );
  }

  tree.children.forEach((child, index) => {
    const weight = weights[index];
    if (weight <= EPS) return;
    const motion = child.motion;
    if (!motion) return;
    if (motion.kind === 'clip') {
      out.push({ clip: motion.clip, weight, speed: child.speed || 1 });
      return;
    }
    // 嵌套树：导出器当前不产出，真遇到就按未支持处理，不做静默近似
    state.fallback = state.fallback ?? 'nested';
  });
}

/** 采样一棵树，返回归一化后的子 clip 权重 */
export function sampleTree(
  tree: BlendTreeMotion,
  param: (name: string) => number
): TreeSampleResult {
  const samples: TreeSample[] = [];
  const state: { fallback?: string } = {};
  collectTree(tree, param, samples, state);

  const total = samples.reduce((sum, sample) => sum + sample.weight, 0);
  if (total > EPS && Math.abs(total - 1) > 1e-4) {
    for (const sample of samples) sample.weight /= total;
  }

  return { samples, fallback: state.fallback };
}
