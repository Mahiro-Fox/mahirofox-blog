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
import type { BindingTable } from './bindings';
import { resolveNode, type NodeIndex } from './bundle';
import { sampleCurve } from './curve';
import {
  createMaterialSlots,
  type MaterialResources,
  type SlotIssue,
} from './material-slots';
import type { AvatarBundle, BundleClip } from './types';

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
  dispose(): void;
  materialIssue(
    path: string,
    target: string,
    id: number
  ): SlotIssue | undefined;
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
  /** 诊断复用实际网格边界，不写入材质或形状。 */
  hasTarget(
    path: string,
    channel: 'renderer' | 'morph' | 'mat',
    target?: string
  ): boolean;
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

export function createBinder(
  index: NodeIndex,
  table: BindingTable,
  onRotation?: (node: THREE.Object3D) => void,
  morphDefaults?: AvatarBundle['defaults']['morph'],
  rendererDefaults?: AvatarBundle['defaults']['renderer'],
  resources?: MaterialResources
): Binder {
  const refs = table.refs;
  const count = refs.length;

  const morphs = new Array<MorphBinding[]>(count);
  const materials = new Array<LilToonLike[]>(count);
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

  // 一个 Unity 渲染器可拆成多个 glTF primitive。遇到另一渲染器时停止，
  // 避免父件的开关、同名形状或材质写入独立子件。
  const objects = refs.map((ref) => node(ref.path));
  const renderers = new Map<THREE.Object3D, boolean>();
  for (const [path, enabled] of Object.entries(rendererDefaults ?? {})) {
    const object = node(path);
    if (object) renderers.set(object, enabled);
  }
  for (let i = 0; i < count; i++) {
    const object = objects[i];
    if (
      (refs[i].ch === 'renderer' || refs[i].ch === 'materialSlot') &&
      object &&
      !renderers.has(object)
    )
      renderers.set(object, true);
  }
  const meshCache = new WeakMap<THREE.Object3D, THREE.Mesh[]>();
  const materialCache = new WeakMap<THREE.Object3D, LilToonLike[]>();
  function meshesUnder(object: THREE.Object3D): THREE.Mesh[] {
    const cached = meshCache.get(object);
    if (cached) return cached;
    const meshes: THREE.Mesh[] = [];
    meshCache.set(object, meshes);
    function visit(child: THREE.Object3D) {
      if (child !== object && renderers.has(child) && renderers.has(object))
        return;
      const mesh = child as THREE.Mesh;
      if (mesh.isMesh) meshes.push(mesh);
      for (const next of child.children) visit(next);
    }
    visit(object);
    return meshes;
  }

  // visible 控制整棵子树。仅禁用渲染器时清空网格的相机层，保留子件和原始层掩码。
  const masks = new WeakMap<THREE.Mesh, number>();
  function setRenderer(object: THREE.Object3D, enabled: boolean) {
    for (const mesh of meshesUnder(object)) {
      if (!masks.has(mesh)) masks.set(mesh, mesh.layers.mask);
      mesh.layers.mask = enabled ? masks.get(mesh)! : 0;
    }
  }
  for (const [object, enabled] of renderers)
    if (!enabled) setRenderer(object, false);

  function findMorph(
    object: THREE.Object3D | null,
    name: string,
    global = false
  ) {
    const bindings: MorphBinding[] = [];
    if (object) {
      function collect(mesh: THREE.Mesh) {
        const target = mesh.morphTargetDictionary?.[name];
        const influences = mesh.morphTargetInfluences;
        if (target !== undefined && influences)
          bindings.push({ influences, index: target });
      }
      if (global) object.traverse((child) => collect(child as THREE.Mesh));
      else for (const mesh of meshesUnder(object)) collect(mesh);
    }
    return bindings;
  }

  // 先恢复预制体塑形，再抓取静止值。没有动画曲线的形状也需要初始化。
  for (const [path, weights] of Object.entries(morphDefaults ?? {})) {
    const object = node(path);
    for (const [name, weight] of Object.entries(weights)) {
      for (const sink of findMorph(object, name)) {
        sink.influences[sink.index] = weight;
      }
    }
  }

  // 优先使用导出曲线的精确路径。仅口型使用的名称才回退到整个模型。
  function morphSinks(name: string): MorphBinding[] {
    let sinks = morphSinkCache.get(name);
    if (!sinks) {
      sinks = findMorph(node(''), name, true);
      morphSinkCache.set(name, sinks);
    }
    return sinks;
  }

  function findMaterials(object: THREE.Object3D | null): LilToonLike[] {
    if (!object) return [];
    const cached = materialCache.get(object);
    if (cached) return cached;
    const list: LilToonLike[] = [];
    for (const mesh of meshesUnder(object)) {
      const material = mesh.material;
      if (Array.isArray(material)) list.push(...(material as LilToonLike[]));
      else if (material) list.push(material as LilToonLike);
    }
    materialCache.set(object, list);
    return list;
  }

  const slots = resources
    ? createMaterialSlots(
        index.nodes.get('')!,
        table,
        resources,
        (path) => (index.duplicates.includes(path) ? null : node(path)),
        meshesUnder,
        findMaterials
      )
    : undefined;
  const hasSwaps = refs.some((ref) => ref.ch === 'materialSlot');
  const swaps = refs.map((ref) =>
    ref.ch === 'materialSlot' ? slots?.get(ref.path, ref.target!) : undefined
  );
  for (let i = 0; i < count; i++) {
    const ref = refs[i];
    if (ref.ch === 'morph') {
      const name = ref.target ?? '';
      const list = findMorph(objects[i], name);
      morphs[i] = list;
      if (!list.length) continue;
      const sinks = morphSinkCache.get(name);
      if (sinks) sinks.push(...list);
      else morphSinkCache.set(name, list.slice());
    } else if (ref.ch === 'mat') materials[i] = findMaterials(objects[i]);
  }

  /** 首次触碰时抓静止值：必须在任何写入之前，否则会把动画值当成基准 */
  function ensureBase(i: number): boolean {
    if (baseReady[i]) return true;
    const ref = refs[i];
    const base = i * MAX_ARITY;
    if (ref.ch === 'param') return false;

    if (ref.ch === 'rot' || ref.ch === 'pos' || ref.ch === 'scale') {
      const object = objects[i];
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
    } else if (ref.ch === 'materialSlot') {
      const slot = swaps[i];
      if (!slot) return false;
      bases[base] = slot.rest;
    } else if (ref.ch === 'renderer') {
      const object = objects[i];
      if (!object || !meshesUnder(object).length) return false;
      bases[base] = renderers.get(object) ? 1 : 0;
    } else if (ref.ch === 'active') {
      const object = objects[i];
      if (!object) return false;
      bases[base] = object.visible ? 1 : 0;
    } else if (ref.ch === 'morph') {
      const list = morphs[i];
      if (list.length === 0) return false;
      bases[base] = list[0].influences[list[0].index] ?? 0;
    } else if (ref.ch === 'mat') {
      const list = materials[i];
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
    const object = objects[i];
    if (!object) {
      stats.missingNode++;
      return;
    }

    const base = i * MAX_ARITY;
    const blend = weight < 0.999 && ensureBase(i);

    if (ref.ch === 'rot') {
      onRotation?.(object);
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

  function applyVisibility(
    i: number,
    values: number[],
    weight: number,
    stats: ApplyStats
  ) {
    const object = objects[i];
    const renderer = refs[i].ch === 'renderer';
    if (!object || (renderer && !meshesUnder(object).length)) {
      stats.missingNode++;
      return;
    }
    let value = values[0];
    if (weight < 0.999 && ensureBase(i)) {
      const base = bases[i * MAX_ARITY];
      value = base + (value - base) * weight;
    }
    if (renderer) setRenderer(object, value > 0.5);
    else object.visible = value > 0.5;
    stats.applied++;
  }

  function applyMorph(
    i: number,
    values: number[],
    weight: number,
    stats: ApplyStats
  ) {
    const list = morphs[i];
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
    const list = materials[i];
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
    // 单片段预览不驱动 Animator 参数，也不能把参数当作根节点变换。
    if (channel === 'param') return;
    if (channel === 'materialSlot') {
      const slot = swaps[index];
      if (!objects[index]) stats.missingNode++;
      else if (!slot || !slot.apply(weight >= 0.5 ? values[0] : slot.rest))
        stats.missingMaterial++;
      else stats.applied++;
      return;
    }
    if (channel === 'morph') {
      applyMorph(index, values, weight, stats);
      return;
    }
    if (channel === 'mat') {
      applyMaterial(index, values, weight, stats);
      return;
    }
    if (channel === 'active' || channel === 'renderer') {
      applyVisibility(index, values, weight, stats);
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
    if (baseOf(index, scratch)) applyResolved(index, scratch, 1, stats);
  }

  /** 单 clip 直接写入（M0 调试模式，不做层混合） */
  function applyClipAt(clip: BundleClip, time: number): ApplyStats {
    const stats = emptyStats();

    const compiled = table.compiled(clip);
    // 槽位先于数值属性写入，避免切换帧仍在修改上一份材质。
    for (let pass = hasSwaps ? 0 : 1; pass <= 1; pass++)
      for (let i = 0; i < clip.curves.length; i++) {
        const curve = clip.curves[i];
        if (hasSwaps && (curve.ch === 'materialSlot') !== (pass === 0))
          continue;
        const index = compiled ? compiled.slots[i] : table.indexOf(curve);
        if (index < 0) {
          stats.missingNode++;
          continue;
        }

        sampleCurve(curve, time, scratch, compiled?.arities[i]);
        applyResolved(index, scratch, 1, stats);
      }

    return stats;
  }

  // 一次性抓静止值：之后无论哪种模式先跑，权重混合的基准都是真正的绑定姿势
  for (let i = 0; i < count; i++) ensureBase(i);

  return {
    table,
    dispose: () => slots?.dispose(),
    materialIssue(path, target, id) {
      const slot = slots?.get(path, target);
      return slot ? slot.issue(id) : 'slotMissing';
    },
    hasTarget(path, channel, target = '') {
      const object = node(path);
      if (!object) return false;
      if (channel === 'renderer') return meshesUnder(object).length > 0;
      if (channel === 'morph') return findMorph(object, target).length > 0;
      return findMaterials(object).some((material) =>
        material.setProperty
          ? !material.getProperty || material.getProperty(target) !== undefined
          : target === '_Color' &&
            material instanceof THREE.MeshStandardMaterial
      );
    },
    applyResolved,
    applyClipAt,
    node,
    morphSinks,
    base: baseOf,
    resetBinding,
  };
}
