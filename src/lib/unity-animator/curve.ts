/**
 * 曲线采样：复刻 Unity AnimationCurve 的三种插值。
 * - step：`m_IsActive` / `m_Enabled` 这类离散属性，取前一个关键帧的值；
 * - linear：默认，旋转用 nlerp 并归一化；
 * - cubic：Hermite，切线由导出器写入 `i` / `o`，只有位置与缩放会用到。
 */

import type { BundleCurve, CurveChannel } from './types';
import { channelArity } from './types';

/** 按通道推断元数：材质标量属性只有 1 个分量，不能一律按 4 算 */
export function curveArity(curve: BundleCurve): number {
  if (curve.t.length === 0) return 0;
  const inferred = curve.v.length / curve.t.length;
  if (Number.isInteger(inferred) && inferred > 0) return inferred;
  return channelArity(curve.ch);
}

/** 找到 `time` 所在区间的左端点下标；超出范围时钳到首尾 */
function findSegment(times: number[], time: number): number {
  const last = times.length - 1;
  if (time >= times[last]) return last;

  let low = 0;
  let high = last;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (times[mid] <= time) low = mid;
    else high = mid;
  }
  return low;
}

function hermite(
  v0: number,
  v1: number,
  outTangent: number,
  inTangent: number,
  s: number,
  dt: number
): number {
  const s2 = s * s;
  const s3 = s2 * s;
  return (
    (2 * s3 - 3 * s2 + 1) * v0 +
    (s3 - 2 * s2 + s) * dt * outTangent +
    (-2 * s3 + 3 * s2) * v1 +
    (s3 - s2) * dt * inTangent
  );
}

function normalizeQuaternion(out: number[], offset: number) {
  const x = out[offset];
  const y = out[offset + 1];
  const z = out[offset + 2];
  const w = out[offset + 3];
  const len = Math.hypot(x, y, z, w);
  if (len < 1e-6) {
    out[offset] = 0;
    out[offset + 1] = 0;
    out[offset + 2] = 0;
    out[offset + 3] = 1;
    return;
  }
  out[offset] = x / len;
  out[offset + 1] = y / len;
  out[offset + 2] = z / len;
  out[offset + 3] = w / len;
}

/**
 * 采样一条曲线，结果写入 `out`（长度必须等于元数）并返回它。
 * 传 `out` 是为了在每帧上千次采样里避免分配。
 */
export function sampleCurve(
  curve: BundleCurve,
  time: number,
  out: number[],
  arity = curveArity(curve)
): number[] {
  const times = curve.t;

  if (times.length === 0) {
    for (let i = 0; i < out.length; i++) out[i] = 0;
    return out;
  }

  // 曲线可能晚于片段开始，首个关键帧之前保持首值，避免反向外推。
  if (times.length === 1 || time <= times[0]) {
    for (let i = 0; i < arity; i++) out[i] = curve.v[i] ?? 0;
    if (curve.ch === 'rot') normalizeQuaternion(out, 0);
    return out;
  }

  const index = findSegment(times, time);

  // 落在最后一个关键帧之后：保持末值（loop 由调用方按 clip 时长取模）
  if (index >= times.length - 1) {
    const base = (times.length - 1) * arity;
    for (let i = 0; i < arity; i++) out[i] = curve.v[base + i] ?? 0;
    if (curve.ch === 'rot') normalizeQuaternion(out, 0);
    return out;
  }

  const t0 = times[index];
  const t1 = times[index + 1];
  const dt = t1 - t0;
  const s = dt > 1e-9 ? (time - t0) / dt : 0;
  const base0 = index * arity;
  const base1 = base0 + arity;

  if (curve.mode === 'step') {
    for (let i = 0; i < arity; i++) out[i] = curve.v[base0 + i] ?? 0;
    return out;
  }

  if (curve.mode === 'cubic' && curve.i && curve.o) {
    for (let i = 0; i < arity; i++) {
      out[i] = hermite(
        curve.v[base0 + i] ?? 0,
        curve.v[base1 + i] ?? 0,
        curve.o[base0 + i] ?? 0,
        curve.i[base1 + i] ?? 0,
        s,
        dt
      );
    }
    if (curve.ch === 'rot') normalizeQuaternion(out, 0);
    return out;
  }

  // linear：四元数走 nlerp（先按最短弧翻转，避免长路径插值）
  let flip = 1;
  if (curve.ch === 'rot') {
    let dot = 0;
    for (let i = 0; i < arity; i++) {
      dot += (curve.v[base0 + i] ?? 0) * (curve.v[base1 + i] ?? 0);
    }
    if (dot < 0) flip = -1;
  }

  for (let i = 0; i < arity; i++) {
    const a = curve.v[base0 + i] ?? 0;
    const b = (curve.v[base1 + i] ?? 0) * flip;
    out[i] = a + (b - a) * s;
  }

  if (curve.ch === 'rot') normalizeQuaternion(out, 0);
  return out;
}

/** 采样成标量，供 morph / active / 单分量材质使用 */
export function sampleScalar(curve: BundleCurve, time: number): number {
  const out = [0];
  sampleCurve(curve, time, out);
  return out[0];
}

/** 曲线在给定通道下是否改变过数值（用于判断静态姿势，便于跳帧优化） */
export function isStaticCurve(curve: BundleCurve): boolean {
  if (curve.t.length <= 1) return true;
  const arity = curveArity(curve);
  for (let i = arity; i < curve.v.length; i++) {
    if (Math.abs(curve.v[i] - curve.v[i % arity]) > 1e-6) return false;
  }
  return true;
}

export const CHANNEL_ORDER: Record<CurveChannel, number> = {
  active: 0,
  morph: 1,
  mat: 2,
  rot: 3,
  pos: 4,
  scale: 5,
  param: 6,
  renderer: 7,
  materialSlot: 8,
};
