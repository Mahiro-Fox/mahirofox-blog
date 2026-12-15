'use client';

import { enableLilToon } from '@mochiya/three-liltoon';
import { enableLilToonVRM } from '@mochiya/three-liltoon/vrm';
import { VRMLoaderPlugin, type VRM } from '@pixiv/three-vrm';
import { OrbitControls } from '@react-three/drei';
import { Canvas, useFrame, useLoader, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { Component, useEffect, useMemo, useRef } from 'react';
import type { ReactNode } from 'react';
import {
  frameDistance,
  measureVisibleBounds,
  orbitPivot,
  VIEW_DIRECTION,
} from '@/lib/avatar-lab/framing';
import { dropRigidSpringRoots } from '@/lib/avatar-lab/spring-rig';
import { createAnimator, type Animator } from '@/lib/unity-animator/animator';
import { applyActiveDefaults, createBinder } from '@/lib/unity-animator/binder';
import { createBindingTable } from '@/lib/unity-animator/bindings';
import { buildNodeIndex } from '@/lib/unity-animator/bundle';
import type { AvatarBundle, BundleClip } from '@/lib/unity-animator/types';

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
  constraints?: {
    total: number;
    applied: number;
    passes: number;
    missing: string[];
    unsupported: string[];
  };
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

const extendLoader = (loader: GLTFLoader) => {
  loader.register((parser) => enableLilToonVRM(new VRMLoaderPlugin(parser)));
  loader.setCrossOrigin('anonymous');
};

function Scene({
  bundle,
  url,
  clip,
  controls,
  mode,
  humanoidUpdate,
  modelScale,
  onStats,
  onAnimator,
  onModelHeight,
  onReady,
}: {
  bundle: AvatarBundle;
  url: string;
  clip: BundleClip | null;
  controls: LabControls;
  mode: LabMode;
  humanoidUpdate: boolean;
  /** 头像缩放（高度 / 原始身高）；1 = 原始大小 */
  modelScale: number;
  onStats: (stats: LabStats) => void;
  onAnimator?: (animator: Animator | null) => void;
  /** 模型原始身高（米），载入后量一次，给「头像高度」滑杆做默认值 */
  onModelHeight?: (height: number) => void;
  onReady?: () => void;
}) {
  const gl = useLoader(GLTFLoader, url, extendLoader);
  const gl3 = useThree((state) => state.gl);
  const camera = useThree((state) => state.camera);
  // OrbitControls 在 Canvas 里用 makeDefault 注册，这里拿到实例以便定初始机位时同步 target
  const orbitControls = useThree((state) => state.controls) as unknown as {
    target: THREE.Vector3;
    update: () => void;
  } | null;
  const scene = useMemo(() => (gl.scene as THREE.Group) ?? null, [gl]);
  const vrm = (gl.userData.vrm as VRM | undefined) ?? null;

  const table = useMemo(() => createBindingTable(bundle), [bundle]);
  const binder = useMemo(() => {
    if (!scene) return null;
    // 先套 Unity 的默认 active（书默认隐藏），再建 binder：静止值要在改写之后抓
    applyActiveDefaults(buildNodeIndex(scene), bundle.defaults.active);
    return createBinder(buildNodeIndex(scene), table);
  }, [scene, table, bundle]);
  const animator = useMemo(
    () =>
      binder
        ? createAnimator(bundle, binder, {
            // VRChat 客户端的行为：没有动作在播时 Action 播放层权重归 0，
            // 否则半路清 0 会卡在 Prepare standing 并整层盖掉 base。
            // AFK 也走 Action 层（AFK Entering 把权重抬到 1），必须一起算作「动作在播」。
            actionGateParams: ['VRCEmote', 'AFK'],
          })
        : null,
    [binder, bundle]
  );

  const reportRef = useRef({ time: -1, frames: 0 });
  /** 模型未缩放时的包围盒中心；初始机位只定一次，之后只跟着 modelScale 移动观察目标 */
  const frameRef = useRef<{ center: THREE.Vector3 } | null>(null);

  useEffect(() => {
    return enableLilToon(gl3);
  }, [gl3]);

  useEffect(() => {
    if (!animator) return;
    onAnimator?.(animator);
    return () => onAnimator?.(null);
  }, [animator, onAnimator]);

  // 调试台：把场景暴露到 window，方便在控制台 / 自动化里核对渲染状态
  useEffect(() => {
    if (!scene) return;
    (window as Window & { __avatarLab?: unknown }).__avatarLab = {
      scene,
      vrm,
      binder,
      animator,
      gl: gl3,
      camera,
    };
  }, [scene, vrm, binder, animator, gl3, camera]);

  useEffect(() => {
    // 蒙皮网格包围球固定在绑定姿势，蹲下/举手后会被视锥剔除
    scene?.traverse((object) => {
      if ((object as THREE.SkinnedMesh).isSkinnedMesh)
        object.frustumCulled = false;
    });
  }, [scene]);

  useEffect(() => {
    // 运行时接管骨骼：three-vrm 默认每帧把 humanoid 内部姿势回写原始骨骼，
    // 会把 binder 写进去的动画整个盖掉（表现为「applied 在涨、姿势不动」）。
    if (vrm?.humanoid) vrm.humanoid.autoUpdateHumanBones = humanoidUpdate;
  }, [vrm, humanoidUpdate]);

  useEffect(() => {
    // 假弹簧根骨（stiffness 0 且无重力，如 kipfel 的 Hair_Back）：按刚性锚点跟随父骨骼，
    // 不参与模拟；否则骨架整体躺下时尾端留在旧的世界坐标，后发整片被掀起来。
    if (!vrm?.springBoneManager) return;
    dropRigidSpringRoots(vrm.springBoneManager);
  }, [vrm]);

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
    if (height != null && Number.isFinite(height) && height > 0.2 && height < 10)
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

  // 首帧预热：材质 / 着色器程序在遮罩后面先编译好，避免第一帧长卡顿。
  // three 的 compile() 走 traverseVisible，所以不能把 scene 藏起来再编译。
  useEffect(() => {
    if (!scene) return;
    let cancelled = false;
    void (async () => {
      try {
        await gl3.compileAsync(scene, camera);
      } catch {
        // 编译失败不阻塞显示，首帧再触发一次懒编译
      }
      if (!cancelled) onReady?.();
    })();
    return () => {
      cancelled = true;
    };
  }, [scene, gl3, camera, onReady]);

  useFrame((_, rawDelta) => {
    if (!binder) return;
    const delta = Math.min(rawDelta, 0.1);

    // VRM 物理（弹簧骨）必须排在动画之前：`Tail` / `Tail001..` 这类骨头既在弹簧链里
    // 又被动画写（eku 的 `Animal Tail` 层），弹簧后跑会把动画姿势整个算回去，
    // 表现成「状态机切到 Up 了、尾巴纹丝不动」。放前面就是「先让物理算完，再用动画覆盖」，
    // 头发 / 裙摆这些没有动画的照样有物理。
    vrm?.update(delta);

    let report: Omit<LabStats, 'fps'> | null = null;

    if (mode === 'stack') {
      if (!animator) return;
      const stats = animator.update(delta);
      const snapshot = animator.snapshot();
      report = {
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
        playables: snapshot.playables.map((item) => ({ ...item })),
        params: snapshot.params,
      };
    } else if (clip) {
      if (controls.playing && clip.duration > 0) {
        controls.time = (controls.time + delta) % clip.duration;
      }
      const stats = binder.applyClipAt(clip, controls.time);
      report = {
        ...stats,
        composited: stats.applied,
        ticked: 0,
        time: controls.time,
      };
    }

    const clock = reportRef.current;
    clock.frames++;
    const now = performance.now();
    // 首帧只登记起点，不然第一份报告会算出 0 fps
    if (clock.time < 0) clock.time = now;
    if (report && now - clock.time > 400) {
      const fps = (clock.frames * 1000) / (now - clock.time);
      clock.time = now;
      clock.frames = 0;
      onStats({ ...report, fps });
    }
  });

  return scene ? <primitive object={scene} /> : null;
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
    console.warn('[avatar-lab] canvas failed:', error);
    this.props.onError?.(
      error instanceof Error ? error.message : String(error)
    );
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export function LabCanvas({
  bundle,
  url,
  clipKey,
  controls,
  mode,
  humanoidUpdate,
  modelScale = 1,
  onStats,
  onAnimator,
  onModelHeight,
  onReady,
  onLoadError,
}: {
  bundle: AvatarBundle;
  url: string;
  clipKey: string | null;
  controls: LabControls;
  mode: LabMode;
  humanoidUpdate: boolean;
  /** 头像缩放（高度 / 原始身高）；1 = 原始大小 */
  modelScale?: number;
  onStats: (stats: LabStats) => void;
  onAnimator?: (animator: Animator | null) => void;
  /** 模型原始身高（米），载入后量一次 */
  onModelHeight?: (height: number) => void;
  onReady?: () => void;
  onLoadError?: (message: string) => void;
}) {
  const clip = clipKey ? (bundle.clips[clipKey] ?? null) : null;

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
          bundle={bundle}
          url={url}
          clip={clip}
          controls={controls}
          mode={mode}
          humanoidUpdate={humanoidUpdate}
          modelScale={modelScale}
          onStats={onStats}
          onAnimator={onAnimator}
          onModelHeight={onModelHeight}
          onReady={onReady}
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
