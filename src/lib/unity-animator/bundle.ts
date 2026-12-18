/**
 * bundle 解析与节点索引。
 * 绑定必须按完整路径：`koharu.vrm` 里有 6 组重名节点（Body、PB_outer…），按名字会绑到骨骼上。
 */

import type * as THREE from 'three';
import { interactionSchema } from './interactions';
import {
  BUILD_METRICS,
  BUNDLE_VERSION,
  INTERRUPTION_SOURCES,
  MIN_BUNDLE_VERSION,
  type AvatarBundle,
  type BundleCurve,
  type Motion,
} from './types';

export class BundleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BundleError';
  }
}

/**
 * 运行时能读的最老契约版本（见 types.ts）。
 * v7 只比 v6 多一个可选的 `constraints`，v8 多一个可选的 `lipsync`，v9 多一个可选的 `menu`，
 * 旧导出照常能跑——拿到手一份别人模型的老 bundle 时不该因为差一个版本号就整页打不开，
 * 但 v5 及更早的曲线语义没对齐过，仍然拒绝。
 */
export { MIN_BUNDLE_VERSION };

function assertRecord(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BundleError(`${path} 必须是对象`);
  }
  return value as Record<string, unknown>;
}

// v6–v9 的 duration 一直被当成秒。旧包无法反推出 Unity 原始单位，保持旧行为。
function readMotionSettings(playables: unknown[], legacy: boolean) {
  function array(value: unknown, path: string): unknown[] {
    if (!Array.isArray(value)) throw new BundleError(path + ' 必须是数组');
    return value;
  }

  function settings(
    value: unknown,
    path: string,
    defaults: Record<string, number | boolean | string>
  ) {
    const item = assertRecord(value, path);
    for (const [key, fallback] of Object.entries(defaults)) {
      if (legacy && item[key] === undefined) item[key] = fallback;
      if (
        typeof item[key] !== typeof fallback ||
        (typeof fallback === 'number' && !Number.isFinite(item[key]))
      ) {
        throw new BundleError(path + '.' + key + ' 缺失或类型错误');
      }
    }
    return item;
  }

  function transitions(value: unknown, path: string) {
    for (const [i, raw] of array(value, path).entries()) {
      const at = path + '[' + i + ']';
      const t = settings(raw, at, {
        hasFixedDuration: true,
        offset: 0,
        interruptionSource: 'None',
        orderedInterruption: false,
        canTransitionToSelf: false,
      });
      if (
        !INTERRUPTION_SOURCES.some((source) => source === t.interruptionSource)
      )
        throw new BundleError(at + '.interruptionSource 未知');
      if (!Number.isFinite(t.duration) || !Number.isFinite(t.exitTime))
        throw new BundleError(at + ' 的 duration / exitTime 无效');
    }
  }

  function motion(value: unknown, path: string) {
    if (value === null) return;
    const m = assertRecord(value, path);
    if (m.kind === 'clip' && typeof m.clip === 'string') return;
    if (m.kind !== 'tree') throw new BundleError(path + ' 的动作类型无效');
    if (
      m.normalizeBlendValues !== undefined &&
      typeof m.normalizeBlendValues !== 'boolean'
    )
      throw new BundleError(path + '.normalizeBlendValues 无效');
    for (const [i, raw] of array(m.children, path + '.children').entries()) {
      const at = path + '.children[' + i + ']';
      const child = settings(raw, at, { cycleOffset: 0, mirror: false });
      if (!Number.isFinite(child.speed))
        throw new BundleError(at + '.speed 无效');
      if (
        ((m.blendType === 'Direct' && !legacy) ||
          child.directBlendParameter !== undefined) &&
        typeof child.directBlendParameter !== 'string'
      )
        throw new BundleError(at + '.directBlendParameter 无效');
      motion(child.motion, at + '.motion');
    }
  }

  for (const [i, raw] of playables.entries()) {
    const path = 'playables[' + i + ']';
    const playable = assertRecord(raw, path);
    for (const [j, item] of array(
      playable.layers,
      path + '.layers'
    ).entries()) {
      const at = path + '.layers[' + j + ']';
      const layer = assertRecord(item, at);
      for (const [id, rawState] of Object.entries(
        assertRecord(layer.states, at + '.states')
      )) {
        const key = at + '.states.' + id;
        const state = settings(rawState, key, { cycleOffset: 0 });
        for (const param of ['cycleOffsetParam', 'mirrorParam'])
          if (state[param] !== undefined && typeof state[param] !== 'string')
            throw new BundleError(key + '.' + param + ' 无效');
        motion(state.motion, key + '.motion');
        transitions(state.transitions, key + '.transitions');
      }
      for (const [id, rawMachine] of Object.entries(
        assertRecord(layer.machines, at + '.machines')
      )) {
        const key = at + '.machines.' + id;
        const machine = assertRecord(rawMachine, key);
        for (const kind of ['entries', 'anyState', 'exits'])
          transitions(machine[kind], key + '.' + kind);
      }
    }
  }
}

/** 校验并收敛成运行时契约；超出支持窗口直接抛错，不做静默兼容 */
export function parseBundle(raw: unknown): AvatarBundle {
  const root = assertRecord(raw, 'bundle');
  const version = root.version;
  if (
    typeof version !== 'number' ||
    !Number.isInteger(version) ||
    version < MIN_BUNDLE_VERSION ||
    version > BUNDLE_VERSION
  ) {
    throw new BundleError(
      `bundle 版本 ${String(version)} 不在运行时支持范围 ${MIN_BUNDLE_VERSION}–${BUNDLE_VERSION}，请重新导出`
    );
  }

  const avatar = assertRecord(root.avatar, 'bundle.avatar');
  if (typeof avatar.vrm !== 'string' || !avatar.vrm) {
    throw new BundleError('bundle.avatar.vrm 缺失');
  }

  if (root.interactions !== undefined) {
    if (version < 14) throw new BundleError('交互配置需要 v14');
    const result = interactionSchema.safeParse(root.interactions);
    if (!result.success) {
      const issue = result.error.issues[0];
      const path = ['bundle', 'interactions', ...issue.path].join('.');
      throw new BundleError(`${path} 交互配置无效`);
    }
    root.interactions = result.data;
  }

  const clips = assertRecord(root.clips, 'bundle.clips');
  if (root.build !== undefined) {
    const build = assertRecord(root.build, 'bundle.build');
    if (build.mode !== 'Raw' && build.mode !== 'NDMF')
      throw new BundleError('bundle.build.mode 无效');
    for (const phase of ['before', 'after']) {
      const counts = assertRecord(build[phase], 'bundle.build.' + phase);
      for (const key of BUILD_METRICS) {
        const count = counts[key];
        if (
          typeof count !== 'number' ||
          !Number.isSafeInteger(count) ||
          count < 0
        )
          throw new BundleError(`bundle.build.${phase}.${key} 无效`);
      }
    }
  }
  const defaults = assertRecord(root.defaults, 'bundle.defaults');
  const resources = root.materials;
  function validMaterial(id: unknown) {
    return (
      Array.isArray(resources) &&
      typeof id === 'number' &&
      Number.isInteger(id) &&
      id >= -1 &&
      id < resources.length
    );
  }
  if (version >= 13) {
    if (
      !Array.isArray(resources) ||
      resources.some((name) => typeof name !== 'string')
    )
      throw new BundleError('bundle.materials 无效');
    const slots = assertRecord(
      defaults.materialSlots,
      'bundle.defaults.materialSlots'
    );
    for (const [path, ids] of Object.entries(slots))
      if (!Array.isArray(ids) || !ids.every(validMaterial))
        throw new BundleError(`默认材质槽无效：${path}`);
  } else if (resources !== undefined || defaults.materialSlots !== undefined) {
    throw new BundleError('材质引用需要 v13');
  }
  for (const key of ['active', 'renderer']) {
    if (key === 'renderer' && version < 12 && defaults[key] === undefined)
      continue;
    const flags = assertRecord(defaults[key], 'bundle.defaults.' + key);
    for (const [path, value] of Object.entries(flags)) {
      if (typeof value !== 'boolean')
        throw new BundleError(`默认开关无效：${key}/${path}`);
    }
  }
  if (defaults.morph !== undefined) {
    const morph = assertRecord(defaults.morph, 'bundle.defaults.morph');
    for (const [path, rawWeights] of Object.entries(morph)) {
      const weights = assertRecord(rawWeights, `bundle.defaults.morph.${path}`);
      for (const [name, weight] of Object.entries(weights)) {
        if (!Number.isFinite(weight))
          throw new BundleError(`默认形状权重无效：${path}/${name}`);
      }
    }
  }
  const playables = root.playables;
  if (!Array.isArray(playables) || playables.length === 0) {
    throw new BundleError('bundle.playables 为空');
  }

  if (root.constraints !== undefined && !Array.isArray(root.constraints)) {
    throw new BundleError('bundle.constraints 必须是数组');
  }

  if (root.lipsync !== undefined) {
    const lipsync = assertRecord(root.lipsync, 'bundle.lipsync');
    if (typeof lipsync.mode !== 'string')
      throw new BundleError('bundle.lipsync.mode 缺失');
    if (
      lipsync.visemes !== undefined &&
      (!Array.isArray(lipsync.visemes) ||
        lipsync.visemes.some((item) => typeof item !== 'string'))
    ) {
      throw new BundleError('bundle.lipsync.visemes 必须是字符串数组');
    }
  }

  const floatParams = new Set(
    Array.isArray(root.params)
      ? root.params.filter((p) => p?.type === 'float').map((p) => p.name)
      : []
  );
  for (const [key, clip] of Object.entries(clips)) {
    const c = assertRecord(clip, `clips.${key}`);
    if (
      c.unsupported !== undefined &&
      (!Array.isArray(c.unsupported) ||
        c.unsupported.some(
          (item) =>
            typeof item?.path !== 'string' ||
            typeof item.component !== 'string' ||
            typeof item.property !== 'string' ||
            typeof item.objectReference !== 'boolean'
        ))
    )
      throw new BundleError(`clips.${key}.unsupported 无效`);
    if (!Array.isArray(c.curves))
      throw new BundleError(`clips.${key}.curves 不是数组`);
    for (const curve of c.curves) {
      if (
        curve?.ch === 'materialSlot' &&
        (version < 13 ||
          typeof curve.path !== 'string' ||
          typeof curve.target !== 'string' ||
          !/^(0|[1-9]\d*)$/.test(curve.target) ||
          !Number.isSafeInteger(Number(curve.target)) ||
          curve.mode !== 'step' ||
          !Array.isArray(curve.t) ||
          !curve.t.length ||
          !curve.t.every(Number.isFinite) ||
          !Array.isArray(curve.v) ||
          curve.v.length !== curve.t.length ||
          !curve.v.every(validMaterial))
      )
        throw new BundleError(`clips.${key} 的材质引用无效`);
      if (
        curve?.ch === 'renderer' &&
        (version < 12 ||
          typeof curve.path !== 'string' ||
          curve.mode !== 'step')
      ) {
        throw new BundleError(`clips.${key} 的渲染器开关无效`);
      }
      if (curve?.ch !== 'param') continue;
      if (
        version < 11 ||
        curve.path !== '' ||
        typeof curve.target !== 'string' ||
        !floatParams.has(curve.target)
      )
        throw new BundleError(
          `clips.${key} 的 Animator 参数绑定无效：${curve.target}`
        );
    }
  }

  function checkExpressionParams(raw: unknown, path: string) {
    if (raw === undefined) return;
    if (!Array.isArray(raw)) throw new BundleError(path + ' 必须是数组');
    for (const [i, item] of raw.entries()) {
      const key = `${path}[${i}]`;
      const p = assertRecord(item, key);
      if (
        typeof p.name !== 'string' ||
        (p.type !== 'bool' && p.type !== 'int' && p.type !== 'float') ||
        !Number.isFinite(p.default) ||
        (p.saved !== undefined && typeof p.saved !== 'boolean') ||
        (p.synced !== undefined && typeof p.synced !== 'boolean')
      )
        throw new BundleError(key + ' 的表达式参数无效');
    }
  }
  checkExpressionParams(root.expressionParams, 'bundle.expressionParams');
  if (root.menu !== undefined && root.menu !== null) {
    const menu = assertRecord(root.menu, 'bundle.menu');
    checkExpressionParams(menu.params, 'bundle.menu.params');
    if (typeof menu.root !== 'string')
      throw new BundleError('bundle.menu.root 缺失');
    if (!Array.isArray(menu.pages) || menu.pages.length === 0)
      throw new BundleError('bundle.menu.pages 为空');
    for (const page of menu.pages) {
      const p = assertRecord(page, 'bundle.menu.pages[]');
      if (typeof p.id !== 'string' || !Array.isArray(p.controls))
        throw new BundleError('bundle.menu.pages[].id / controls 缺失');
      for (const control of p.controls) {
        const c = assertRecord(control, `bundle.menu.${String(p.id)}`);
        if (typeof c.name !== 'string' || typeof c.type !== 'string')
          throw new BundleError('bundle.menu 控件缺少 name / type');
        if (
          (c.param !== undefined && typeof c.param !== 'string') ||
          (c.page !== undefined && typeof c.page !== 'string') ||
          (c.value !== undefined && !Number.isFinite(c.value)) ||
          (c.subParams !== undefined &&
            (!Array.isArray(c.subParams) ||
              c.subParams.some((n) => typeof n !== 'string')))
        )
          throw new BundleError(`bundle.menu.${p.id} 控件 ${c.name} 参数无效`);
      }
    }
  }

  readMotionSettings(playables, version < 10);
  const bundle = raw as AvatarBundle;
  // 旧版本没有约束字段：补齐成空数组，运行时不必区分「没有」和「空」
  bundle.constraints ??= [];
  bundle.lipsync ??= { mode: 'None', visemes: [] };
  // v9 之前没有菜单：统一补 null，界面只看 `bundle.menu` 决定要不要显示轮盘入口
  bundle.menu ??= null;
  return bundle;
}

/** 节点路径索引：key 是相对根节点的完整路径，根节点是空串 */
export interface NodeIndex {
  nodes: Map<string, THREE.Object3D>;
  /** 同一路径命中多个节点时记录，便于在调试面板暴露数据问题 */
  duplicates: string[];
}

function nodeName(object: THREE.Object3D): string {
  const original = (object.userData as { name?: string } | undefined)?.name;
  return original ?? object.name;
}

export function buildNodeIndex(root: THREE.Object3D): NodeIndex {
  const nodes = new Map<string, THREE.Object3D>();
  const duplicates: string[] = [];

  const walk = (object: THREE.Object3D, parentPath: string) => {
    const name = nodeName(object);
    const path = parentPath ? `${parentPath}/${name}` : name;
    if (!nodes.has(path)) nodes.set(path, object);
    else duplicates.push(path);
    for (const child of object.children) walk(child, path);
  };

  nodes.set('', root);
  for (const child of root.children) walk(child, '');
  return { nodes, duplicates };
}

/** 逐段解析路径；空串表示根节点 */
export function resolveNode(
  index: NodeIndex,
  path: string
): THREE.Object3D | null {
  if (!path) return index.nodes.get('') ?? null;
  return index.nodes.get(path) ?? null;
}

/** 收集 bundle 里出现的 morph 名，供表情面板分组 */
export function collectMorphNames(bundle: AvatarBundle): string[] {
  const names = new Set<string>();
  for (const clip of Object.values(bundle.clips)) {
    for (const curve of clip.curves) {
      if (curve.ch === 'morph' && curve.target) names.add(curve.target);
    }
  }
  return [...names].sort();
}

/** 收集材质属性名，未命中的会在调试面板里提示 */
export function collectMaterialProps(bundle: AvatarBundle): string[] {
  const names = new Set<string>();
  for (const clip of Object.values(bundle.clips)) {
    for (const curve of clip.curves) {
      if (curve.ch === 'mat' && curve.target) names.add(curve.target);
    }
  }
  return [...names].sort();
}

export interface BundleSummary {
  name: string;
  vrm: string;
  clips: number;
  layers: number;
  states: number;
  params: number;
  curves: number;
  unsupportedCurves: number;
  ignoredBehaviours: number;
  humanoidClips: number;
}

export function summarize(bundle: AvatarBundle): BundleSummary {
  return {
    name: bundle.avatar.name,
    vrm: bundle.avatar.vrm,
    clips: Object.keys(bundle.clips).length,
    layers: bundle.stats.layers,
    states: bundle.stats.states,
    params: bundle.params.length,
    curves: bundle.stats.curves,
    unsupportedCurves: bundle.stats.unsupportedCurves,
    ignoredBehaviours: bundle.stats.ignoredBehaviours,
    humanoidClips: bundle.stats.humanoidClips,
  };
}

/** 找出悬空引用：transition 指向不存在的 state / 机器，或 motion 引用了不存在的 clip */
export function findDanglingRefs(bundle: AvatarBundle): string[] {
  const issues: string[] = [];
  const clipKeys = new Set(Object.keys(bundle.clips));

  function checkMotion(motion: Motion | null, path: string) {
    if (!motion) return;
    if (motion.kind === 'clip') {
      if (!clipKeys.has(motion.clip))
        issues.push(`${path}: clip ${motion.clip} 不存在`);
      return;
    }
    for (const [i, child] of motion.children.entries())
      checkMotion(child.motion, `${path}/children[${i}]`);
  }

  for (const playable of bundle.playables) {
    for (const layer of playable.layers) {
      const stateIds = new Set(Object.keys(layer.states));
      const machineIds = new Set(Object.keys(layer.machines ?? {}));
      if (!stateIds.has(layer.entry)) {
        issues.push(
          `${playable.id}/${layer.name}: entry ${layer.entry} 不存在`
        );
      }

      const checkTransition = (
        t: { to: string; toMachine?: string },
        from: string
      ) => {
        // exit 转移没有目标：真正的目标由机器的 exits 决定
        if (t.toMachine && !machineIds.has(t.toMachine)) {
          issues.push(
            `${playable.id}/${layer.name}: ${from} → 机器 ${t.toMachine} 不存在`
          );
        }
        if (t.to && !stateIds.has(t.to)) {
          issues.push(`${playable.id}/${layer.name}: ${from} → ${t.to} 不存在`);
        }
      };

      for (const [id, state] of Object.entries(layer.states)) {
        for (const t of state.transitions) checkTransition(t, id);
        checkMotion(state.motion, `${playable.id}/${layer.name}/${id}`);
      }

      for (const [id, machine] of Object.entries(layer.machines ?? {})) {
        for (const t of machine.entries)
          checkTransition(t, `machine:${id}:entry`);
        for (const t of machine.anyState)
          checkTransition(t, `machine:${id}:anyState`);
        for (const t of machine.exits) checkTransition(t, `machine:${id}:exit`);
        if (machine.default && !stateIds.has(machine.default)) {
          issues.push(
            `${playable.id}/${layer.name}: 机器 ${id} 的默认 state 不存在`
          );
        }
      }
    }
  }

  return issues;
}

/** 曲线按通道索引，便于每帧只遍历需要的通道 */
export function groupCurvesByChannel(curves: BundleCurve[]) {
  const groups: Partial<Record<BundleCurve['ch'], BundleCurve[]>> = {};
  for (const curve of curves) {
    (groups[curve.ch] ??= []).push(curve);
  }
  return groups;
}

/**
 * 某个层用到的参数名（按出现顺序去重）。
 * 调试台据此只渲染这一层真正会读的参数，而不是把 62 个参数全铺出来。
 */
export function collectLayerParams(
  bundle: AvatarBundle,
  playableId: string,
  layerName: string
): string[] {
  const playable = bundle.playables.find((item) => item.id === playableId);
  const layer = playable?.layers.find((item) => item.name === layerName);
  if (!layer) return [];

  const names: string[] = [];
  const seen = new Set<string>();
  const add = (name: string) => {
    if (seen.has(name)) return;
    seen.add(name);
    names.push(name);
  };

  const visit = (transitions: { conditions: { param: string }[] }[]) => {
    for (const transition of transitions) {
      for (const condition of transition.conditions) add(condition.param);
    }
  };

  for (const machine of Object.values(layer.machines ?? {})) {
    visit(machine.entries);
    visit(machine.anyState);
    visit(machine.exits);
  }
  for (const state of Object.values(layer.states)) {
    visit(state.transitions);
    if (state.speedParam) add(state.speedParam);
    if (state.timeParam) add(state.timeParam);
  }

  return names;
}
