/**
 * 输出绑定：把采样值写到 three 的骨骼 / morph / visible / 材质。
 *
 * 坐标换算：**这里什么都不做**。bundle v6 起，曲线值在导出器序列化时就已经换算成
 * VRM / glTF 的空间（位移 x 取反、旋转 y/z 取反，见导出器 `CurveRec.Write` 与 docs §6.6），
 * 运行时拿到的就是 three 能直接写的数。早期版本在这里按开关镜像，结果是「腿和躯干对、
 * 手臂折进胸口、翅膀朝上、手指畸形」——因为腿/脊柱的旋转基本只绕 X 轴，取反 y/z 看不出来，
 * 手臂是绕 Z 的，符号一错就反向。换算只留一处，别在运行时再做第二遍。
 *
 * 权重语义：`weight = 1` 直接写目标值；`weight < 1` 与「首次写入前的静止值」线性混合
 * （四元数走最短弧 slerp）。这样 crossfade、层权重都能落在同一套规则上，
 * 不需要谁去记住「上一帧写了什么」。
 */

import * as THREE from 'three';
import type { BindingRef, BindingTable } from './bindings';
import { resolveNode, type NodeIndex } from './bundle';
import { sampleCurve } from './curve';
import type { BundleClip } from './types';

export interface ApplyStats {
  applied: number;
  missingNode: number;
  missingMorph: number;
  missingMaterial: number;
}

export function emptyStats(): ApplyStats {
  return { applied: 0, missingNode: 0, missingMorph: 0, missingMaterial: 0 };
}

type LilToonLike = THREE.Material & {
  isLilToonMaterial?: boolean;
  setProperty?: (name: string, value: number | number[]) => unknown;
  getProperty?: (name: string) => unknown;
};

const MAX_ARITY = 4;

function numericProperty(value: unknown): number[] | null {
  if (typeof value === 'number') return [value];
  if (typeof value === 'boolean') return [value ? 1 : 0];
  if (Array.isArray(value)) return value.slice(0, MAX_ARITY) as number[];
  if (value && typeof value === 'object') {
    const record = value as Record<string, number | undefined>;
    if (typeof record.r === 'number') {
      return [record.r, record.g ?? 0, record.b ?? 0, record.a ?? 1];
    }
    if (typeof record.x === 'number') {
      return [record.x, record.y ?? 0, record.z ?? 0, record.w ?? 0];
    }
  }
  return null;
}

export interface Binder {
  table: BindingTable;
  applyResolved(
    index: number,
    values: number[],
    weight: number,
    stats: ApplyStats
  ): void;
  applyClipAt(clip: BundleClip, time: number): ApplyStats;
  node(path: string): THREE.Object3D | null;
  /**
   * 按 blendshape 名在整个骨架里找写入点（VRChat 口型同步用：它不经过 Animator，
   * 只知道形状名，没有路径）。路径优先级：绑定表里同名的 morph 绑定 → 全场景遍历。
   */
  morphSinks(name: string): MorphBinding[];
  /** 静止值（绑定姿势）；多层的顺序合成要以它为每帧起点 */
  base(index: number, out: number[]): boolean;
  /** 静态姿势时把某个槽位写回静止值（writeDefaults 用） */
  resetBinding(index: number, stats: ApplyStats): void;
}

export type MorphBinding = {
  influences: number[] | Float32Array;
  index: number;
};

/**
 * 套用 Unity 里 Avatar 的默认 active 状态（`bundle.defaults.active`）。
 *
 * 必须**在 createBinder 之前**调用：binder 会把「首次写入前的 visible」当成静止值，
 * 先改再建才是正确基准。只被 AFK 动画开合的道具（`khr_book_root` 那本书）在 VRM 里
 * 默认是可见的，Unity 里默认 inactive；不套默认值就会一直悬在半空。
 */
export function applyActiveDefaults(
  index: NodeIndex,
  active: Record<string, boolean>
): { applied: number; missing: string[] } {
  const missing: string[] = [];
  let applied = 0;
  for (const [path, visible] of Object.entries(active)) {
    const node = resolveNode(index, path);
    if (!node) {
      missing.push(path);
      continue;
    }
    node.visible = visible;
    applied += 1;
  }
  return { applied, missing };
}

export function createBinder(index: NodeIndex, table: BindingTable): Binder {
  const refs = table.refs;
  const count = refs.length;

  const objects = new Array<THREE.Object3D | null>(count).fill(null);
  const objectReady = new Uint8Array(count);
  const morphs = new Array<MorphBinding[] | null>(count).fill(null);
  const materials = new Array<LilToonLike[] | null>(count).fill(null);
  const bases = new Float32Array(count * MAX_ARITY);
  const baseReady = new Uint8Array(count);

  const nodeCache = new Map<string, THREE.Object3D | null>();
  const morphSinkCache = new Map<string, MorphBinding[]>();
  const quat = new THREE.Quaternion();
  const quatBase = new THREE.Quaternion();
  const vec = new THREE.Vector3();
  const scratch = [0, 0, 0, 0];

  function node(path: string) {
    if (!nodeCache.has(path)) nodeCache.set(path, resolveNode(index, path));
    return nodeCache.get(path) ?? null;
  }

  function objectAt(i: number): THREE.Object3D | null {
    if (!objectReady[i]) {
      objects[i] = node(refs[i].path);
      objectReady[i] = 1;
    }
    return objects[i];
  }

  function meshesUnder(object: THREE.Object3D): THREE.Mesh[] {
    const meshes: THREE.Mesh[] = [];
    object.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (mesh.isMesh) meshes.push(mesh);
    });
    return meshes;
  }

  function morphAt(i: number): MorphBinding[] {
    if (morphs[i]) return morphs[i]!;
    const object = objectAt(i);
    const bindings: MorphBinding[] = [];
    const name = refs[i].target ?? '';
    if (object) {
      for (const mesh of meshesUnder(object)) {
        const dictionary = mesh.morphTargetDictionary;
        const influences = mesh.morphTargetInfluences;
        if (!dictionary || !influences) continue;
        const target = dictionary[name];
        if (target === undefined) continue;
        bindings.push({ influences, index: target });
      }
    }
    morphs[i] = bindings;
    return bindings;
  }

  /**
   * 按形状名找写入点。先看绑定表（导出器抓过同名的 morph 曲线，路径是准的），
   * 找不到再从骨架根节点整体遍历一遍——口型形状往往只出现在「没有动画」的网格上，
   * 绑定表里不会有它。
   */
  function morphSinks(name: string): MorphBinding[] {
    const cached = morphSinkCache.get(name);
    if (cached) return cached;

    const bindings: MorphBinding[] = [];
    for (let i = 0; i < count; i++) {
      if (refs[i].ch !== 'morph' || refs[i].target !== name) continue;
      bindings.push(...morphAt(i));
    }
    if (bindings.length === 0) {
      const root = node('');
      if (root) {
        for (const mesh of meshesUnder(root)) {
          const dictionary = mesh.morphTargetDictionary;
          const influences = mesh.morphTargetInfluences;
          if (!dictionary || !influences) continue;
          const target = dictionary[name];
          if (target === undefined) continue;
          bindings.push({ influences, index: target });
        }
      }
    }
    morphSinkCache.set(name, bindings);
    return bindings;
  }

  function materialAt(i: number): LilToonLike[] {    if (materials[i]) return materials[i]!;
    const object = objectAt(i);
    const list: LilToonLike[] = [];
    if (object) {
      for (const mesh of meshesUnder(object)) {
        const material = mesh.material;
        if (Array.isArray(material)) list.push(...(material as LilToonLike[]));
        else if (material) list.push(material as LilToonLike);
      }
    }
    materials[i] = list;
    return list;
  }

  /** 首次触碰时抓静止值：必须在任何写入之前，否则会把动画值当成基准 */
  function ensureBase(i: number): boolean {
    if (baseReady[i]) return true;
    const ref = refs[i];
    const base = i * MAX_ARITY;

    if (ref.ch === 'rot' || ref.ch === 'pos' || ref.ch === 'scale') {
      const object = objectAt(i);
      if (!object) return false;
      if (ref.ch === 'rot') {
        bases[base] = object.quaternion.x;
        bases[base + 1] = object.quaternion.y;
        bases[base + 2] = object.quaternion.z;
        bases[base + 3] = object.quaternion.w;
      } else if (ref.ch === 'pos') {
        bases[base] = object.position.x;
        bases[base + 1] = object.position.y;
        bases[base + 2] = object.position.z;
      } else {
        bases[base] = object.scale.x;
        bases[base + 1] = object.scale.y;
        bases[base + 2] = object.scale.z;
      }
    } else if (ref.ch === 'active') {
      const object = objectAt(i);
      if (!object) return false;
      bases[base] = object.visible ? 1 : 0;
    } else if (ref.ch === 'morph') {
      const list = morphAt(i);
      if (list.length === 0) return false;
      bases[base] = list[0].influences[list[0].index] ?? 0;
    } else if (ref.ch === 'mat') {
      const list = materialAt(i);
      const values = list[0]?.getProperty?.(ref.target ?? '');
      const numeric = values === undefined ? null : numericProperty(values);
      if (!numeric) return false;
      for (let k = 0; k < numeric.length && k < MAX_ARITY; k++)
        bases[base + k] = numeric[k];
    }

    baseReady[i] = 1;
    return true;
  }

  function applyTransform(
    i: number,
    values: number[],
    weight: number,
    stats: ApplyStats
  ) {
    const ref = refs[i];
    const object = objectAt(i);
    if (!object) {
      stats.missingNode++;
      return;
    }

    const base = i * MAX_ARITY;
    const blend = weight < 0.999 && ensureBase(i);

    if (ref.ch === 'rot') {
      quat.set(values[0], values[1], values[2], values[3]).normalize();
      if (blend) {
        quatBase.set(
          bases[base],
          bases[base + 1],
          bases[base + 2],
          bases[base + 3]
        );
        // 最短弧：两段跨半球时直接插值会绕远路
        if (quatBase.dot(quat) < 0)
          quat.set(-quat.x, -quat.y, -quat.z, -quat.w);
        object.quaternion.copy(quatBase).slerp(quat, weight);
      } else {
        object.quaternion.copy(quat);
      }
    } else {
      vec.set(values[0], values[1], values[2]);
      if (blend) {
        vec.set(
          bases[base] + (vec.x - bases[base]) * weight,
          bases[base + 1] + (vec.y - bases[base + 1]) * weight,
          bases[base + 2] + (vec.z - bases[base + 2]) * weight
        );
      }
      if (ref.ch === 'pos') object.position.copy(vec);
      else object.scale.copy(vec);
    }

    object.updateMatrix();
    stats.applied++;
  }

  function applyActive(
    i: number,
    values: number[],
    weight: number,
    stats: ApplyStats
  ) {
    const object = objectAt(i);
    if (!object) {
      stats.missingNode++;
      return;
    }
    let value = values[0];
    if (weight < 0.999 && ensureBase(i)) {
      const base = bases[i * MAX_ARITY];
      value = base + (value - base) * weight;
    }
    object.visible = value > 0.5;
    stats.applied++;
  }

  function applyMorph(
    i: number,
    values: number[],
    weight: number,
    stats: ApplyStats
  ) {
    const list = morphAt(i);
    if (list.length === 0) {
      stats.missingMorph++;
      return;
    }
    let value = values[0];
    if (weight < 0.999 && ensureBase(i)) {
      const base = bases[i * MAX_ARITY];
      value = base + (value - base) * weight;
    }
    for (const binding of list) binding.influences[binding.index] = value;
    stats.applied++;
  }

  function applyMaterial(
    i: number,
    values: number[],
    weight: number,
    stats: ApplyStats
  ) {
    const list = materialAt(i);
    if (list.length === 0) {
      stats.missingMaterial++;
      return;
    }

    const name = refs[i].target ?? '';
    const arity = Math.max(1, Math.min(MAX_ARITY, refs[i].arity));
    const blend = weight < 0.999 && ensureBase(i);
    const base = i * MAX_ARITY;

    for (const material of list) {
      if (material.setProperty) {
        if (blend) {
          const mixed: number[] = [];
          for (let k = 0; k < arity; k++) {
            mixed.push(
              bases[base + k] + (values[k] - bases[base + k]) * weight
            );
          }
          material.setProperty(name, arity === 1 ? mixed[0] : mixed);
        } else {
          material.setProperty(
            name,
            arity === 1 ? values[0] : values.slice(0, arity)
          );
        }
        continue;
      }

      // 普通 glTF 材质只兜底最常见的颜色
      if (name === '_Color' && material instanceof THREE.MeshStandardMaterial) {
        material.color.setRGB(values[0], values[1], values[2]);
        continue;
      }

      stats.missingMaterial++;
    }

    stats.applied++;
  }

  function applyResolved(
    index: number,
    values: number[],
    weight: number,
    stats: ApplyStats
  ) {
    if (index < 0 || index >= count) return;
    const channel = refs[index].ch;
    if (channel === 'morph') {
      applyMorph(index, values, weight, stats);
      return;
    }
    if (channel === 'mat') {
      applyMaterial(index, values, weight, stats);
      return;
    }
    if (channel === 'active') {
      applyActive(index, values, weight, stats);
      return;
    }
    applyTransform(index, values, weight, stats);
  }

  /** 静止值；多层合成每帧以它为起点，所以必须能对外暴露 */
  function baseOf(index: number, out: number[]): boolean {
    if (index < 0 || index >= count) return false;
    if (!ensureBase(index)) return false;
    const offset = index * MAX_ARITY;
    for (let k = 0; k < MAX_ARITY; k++) out[k] = bases[offset + k];
    return true;
  }

  function resetBinding(index: number, stats: ApplyStats) {
    if (!ensureBase(index)) return;
    const ref: BindingRef = refs[index];
    const offset = index * MAX_ARITY;
    if (ref.ch === 'rot')
      applyTransform(
        index,
        [
          bases[offset],
          bases[offset + 1],
          bases[offset + 2],
          bases[offset + 3],
        ],
        1,
        stats
      );
    else if (ref.ch === 'pos' || ref.ch === 'scale')
      applyTransform(
        index,
        [bases[offset], bases[offset + 1], bases[offset + 2]],
        1,
        stats
      );
    else if (ref.ch === 'active') applyActive(index, [bases[offset]], 1, stats);
    else if (ref.ch === 'morph') applyMorph(index, [bases[offset]], 1, stats);
  }

  /** 单 clip 直接写入（M0 调试模式，不做层混合） */
  function applyClipAt(clip: BundleClip, time: number): ApplyStats {
    const stats = emptyStats();

    for (const curve of clip.curves) {
      const index = table.indexOf(curve);
      if (index < 0) {
        stats.missingNode++;
        continue;
      }

      sampleCurve(curve, time, scratch);
      applyResolved(index, scratch, 1, stats);
    }

    return stats;
  }

  // 一次性抓静止值：之后无论哪种模式先跑，权重混合的基准都是真正的绑定姿势
  for (let i = 0; i < count; i++) ensureBase(i);

  return {
    table,
    applyResolved,
    applyClipAt,
    node,
    morphSinks,
    base: baseOf,
    resetBinding,
  };
}
