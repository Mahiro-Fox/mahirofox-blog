import {
  enableLilToonVRM,
  uninstallLilToonExpressionBindings,
} from '@mochiya/three-liltoon/vrm';
import { VRMLoaderPlugin, VRMUtils, type VRM } from '@pixiv/three-vrm';
import {
  LoaderUtils,
  Mesh,
  type Group,
  type Material,
  type Object3D,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { createAnimator } from '@/lib/unity-animator/animator';
import {
  applyActiveDefaults,
  createBinder,
  emptyStats,
} from '@/lib/unity-animator/binder';
import { createBindingTable } from '@/lib/unity-animator/bindings';
import { buildNodeIndex } from '@/lib/unity-animator/bundle';
import { auditCompatibility } from '@/lib/unity-animator/diagnostics/compatibility';
import { materialName } from '@/lib/unity-animator/material-slots';
import type { AvatarBundle, BundleClip } from '@/lib/unity-animator/types';
import { prepareSpringMotion } from './animated-springs';
import { trackModelDownload, type ReportLoad } from './loading';
import { createVrmScheduler } from './vrm-scheduler';

function bindInstance(
  source: AvatarBundle,
  scene: Group,
  vrm: VRM | null,
  extra: Material[]
) {
  const { bundle, paths } = prepareSpringMotion(source);
  const index = buildNodeIndex(scene);
  applyActiveDefaults(index, bundle.defaults.active);
  scene.traverse((object) => {
    if ('isSkinnedMesh' in object) object.frustumCulled = false;
  });
  const written = new Set<Object3D>();
  const table = createBindingTable(bundle);
  const binder = createBinder(
    index,
    table,
    (node) => written.add(node),
    bundle.defaults.morph,
    bundle.defaults.renderer,
    bundle.materials && bundle.defaults.materialSlots
      ? {
          names: bundle.materials,
          defaults: bundle.defaults.materialSlots,
          extra,
        }
      : undefined
  );
  const scheduler = createVrmScheduler(vrm, binder, paths, written);
  const animator = createAnimator(bundle, binder, {
    actionGateParams: ['VRCEmote', 'AFK'],
    springBones: scheduler.springBones,
    beforeConstraints: scheduler.updateSkeleton,
  });

  // 单片段预览不会运行播放栈。切换时一并清理没有动画曲线的约束目标及口型。
  const targets = new Set(
    (bundle.constraints ?? []).map((c) => binder.node(c.target))
  );
  const rests = [...targets].flatMap((node) =>
    node
      ? [{ node, pos: node.position.clone(), rot: node.quaternion.clone() }]
      : []
  );
  const mouths = (bundle.lipsync?.visemes ?? [])
    .flatMap((name) => (name ? binder.morphSinks(name) : []))
    .map((sink) => ({ ...sink, value: sink.influences[sink.index] }));
  let previous: BundleClip | null | undefined;
  function begin(
    delta: number,
    humanoidUpdate: boolean,
    clip?: BundleClip | null
  ) {
    if (previous !== clip) {
      const stats = emptyStats();
      for (let i = 0; i < table.refs.length; i++) binder.resetBinding(i, stats);
      for (const { node, pos, rot } of rests) {
        node.position.copy(pos);
        node.quaternion.copy(rot);
        node.updateMatrix();
      }
      for (const sink of mouths) sink.influences[sink.index] = sink.value;
      scene.updateMatrixWorld(true);
      scheduler.reset();
      previous = clip;
    }
    scheduler.begin(delta, humanoidUpdate);
  }

  function updateStack(delta: number, humanoidUpdate: boolean) {
    begin(delta, humanoidUpdate);
    const stats = animator.update(delta);
    scheduler.finish(delta);
    return stats;
  }

  function updateClip(
    delta: number,
    humanoidUpdate: boolean,
    clip: BundleClip | null,
    time: number
  ) {
    begin(delta, humanoidUpdate, clip);
    const stats = clip ? binder.applyClipAt(clip, time) : emptyStats();
    scheduler.updateSkeleton(delta);
    scheduler.finish(delta);
    return stats;
  }
  return {
    scene,
    index,
    springSegments: scheduler.springSegments,
    audit: () =>
      auditCompatibility(source, index, binder, scheduler.springSegments),
    vrm,
    binder,
    animator,
    bundle,
    updateStack,
    updateClip,
    dispose() {
      scheduler.dispose();
      binder.dispose();
    },
  };
}

export type LabInstance = ReturnType<typeof bindInstance>;

/** HTTP 缓存只复用输入字节。每次挂载独立解析，避免共享已写过的骨架、材质与弹簧。 */
export async function loadLabInstance(
  url: string,
  bundle: AvatarBundle,
  signal: AbortSignal,
  report?: ReportLoad
): Promise<LabInstance> {
  // 只拖入 Bundle 时可能还要按原路径下载 VRM。缓存和配套文件使用本地 Blob。
  const remote = !/^(blob|data):/i.test(url);
  if (remote) report?.({ stage: 'download', received: 0, total: null });
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error('VRM HTTP ' + response.status);
  signal.throwIfAborted();
  const body =
    remote && report ? trackModelDownload(response, signal, report) : response;
  const bytes = await body.arrayBuffer();
  signal.throwIfAborted();
  report?.({ stage: 'parse' });
  const loader = new GLTFLoader();
  loader.register((parser) => enableLilToonVRM(new VRMLoaderPlugin(parser)));
  const gl = await loader.parseAsync(bytes, LoaderUtils.extractUrlBase(url));
  const vrm = (gl.userData.vrm as VRM | undefined) ?? null;
  let instance: LabInstance | undefined;
  const extra: Material[] = [];
  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    instance?.dispose();
    if (vrm) uninstallLilToonExpressionBindings(vrm);
    VRMUtils.deepDispose(gl.scene);
    if (extra.length) VRMUtils.deepDispose(new Mesh(undefined, extra));
  }
  try {
    // parseAsync 不接受 AbortSignal。过期结果在接触画布前直接释放。
    signal.throwIfAborted();
    report?.({ stage: 'bind' });
    // GLTFLoader 默认只加载场景使用的材质。按需补齐只被替换动画引用的资源。
    if (bundle.materials?.length) {
      const requested = new Set(bundle.materials.map(materialName));
      const used = new Set<number>();
      gl.scene.traverse((child) => {
        const mesh = child as Mesh;
        if (!mesh.isMesh) return;
        for (const mat of Array.isArray(mesh.material)
          ? mesh.material
          : [mesh.material]) {
          const id = gl.parser.associations.get(mat)?.materials;
          if (id !== undefined) used.add(id);
        }
      });
      const defs: { name?: string }[] = gl.parser.json.materials ?? [];
      for (const [id, def] of defs.entries()) {
        if (used.has(id) || !def.name || !requested.has(materialName(def.name)))
          continue;
        try {
          extra.push(await gl.parser.getDependency('material', id));
        } catch {
          // 可选材质无法加载时，槽位保留默认值，由兼容性面板报告。
        }
        signal.throwIfAborted();
      }
    }
    instance = bindInstance(bundle, gl.scene, vrm, extra);
    return { ...instance, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
