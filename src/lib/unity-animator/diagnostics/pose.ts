import { Quaternion, Vector3 } from 'three';
import { z } from 'zod';
import { createAnimatorCore } from '../animator-core';
import { createBinder } from '../binder';
import { createBindingTable } from '../bindings';
import type { NodeIndex } from '../bundle';
import type { AvatarBundle } from '../types';

// 路径相对 Animator 根节点，坐标系在 Unity 采集端已转换。
const transform = z.tuple([
  z.number(),
  z.number(),
  z.number(),
  z.number(),
  z.number(),
  z.number(),
  z.number(),
]);
const params = z.record(z.string(), z.number());
const sample = z.object({
  label: z.string(),
  frames: z.int().positive().max(3600),
  inputs: params,
  layers: z
    .array(
      z.object({
        name: z.string(),
        stateHash: z.int(),
        normalized: z.number(),
        transition: z.boolean(),
        clips: z.array(z.string()),
      })
    )
    .min(1),
  bones: z
    .record(z.string().min(1), transform)
    .refine((b) => Object.keys(b).length > 0),
});

export const poseCapture = z.object({
  version: z.literal(1),
  stage: z.literal('controller'),
  avatar: z.string(),
  unity: z.string(),
  fps: z.int().positive().max(240),
  runs: z
    .array(
      z.object({
        playable: z.enum(['base', 'gesture']),
        defaults: params,
        samples: z.array(sample).min(1),
      })
    )
    .min(1),
});

export type PoseCapture = z.infer<typeof poseCapture>;
export const tolerance = { degrees: 1, millimeters: 1 };

export function comparePose(
  index: NodeIndex,
  bones: z.infer<typeof sample>['bones']
) {
  const missing: string[] = [];
  const ambiguous: string[] = [];
  const invalid: string[] = [];
  const errors: { path: string; degrees: number; millimeters: number }[] = [];
  const rotation = new Quaternion();
  const position = new Vector3();
  let compared = 0;
  let maxDegrees = 0;
  let maxMillimeters = 0;
  for (const [path, values] of Object.entries(bones)) {
    if (index.duplicates.some((d) => path === d || path.startsWith(d + '/'))) {
      ambiguous.push(path);
      continue;
    }
    const node = index.nodes.get(path);
    if (!node) {
      missing.push(path);
      continue;
    }
    position.fromArray(values);
    rotation.fromArray(values, 3);
    const actual = node.quaternion;
    if (rotation.lengthSq() < 1e-12 || actual.lengthSq() < 1e-12) {
      invalid.push(path);
      continue;
    }
    // q 与 -q 表示同一姿势。归一化后再比较，避免序列化精度影响小角度。
    const degrees =
      (rotation.normalize().angleTo(actual.clone().normalize()) * 180) /
      Math.PI;
    const millimeters = position.distanceTo(node.position) * 1000;
    if (!Number.isFinite(degrees + millimeters)) {
      invalid.push(path);
      continue;
    }
    compared++;
    maxDegrees = Math.max(maxDegrees, degrees);
    maxMillimeters = Math.max(maxMillimeters, millimeters);
    if (degrees > tolerance.degrees || millimeters > tolerance.millimeters)
      errors.push({ path, degrees, millimeters });
  }
  errors.sort((a, b) => b.degrees - a.degrees || b.millimeters - a.millimeters);
  return {
    compared,
    maxDegrees,
    maxMillimeters,
    errors,
    missing,
    ambiguous,
    invalid,
  };
}

export function replayCapture(
  bundle: AvatarBundle,
  capture: PoseCapture,
  freshIndex: () => NodeIndex
) {
  if (capture.avatar !== bundle.avatar.name)
    throw new Error('姿势基准与模型名称不匹配');
  return capture.runs.map((run) => {
    const source = bundle.playables.find((p) => p.id === run.playable);
    if (!source) throw new Error('缺少播放层 ' + run.playable);
    // 复用导出数据，独立控制器不安装 VRChat 行为、门控、口型和约束。
    const isolated = { ...bundle, playables: [{ ...source, weight: 1 }] };
    const index = freshIndex();
    const binder = createBinder(index, createBindingTable(isolated));
    const animator = createAnimatorCore(isolated, binder);
    const unknown = new Set<string>();
    function set(values: Record<string, number>) {
      for (const [name, value] of Object.entries(values)) {
        if (!animator.params.typeOf(name)) unknown.add(name);
        animator.setParam(name, value);
      }
    }
    set(run.defaults);
    const expectedPaths = Object.values(bundle.avatar.humanoid ?? {});
    let frame = 0;
    const samples = run.samples.map((point) => {
      set(point.inputs);
      for (let i = 0; i < point.frames; i++)
        animator.update(Math.fround(1 / capture.fps));
      frame += point.frames;
      const snapshot = animator.snapshot();
      return {
        label: point.label,
        frame,
        inputs: point.inputs,
        missingReference: expectedPaths.filter(
          (path) => !Object.hasOwn(point.bones, path)
        ),
        unityLayers: point.layers,
        webLayers: snapshot.layers,
        ...comparePose(index, point.bones),
      };
    });
    return {
      playable: run.playable,
      unknownParams: [...unknown],
      ignored: animator.ignored(),
      samples,
    };
  });
}
