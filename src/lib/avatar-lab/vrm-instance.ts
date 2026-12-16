import {
  enableLilToonVRM,
  uninstallLilToonExpressionBindings,
} from '@mochiya/three-liltoon/vrm';
import { VRMLoaderPlugin, VRMUtils, type VRM } from '@pixiv/three-vrm';
import { LoaderUtils, type Group, type Object3D } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { createAnimator } from '@/lib/unity-animator/animator';
import {
  applyActiveDefaults,
  createBinder,
  emptyStats,
} from '@/lib/unity-animator/binder';
import { createBindingTable } from '@/lib/unity-animator/bindings';
import { buildNodeIndex } from '@/lib/unity-animator/bundle';
import type { AvatarBundle, BundleClip } from '@/lib/unity-animator/types';
import { prepareSpringMotion } from './animated-springs';
import { createVrmScheduler } from './vrm-scheduler';

function bindInstance(source: AvatarBundle, scene: Group, vrm: VRM | null) {
  const { bundle, paths } = prepareSpringMotion(source);
  const index = buildNodeIndex(scene);
  applyActiveDefaults(index, bundle.defaults.active);
  scene.traverse((object) => {
    if ('isSkinnedMesh' in object) object.frustumCulled = false;
  });
  const written = new Set<Object3D>();
  const table = createBindingTable(bundle);
  const binder = createBinder(index, table, (node) => written.add(node));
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
    vrm,
    binder,
    animator,
    bundle,
    updateStack,
    updateClip,
    dispose: scheduler.dispose,
  };
}

export type LabInstance = ReturnType<typeof bindInstance>;

/** HTTP 缓存只复用输入字节。每次挂载独立解析，避免共享已写过的骨架、材质与弹簧。 */
export async function loadLabInstance(
  url: string,
  bundle: AvatarBundle,
  signal: AbortSignal
): Promise<LabInstance> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error('VRM HTTP ' + response.status);
  const bytes = await response.arrayBuffer();
  signal.throwIfAborted();
  const loader = new GLTFLoader();
  loader.register((parser) => enableLilToonVRM(new VRMLoaderPlugin(parser)));
  const gl = await loader.parseAsync(bytes, LoaderUtils.extractUrlBase(url));
  const vrm = (gl.userData.vrm as VRM | undefined) ?? null;
  let instance: LabInstance | undefined;
  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    instance?.dispose();
    if (vrm) uninstallLilToonExpressionBindings(vrm);
    VRMUtils.deepDispose(gl.scene);
  }
  try {
    // parseAsync 不接受 AbortSignal。过期结果在接触画布前直接释放。
    signal.throwIfAborted();
    instance = bindInstance(bundle, gl.scene, vrm);
    return { ...instance, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
