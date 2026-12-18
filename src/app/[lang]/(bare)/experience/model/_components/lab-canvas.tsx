'use client';

import { enableLilToon } from '@mochiya/three-liltoon';
import { OrbitControls } from '@react-three/drei';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import {
  Component,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { createBoneDrag } from '@/lib/model/bone-drag';
import { bindContacts } from '@/lib/model/clickable-contacts';
import {
  frameDistance,
  measureVisibleBounds,
  orbitPivot,
  VIEW_DIRECTION,
} from '@/lib/model/framing';
import {
  createInteractionDebug,
  type InteractionDebug,
} from '@/lib/model/interaction-debug';
import {
  connectInteractions,
  type InteractionMode,
} from '@/lib/model/interaction-input';
import type { ReportLoad } from '@/lib/model/loading';
import { loadLabInstance, type LabInstance } from '@/lib/model/vrm-instance';
import type { Animator } from '@/lib/unity-animator/animator';
import type { ConstraintStats } from '@/lib/unity-animator/constraints';
import type { AvatarBundle } from '@/lib/unity-animator/types';

/** M3：五个播放层（Base / Additive / Gesture / Action / FX）同时求值 */
export interface LabLayerStat {
  index: number;
  name: string;
  /** 所属播放层 id */
  playable: string;
  /** 有效权重 = 层权重 × 播放层权重 */
  weight: number;
  state: string;
  normalized: number;
  progress: number | null;
  mask: number;
  contributing: boolean;
}

export interface LabPlayableStat {
  id: string;
  name: string;
  blend: 'override' | 'additive';
  weight: number;
  goal: number;
  layers: number;
}

export interface LabStats {
  applied: number;
  missingNode: number;
  missingMorph: number;
  missingMaterial: number;
  /** 本帧写过的槽位数 */
  composited: number;
  /** 被 tick 的层数 */
  ticked: number;
  fps: number;
  /** M0 单 clip 模式的播放时间 */
  time: number;
  /** v7 约束求值情况（Parent / Position / Rotation） */
  constraints?: ConstraintStats;
  layers?: LabLayerStat[];
  playables?: LabPlayableStat[];
  params?: Record<string, number>;
}

/** 播放控制放在可变对象里，滑动时间轴不触发 React 重渲染 */
export interface LabControls {
  playing: boolean;
  time: number;
}

export type LabMode = 'stack' | 'clip';

interface SceneProps {
  interactionDebug: InteractionDebug | null;
  interactionMode: InteractionMode;
  onLoadStage: ReportLoad;
  bundle: AvatarBundle;
  url: string;
  onLoadError?: (message: string) => void;
  clipKey: string | null;
  controls: LabControls;
  mode: LabMode;
  humanoidUpdate: boolean;
  /** 头像缩放（高度 / 原始身高）；1 = 原始大小 */
  modelScale: number;
  onStats: (stats: LabStats) => void;
  onAnimator?: (
    animator: Animator | null,
    audit?: LabInstance['audit']
  ) => void;
  /** 模型原始身高（米），载入后量一次，给「头像高度」滑杆做默认值 */
  onModelHeight?: (height: number) => void;
  onReady?: () => void;
  /** VRM 解析并绑定成功后回调（用于延迟写入 IndexedDB 缓存） */
  onModelLoaded?: () => void;
}
function Scene({
  url,
  bundle,
  onLoadStage,
  onLoadError,
  onModelLoaded,
  ...props
}: SceneProps) {
  const [instance, setInstance] = useState<LabInstance | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let current: LabInstance | undefined;
    void loadLabInstance(url, bundle, controller.signal, onLoadStage)
      .then((next) => {
        if (controller.signal.aborted) {
          next.dispose();
          return;
        }
        current = next;
        setInstance(next);
        onModelLoaded?.();
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted)
          onLoadError?.(err instanceof Error ? err.message : String(err));
      });
    return () => {
      controller.abort();
      current?.dispose();
    };
  }, [url, bundle, onLoadError, onModelLoaded, onLoadStage]);
  return instance ? <LoadedScene {...props} instance={instance} /> : null;
}

function LoadedScene({
  interactionDebug,
  interactionMode,
  instance,
  clipKey,
  controls,
  mode,
  humanoidUpdate,
  modelScale,
  onStats,
  onAnimator,
  onModelHeight,
  onReady,
}: Omit<
  SceneProps,
  'url' | 'bundle' | 'onLoadError' | 'onModelLoaded' | 'onLoadStage'
> & {
  instance: LabInstance;
}) {
  const { scene, vrm, binder, animator, bundle } = instance;
  const clip = clipKey ? (bundle.clips[clipKey] ?? null) : null;
  const gl3 = useThree((state) => state.gl);
  const camera = useThree((state) => state.camera);
  const input = useRef<ReturnType<typeof connectInteractions> | null>(null);
  const world = useThree((state) => state.scene);
  const overlay = useRef<ReturnType<typeof createInteractionDebug> | null>(
    null
  );
  const needsBindings =
    mode === 'stack' &&
    (!!interactionDebug || interactionMode.contacts || interactionMode.drag);
  const bindings = useMemo(() => {
    if (!needsBindings || !bundle.interactions) return null;
    const contacts = bindContacts(
      bundle.interactions.contacts,
      instance.index,
      animator.params,
      interactionMode.tag,
      bundle.defaults.active
    );
    const drag = createBoneDrag(
      bundle.interactions.physBones,
      instance.index,
      instance.springSegments,
      animator.params,
      bundle.defaults.active
    );
    return { contacts, drag };
  }, [needsBindings, instance, animator, bundle, interactionMode.tag]);
  useLayoutEffect(() => {
    if (!bindings || (!interactionMode.contacts && !interactionMode.drag))
      return;
    const session = connectInteractions(
      gl3.domElement,
      camera,
      interactionMode.contacts ? bindings.contacts : null,
      interactionMode.drag ? bindings.drag : null
    );
    input.current = session;
    return () => {
      input.current = null;
      session.dispose();
    };
  }, [bindings, camera, interactionMode, gl3]);
  useLayoutEffect(() => {
    if (!interactionDebug || !bindings) return;
    const view = createInteractionDebug(
      gl3.domElement,
      camera,
      interactionDebug,
      bindings.contacts,
      bindings.drag,
      animator.params
    );
    world.add(view.lines);
    overlay.current = view;
    return () => {
      overlay.current = null;
      view.dispose();
    };
  }, [interactionDebug, bindings, camera, world, gl3, animator]);
  // OrbitControls 在 Canvas 里用 makeDefault 注册，这里拿到实例以便定初始机位时同步 target
  const orbitControls = useThree((state) => state.controls) as unknown as {
    target: THREE.Vector3;
    update: () => void;
  } | null;
  const reportRef = useRef({ time: -1, frames: 0 });
  /** 模型未缩放时的包围盒中心；初始机位只定一次，之后只跟着 modelScale 移动观察目标 */
  const frameRef = useRef<{ center: THREE.Vector3 } | null>(null);

  useEffect(() => {
    return enableLilToon(gl3);
  }, [gl3]);

  useLayoutEffect(() => {
    onAnimator?.(animator, instance.audit);
    return () => onAnimator?.(null);
  }, [animator, instance, onAnimator]);

  // 卸载时仅清理自己的引用，避免旧画布清掉刚加载的新实例。
  useEffect(() => {
    const owner = window as Window & { __avatarLab?: unknown };
    const debug = { scene, vrm, binder, animator, gl: gl3, camera };
    owner.__avatarLab = debug;
    return () => {
      if (owner.__avatarLab === debug) delete owner.__avatarLab;
    };
  }, [scene, vrm, binder, animator, gl3, camera]);

  // 量一次模型原始身高（米）并给镜头定初始机位：
  // - Avatar Height 用视点高度（眼睛骨骼世界 y），没有眼睛时退回包围盒；
  // - 初始距离按可见包围盒自动算（frameDistance），小模型拉近、大模型推远，
  //   让不同体型的模型在画布里占差不多的高度；只在载入后定一次，之后不自动动相机。
  // 放在缩放 effect 之前，保证量的是未缩放的原始尺寸（scene.scale 在量完后再套）。
  useEffect(() => {
    if (!scene) return;
    scene.updateMatrixWorld(true);
    let height: number | null = null;
    if (vrm?.humanoid) {
      const tmp = new THREE.Vector3();
      const eyes: number[] = [];
      for (const name of ['leftEye', 'rightEye'] as const) {
        const node = vrm.humanoid.getRawBoneNode(name);
        if (!node) continue;
        node.getWorldPosition(tmp);
        if (Number.isFinite(tmp.y)) eyes.push(tmp.y);
      }
      if (eyes.length > 0)
        height = eyes.reduce((sum, y) => sum + y, 0) / eyes.length;
    }
    const box = measureVisibleBounds(scene);
    if (height == null && !box.isEmpty()) {
      height = box.max.y - box.min.y;
    }
    if (
      height != null &&
      Number.isFinite(height) &&
      height > 0.2 &&
      height < 10
    )
      onModelHeight?.(Math.round(height * 100) / 100);

    if (!orbitControls || frameRef.current || box.isEmpty()) return;
    const scale = scene.scale.x || 1;
    const worldSize = box.getSize(new THREE.Vector3());
    const size = worldSize.clone().divideScalar(scale);
    if (!(size.y > 0.1) || !Number.isFinite(size.y)) return;
    // 旋转轴心用身体中轴（hips 的 x/z），不用包围盒中心：
    // 长后发 / 尾巴 / 背包会把包围盒中心拉到身后，左右旋转就变成绕一根看不见的轴公转
    let axis: { x: number; z: number } | null = null;
    if (vrm?.humanoid) {
      const hips = vrm.humanoid.getRawBoneNode('hips');
      if (hips) {
        const point = hips.getWorldPosition(new THREE.Vector3());
        if (Number.isFinite(point.x) && Number.isFinite(point.z)) {
          axis = { x: point.x, z: point.z };
        }
      }
    }
    if (!axis) {
      // 模型根节点（脚底中心）就是标准的转轴位置，hips 拿不到时用它兜底
      const root = scene.getWorldPosition(new THREE.Vector3());
      if (Number.isFinite(root.x) && Number.isFinite(root.z)) {
        axis = { x: root.x, z: root.z };
      }
    }
    const pivot = orbitPivot(box, axis);
    const perspective = camera as THREE.PerspectiveCamera;
    const distance =
      frameDistance({
        // 旋转模型时横向可能露出进深方向，取水平两轴里更大的一边
        width: Math.max(size.x, size.z),
        height: size.y,
        fovDeg: perspective.isPerspectiveCamera ? perspective.fov : 32,
        aspect: perspective.isPerspectiveCamera ? perspective.aspect : 1,
      }) * scale;
    const direction = new THREE.Vector3(...VIEW_DIRECTION).normalize();
    camera.position.copy(pivot).addScaledVector(direction, distance);
    orbitControls.target.copy(pivot);
    camera.lookAt(pivot);
    orbitControls.update();
    frameRef.current = { center: pivot.clone().divideScalar(scale) };
  }, [scene, vrm, orbitControls, camera, onModelHeight]);

  // 头像高度：整体缩放模型（脚底仍在原点）
  useEffect(() => {
    if (!scene) return;
    scene.scale.setScalar(modelScale);
  }, [scene, modelScale]);

  // 高度缩放只让观察目标跟随模型中心（保持旋转支点在模型身上），不改变相机距离：
  // 如果这里跟着重新取景，拖高度滑杆时模型屏幕尺寸不变，看起来像没生效
  useEffect(() => {
    const frame = frameRef.current;
    if (!orbitControls || !frame) return;
    orbitControls.target.copy(frame.center).multiplyScalar(modelScale);
    orbitControls.update();
  }, [orbitControls, modelScale]);

  // 等上方的机位初始化完成，在不透明遮罩下预热。隐藏 scene 会跳过可见材质的编译。
  const warmupFrame = useRef<number | null>(null);
  useEffect(() => {
    if (!orbitControls) return;
    let cancelled = false;
    void (async () => {
      try {
        await gl3.compileAsync(scene, camera);
      } catch {
        // 编译失败不阻塞显示，首帧再触发一次懒编译
      }
      if (!cancelled) warmupFrame.current = gl3.info.render.frame;
    })();
    return () => {
      cancelled = true;
      warmupFrame.current = null;
    };
  }, [scene, gl3, camera, orbitControls]);

  useFrame((_, rawDelta) => {
    // useFrame 在绘制之前执行，等预热后的画面已实际绘制再撤下遮罩。
    if (
      warmupFrame.current !== null &&
      gl3.info.render.frame > warmupFrame.current
    ) {
      warmupFrame.current = null;
      onReady?.();
    }
    const delta = Math.min(rawDelta, 0.1);

    const stack = mode === 'stack';
    if (!stack && clip && controls.playing && clip.duration > 0) {
      controls.time = (controls.time + delta) % clip.duration;
    }
    input.current?.update();
    const stats = stack
      ? instance.updateStack(delta, humanoidUpdate)
      : instance.updateClip(delta, humanoidUpdate, clip, controls.time);
    input.current?.finish(delta);

    // 每帧推进动画，只有上报时才复制参数和各层状态。
    const clock = reportRef.current;
    const now = performance.now();
    overlay.current?.update(now);
    if (clock.time < 0) {
      clock.time = now;
      return;
    }
    clock.frames++;
    const elapsed = now - clock.time;
    if (elapsed < 400) return;
    const fps = (clock.frames * 1000) / elapsed;
    clock.time = now;
    clock.frames = 0;
    if (!stack) {
      onStats({
        ...stats,
        fps,
        composited: stats.applied,
        ticked: 0,
        time: controls.time,
      });
      return;
    }
    const snapshot = animator.snapshot();
    onStats({
      fps,
      applied: stats.applied,
      missingNode: stats.missingNode,
      missingMorph: stats.missingMorph,
      missingMaterial: stats.missingMaterial,
      composited: snapshot.composited,
      ticked: snapshot.ticked,
      time: 0,
      constraints: snapshot.constraints,
      layers: snapshot.layers.map((layer) => ({
        index: layer.index,
        name: layer.name,
        playable: layer.playable,
        weight: layer.weight,
        state: layer.stateName,
        normalized: layer.normalized,
        progress: layer.transition ? layer.transition.progress : null,
        mask: layer.mask,
        contributing: layer.contributing,
      })),
      playables: snapshot.playables,
      params: snapshot.params,
    });
  });

  return <primitive object={scene} dispose={null} />;
}

/**
 * Canvas 的错误边界。three 的加载失败（VRM 404、解析失败、上下文丢失）
 * 会以渲染期异常冒上来，这里接住并交给壳层显示重试按钮；
 * 重试靠壳层换 `key` 重建整棵 Canvas。
 */
class CanvasBoundary extends Component<
  { children: ReactNode; onError?: (message: string) => void },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.warn('[model] canvas failed:', error);
    this.props.onError?.(
      error instanceof Error ? error.message : String(error)
    );
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export function LabCanvas({
  interactionDebug,
  interactionMode,
  bundle,
  url,
  onLoadStage,
  clipKey,
  controls,
  mode,
  humanoidUpdate,
  modelScale = 1,
  onStats,
  onAnimator,
  onModelHeight,
  onReady,
  onModelLoaded,
  onLoadError,
}: {
  interactionDebug: InteractionDebug | null;
  interactionMode: InteractionMode;
  bundle: AvatarBundle;
  url: string;
  onLoadStage: ReportLoad;
  clipKey: string | null;
  controls: LabControls;
  mode: LabMode;
  humanoidUpdate: boolean;
  /** 头像缩放（高度 / 原始身高）；1 = 原始大小 */
  modelScale?: number;
  onStats: (stats: LabStats) => void;
  onAnimator?: (
    animator: Animator | null,
    audit?: LabInstance['audit']
  ) => void;
  /** 模型原始身高（米），载入后量一次 */
  onModelHeight?: (height: number) => void;
  onReady?: () => void;
  onModelLoaded?: () => void;
  onLoadError?: (message: string) => void;
}) {
  return (
    <CanvasBoundary onError={onLoadError}>
      <Canvas
        camera={{ position: [0, 1.45, 3.2], fov: 32, near: 0.05, far: 60 }}
        dpr={[1, 2]}
        gl={{ antialias: true, alpha: true }}
        onCreated={({ gl, camera }) => {
          gl.toneMapping = THREE.ACESFilmicToneMapping;
          gl.toneMappingExposure = 1.05;
          camera.lookAt(0, 1.1, 0);
        }}
      >
        <ambientLight intensity={0.35} />
        <directionalLight position={[2.2, 4, 3]} intensity={1.4} />
        <directionalLight
          position={[-2.5, 2, -2]}
          intensity={0.5}
          color="#c8d8ff"
        />
        <Scene
          interactionDebug={interactionDebug}
          interactionMode={interactionMode}
          bundle={bundle}
          url={url}
          onLoadStage={onLoadStage}
          onLoadError={onLoadError}
          clipKey={clipKey}
          controls={controls}
          mode={mode}
          humanoidUpdate={humanoidUpdate}
          modelScale={modelScale}
          onStats={onStats}
          onAnimator={onAnimator}
          onModelHeight={onModelHeight}
          onReady={onReady}
          onModelLoaded={onModelLoaded}
        />
        <OrbitControls
          makeDefault
          enableDamping
          minDistance={0.25}
          maxDistance={20}
        />
      </Canvas>
    </CanvasBoundary>
  );
}
