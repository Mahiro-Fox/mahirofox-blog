/** 递归计算叶子权重，保留同一 clip 在不同分支上的独立速度和相位。 */

import type { BlendTreeMotion, TreeChild } from './types';

export interface TreeSample {
  /** bundle.clips 的键 */
  clip: string;
  /** 沿路径累乘的权重；Direct 子节点可独立控制不同绑定 */
  weight: number;
  /** 子节点播放速率（Unity 的 child.timeScale） */
  speed: number;
  cycleOffset: number;
  mirror: boolean;
}

export interface TreeSampleResult {
  samples: TreeSample[];
  /** 走了兜底算法的 blendType，供调用方计数 */
  fallback?: string;
}

const EPS = 1e-5;

/** 1D：按 threshold 求相邻两段 */
function sortThresholds(children: TreeChild[]) {
  const order = children.map((child, index) => ({
    index,
    threshold: child.threshold,
  }));
  order.sort((a, b) => a.threshold - b.threshold);

  return order;
}
function weights1D(
  order: ReturnType<typeof sortThresholds>,
  param: number,
  out: number[]
) {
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

function groupDirections(children: TreeChild[]) {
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

  return { center, sorted };
}

function weightsDirectional(
  { center, sorted }: ReturnType<typeof groupDirections>,
  x: number,
  y: number,
  out: number[]
) {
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

/** 单方向单动作：在原点和相邻方向构成的三角形内插值，超出边界时投到边上。 */
function weightsSimple(
  children: TreeChild[],
  x: number,
  y: number,
  out: number[]
) {
  let center = -1,
    left = -1,
    right = -1;
  let low = Infinity,
    high = Infinity;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    const [a, b] = child.pos;
    if (Math.hypot(a, b) < EPS) {
      center = i;
      continue;
    }
    const angle = Math.atan2(x * b - y * a, x * a + y * b);
    if (angle <= 0 && -angle < low) {
      left = i;
      low = -angle;
    }
    if (angle >= 0 && angle < high) {
      right = i;
      high = angle;
    }
  }
  if (left !== right && low + high < Math.PI - EPS) {
    const [ax, ay] = children[left].pos;
    const [bx, by] = children[right].pos;
    const det = ax * by - ay * bx;
    out[left] = Math.max(0, (x * by - y * bx) / det);
    out[right] = Math.max(0, (y * ax - x * ay) / det);
  } else {
    const nearest = low < high ? left : right;
    if (nearest >= 0) {
      const [a, b] = children[nearest].pos;
      out[nearest] = Math.max(0, (x * a + y * b) / (a * a + b * b));
    }
  }
  const rest = Math.max(0, 1 - out.reduce((sum, w) => sum + w, 0));
  if (center >= 0) out[center] = rest;
  else for (let i = 0; i < out.length; i++) out[i] += rest / out.length;
}

/** 笛卡尔梯度带：将采样点投影到各对节点连线，取约束最强的一条。 */
function weightsCartesian(
  children: TreeChild[],
  x: number,
  y: number,
  out: number[]
) {
  for (let i = 0; i < children.length; i++) {
    const [ax, ay] = children[i].pos;
    let w = 1;
    for (let j = 0; j < children.length && w > 0; j++) {
      if (i === j) continue;
      const dx = children[j].pos[0] - ax,
        dy = children[j].pos[1] - ay;
      const d = dx * dx + dy * dy;
      if (d > EPS * EPS)
        w = Math.min(w, 1 - ((x - ax) * dx + (y - ay) * dy) / d);
    }
    out[i] = Math.max(0, w);
  }
}

type ReadParam = (name: string) => number;

/** 每个活动时钟独占采样器。阈值、方向分组和叶子相位只编译一次，结果只在下次采样前有效。 */
export function createTreeSampler(tree: BlendTreeMotion) {
  const result: TreeSampleResult = { samples: [] };
  type Visit = (weight: number, param: ReadParam) => void;
  function compileWeights(
    node: BlendTreeMotion,
    weights: number[]
  ): (param: ReadParam) => void {
    const { children, blendType } = node;
    switch (blendType) {
      case 'Direct':
        return (param) => {
          for (let i = 0; i < children.length; i++) {
            const key = children[i].directBlendParameter;
            if (!key) {
              result.fallback ??= 'Direct';
              continue;
            }
            weights[i] = Math.max(0, Math.min(1, param(key)));
          }
        };
      case 'Simple1D': {
        const order = sortThresholds(children);
        return (param) => weights1D(order, param(node.param), weights);
      }
      case 'SimpleDirectional2D':
      case 'FreeformCartesian2D': {
        const evaluate =
          blendType === 'SimpleDirectional2D'
            ? weightsSimple
            : weightsCartesian;
        return (param) =>
          evaluate(
            children,
            param(node.param),
            param(node.paramY ?? node.param),
            weights
          );
      }
      default: {
        const directions = groupDirections(children);
        return (param) => {
          if (blendType !== 'FreeformDirectional2D')
            result.fallback ??= blendType;
          weightsDirectional(
            directions,
            param(node.param),
            param(node.paramY ?? node.param),
            weights
          );
        };
      }
    }
  }
  function compile(
    node: BlendTreeMotion,
    speed: number,
    offset: number,
    mirror: boolean
  ): Visit {
    const { children, blendType } = node;
    const weights = new Array<number>(children.length);
    const evaluate = compileWeights(node, weights);
    const branches = children.map((child): Visit | null => {
      const motion = child.motion;
      if (!motion) return null;
      const childSpeed = speed * child.speed;
      // 倒放子树时，父节点传来的相位也要反向。零速节点锁在自己的偏移处。
      const cycleOffset =
        Math.sign(child.speed) * offset + (child.cycleOffset ?? 0);
      const childMirror = mirror !== !!child.mirror;
      if (motion.kind === 'tree')
        return compile(motion, childSpeed, cycleOffset, childMirror);
      const leaf: TreeSample = {
        clip: motion.clip,
        weight: 0,
        speed: childSpeed,
        cycleOffset,
        mirror: childMirror,
      };
      return (weight) => {
        leaf.weight = weight;
        result.samples.push(leaf);
      };
    });
    return (parentWeight, param) => {
      if (!children.length) return;
      weights.fill(0);
      evaluate(param);
      let total = 1;
      if (blendType !== 'Direct' || node.normalizeBlendValues) {
        total = 0;
        for (let i = 0; i < branches.length; i++)
          if (branches[i]) total += weights[i];
      }
      if (total <= EPS) return;
      for (let i = 0; i < branches.length; i++) {
        const weight = (parentWeight * weights[i]) / total;
        if (weight > 0) branches[i]?.(weight, param);
      }
    };
  }
  const visit = compile(tree, 1, 0, false);
  return (param: ReadParam) => {
    result.samples.length = 0;
    result.fallback = undefined;
    visit(1, param);
    return result;
  };
}

/** 一次性采样保留独立结果，供调试和离线工具使用。 */
export function sampleTree(
  tree: BlendTreeMotion,
  param: ReadParam
): TreeSampleResult {
  return createTreeSampler(tree)(param);
}
