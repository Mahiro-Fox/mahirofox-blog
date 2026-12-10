'use client';

import { enableLilToon } from '@mochiya/three-liltoon';
import { enableLilToonVRM } from '@mochiya/three-liltoon/vrm';
import {
  VRMLoaderPlugin,
  type VRM,
  type VRMHumanBoneName,
} from '@pixiv/three-vrm';
import {
  createVRMAnimationClip,
  VRMAnimationLoaderPlugin,
  type VRMAnimation,
} from '@pixiv/three-vrm-animation';
import { ContactShadows, Grid, OrbitControls } from '@react-three/drei';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import type { ViewerPart } from '../models';
import {
  Suspense,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ComponentRef } from 'react';

/** 模型 + 动画的解析结果 */
interface LoadedModel {
  scene: THREE.Group;
  vrm: VRM | null;
  clips: THREE.AnimationClip[];
}

/** 解析结果按「模型 + 动画」缓存，切换模型回来不重复下载；下载进度通过回调透给加载层 */
const modelCache = new Map<string, Promise<LoadedModel>>();

/** 表情权重渐变的时间常数（秒），接近 Unity 里 blendshape 过渡的手感 */
const MORPH_TRANSITION_SECONDS = 0.02;

/** 每个 renderer 只建一个 KTX2Loader，转码器与 worker 池复用 */
const ktx2Loaders = new WeakMap<THREE.WebGLRenderer, KTX2Loader>();

function getKTX2Loader(gl: THREE.WebGLRenderer) {
  let loader = ktx2Loaders.get(gl);
  if (!loader) {
    // 转码器自托管在 public/basis/，不依赖外部 CDN
    loader = new KTX2Loader().setTranscoderPath('/basis/').detectSupport(gl);
    ktx2Loaders.set(gl, loader);
  }
  return loader;
}

function loadModel(
  url: string,
  animationUrls: string[] | undefined,
  gl: THREE.WebGLRenderer,
  onProgress?: (ratio: number) => void
): Promise<LoadedModel> {
  const cacheKey = `${url}|${animationUrls?.join(',') ?? ''}`;
  const cached = modelCache.get(cacheKey);
  if (cached) return cached;

  const promise = (async () => {
    const loader = new GLTFLoader();
    // VRM 插件同时接管普通 glTF 的 lilToon 材质，替代单独的 GLTFLilToonExtension
    loader.register((parser) => enableLilToonVRM(new VRMLoaderPlugin(parser)));
    loader.register((parser) => new VRMAnimationLoaderPlugin(parser));
    // 支持资源流水线转出的 KTX2 贴图与 meshopt 压缩几何
    loader.setKTX2Loader(getKTX2Loader(gl));
    loader.setMeshoptDecoder(MeshoptDecoder);

    const gltf = await loader.loadAsync(url, (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress?.(event.loaded / event.total);
      }
    });
    const vrm = (gltf.userData.vrm as VRM | undefined) ?? null;
    const scene = vrm?.scene ?? gltf.scene;

    // 蒙皮网格的包围球固定在绑定姿势，动画把身体挪走后（Crouching / Prone）
    // 相机一贴近，包围球就滑出视锥，脸和眼睛会被整块误剔除。
    // 角色始终在视野里，这里直接关掉蒙皮网格的视锥剔除。
    scene.traverse((object) => {
      if ((object as THREE.SkinnedMesh).isSkinnedMesh) {
        object.frustumCulled = false;
      }
    });

    // .vrma 只有人形骨骼，要靠 VRM 的 humanoid 重定向到模型骨骼；多段动画可切换
    const clips: THREE.AnimationClip[] = [];
    if (vrm) {
      for (const animationUrl of animationUrls ?? []) {
        const animationGltf = await loader.loadAsync(animationUrl);
        const animations =
          (animationGltf.userData.vrmAnimations as
            | VRMAnimation[]
            | undefined) ?? [];
        if (!animations[0]) continue;

        clips.push(createVRMAnimationClip(animations[0], vrm));
      }
    }

    return { scene, vrm, clips };
  })();

  // 失败时清掉缓存，允许重新点击重试
  promise.catch(() => modelCache.delete(cacheKey));
  modelCache.set(cacheKey, promise);
  return promise;
}

/** 收集模型用到的全部贴图（含 RawShaderMaterial 的 uniforms），用于分帧预热上传 */
function collectModelTextures(root: THREE.Object3D) {
  const textures = new Set<THREE.Texture>();
  const add = (value: unknown) => {
    if ((value as THREE.Texture | undefined)?.isTexture) {
      textures.add(value as THREE.Texture);
    }
  };

  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    const materials = Array.isArray(mesh.material)
      ? mesh.material
      : [mesh.material];
    for (const material of materials) {
      if (!material) continue;
      for (const value of Object.values(material)) add(value);
      const uniforms = (material as THREE.ShaderMaterial).uniforms;
      if (uniforms) {
        for (const uniform of Object.values(uniforms)) add(uniform?.value);
      }
    }
  });

  return [...textures];
}

/** VRMSpringBoneJoint 里拾取需要的字段，避免依赖它的完整类型 */
interface SpringJoint {
  bone: THREE.Object3D;
  child: THREE.Object3D | null;
  settings: { hitRadius: number };
}

interface InteractiveChain {
  joints: SpringJoint[];
}

/** three-vrm 把尾巴位置存在私有字段里，拖拽要同时读写这份弹簧状态 */
interface SpringJointState extends SpringJoint {
  center: THREE.Object3D | null;
  worldSpaceBoneLength: number;
  _currentTail: THREE.Vector3;
  _prevTail: THREE.Vector3;
}

/** 射线到弹簧骨线段的最近距离，阈值取 hitRadius 与最小值中较大者 */
function pickSpringJoint(
  chains: InteractiveChain[],
  raycaster: THREE.Raycaster
) {
  const from = new THREE.Vector3();
  const to = new THREE.Vector3();
  const closest = new THREE.Vector3();
  let best: {
    joint: SpringJoint;
    point: THREE.Vector3;
    distance: number;
  } | null = null;

  for (const chain of chains) {
    for (const joint of chain.joints) {
      joint.bone.getWorldPosition(from);
      if (joint.child) joint.child.getWorldPosition(to);
      else to.copy(from);

      const distance = Math.sqrt(
        raycaster.ray.distanceSqToSegment(from, to, undefined, closest)
      );
      if (distance > Math.max(joint.settings.hitRadius, 0.04)) continue;
      if (best && distance >= best.distance) continue;
      best = { joint, point: closest.clone(), distance };
    }
  }

  return best;
}

export interface ModelCanvasProps {
  modelUrl: string;
  /** VRMA 动画地址列表（仅 VRM 模型生效） */
  animationUrls?: string[];
  /** 当前播放的动画下标，切换时按权重淡入淡出 */
  animationIndex?: number;
  /** 当前动画的表情权重（VRM expression 名 → 0~1），见 ViewerAnimation.expressions */
  expressions?: Record<string, number>;
  /** 表情面板勾选的 morph 权重（morph 名 → 0~1），直接写 mesh.morphTargetInfluences */
  morphs?: Record<string, number>;
  /** 模型加载完成后回传全部 morph 名称，供表情面板列出 */
  onMorphsAvailable?: (names: string[]) => void;
  /** 模型朝向修正；不配置时按 VRM 版本自动判断，普通 glTF 沿用 180° */
  rotationY?: number;
  /** 取景与旋转圆心的参考节点名，见 ViewerModel.pivotNode */
  pivotNode?: string;
  /** 开启弹簧骨拖拽；开启期间相机旋转被禁用 */
  interactive?: boolean;
  /** 可拖拽的弹簧骨链根名前缀，见 ViewerModel.interactiveChains */
  interactiveChains?: string[];
  /** 可显示/隐藏的部件，见 ViewerModel.parts */
  parts?: ViewerPart[];
  /** 当前被隐藏的部件 id */
  hiddenParts?: string[];
  /** 非 humanoid 骨骼的额外旋转（Unity localEulerAngles，度），用于还原头发等动画 */
  boneRotations?: Record<string, [number, number, number]>;
  /** GLB 下载进度（0~1） */
  onProgress?: (ratio: number) => void;
  autoRotate: boolean;
  showGrid: boolean;
  resetSignal: number;
  onReady: () => void;
}

/** VRM 1.0 面向 +Z、0.x 面向 -Z；普通 glTF 沿用旧的 180° 修正 */
function resolveRotationY(vrm: VRM | null, rotationY: number | undefined) {
  if (rotationY !== undefined) return rotationY;
  if (vrm) return vrm.meta.metaVersion === '0' ? Math.PI : 0;
  return Math.PI;
}

/**
 * 取配置节点的中心作为旋转/取景圆心：VRM 先走 humanoid 骨骼表，
 * 普通 glTF 按名字找；节点带网格时用其包围盒中心，纯骨骼节点直接用世界坐标。
 * 找不到返回 null，由调用方兜底。
 */
function resolvePivotCenter(
  scene: THREE.Object3D,
  nodeName: string | undefined,
  vrm: VRM | null
): THREE.Vector3 | null {
  if (!nodeName) return null;

  // VRM 的标准 humanoid 骨骼名不受导出命名影响，优先用它
  const bone = vrm?.humanoid.getRawBoneNode(
    nodeName.toLowerCase() as VRMHumanBoneName
  );
  if (bone) return bone.getWorldPosition(new THREE.Vector3());

  const keyword = nodeName.toLowerCase();
  const nodes: THREE.Object3D[] = [];
  scene.traverse((object) => nodes.push(object));
  const node =
    nodes.find((item) => item.name.toLowerCase() === keyword) ??
    nodes.find((item) => item.name.toLowerCase().includes(keyword));
  if (!node) return null;

  const box = new THREE.Box3().setFromObject(node);
  return box.isEmpty()
    ? node.getWorldPosition(new THREE.Vector3())
    : box.getCenter(new THREE.Vector3());
}

/** 包围盒八个角到某点的最远距离，用作取景球半径 */
function farthestCornerDistance(box: THREE.Box3, point: THREE.Vector3) {
  let radius = 0;
  for (const x of [box.min.x, box.max.x]) {
    for (const y of [box.min.y, box.max.y]) {
      for (const z of [box.min.z, box.max.z]) {
        radius = Math.max(radius, point.distanceTo(new THREE.Vector3(x, y, z)));
      }
    }
  }
  return radius;
}

/** 从 lilToon 材质里尽量取出基础色贴图，供降级材质使用 */
function pickBaseColorTexture(material: THREE.Material) {
  const source = material as THREE.MeshStandardMaterial & {
    uniforms?: Record<string, { value?: unknown }>;
  };
  const uniforms = source.uniforms ?? {};
  const candidates = [
    source.map,
    uniforms._MainTex?.value,
    uniforms._BaseMap?.value,
    uniforms._BaseColorMap?.value,
  ];
  return (
    candidates.find((value): value is THREE.Texture =>
      Boolean((value as THREE.Texture | undefined)?.isTexture)
    ) ?? null
  );
}

/** lilToon 材质降级为 MeshBasicMaterial：只保留贴图与透明度，保证模型至少可见 */
function toBasicMaterial(material: THREE.Material) {
  const source = material as THREE.MeshStandardMaterial & {
    uniforms?: Record<string, { value?: unknown }>;
  };
  const baseColor = source.uniforms?._BaseColor?.value;
  return new THREE.MeshBasicMaterial({
    map: pickBaseColorTexture(material),
    color:
      baseColor instanceof THREE.Color ? baseColor.clone() : new THREE.Color(0xffffff),
    transparent: source.transparent,
    opacity: source.opacity,
    side: source.side,
    alphaTest: source.alphaTest,
    depthWrite: source.depthWrite,
    depthTest: source.depthTest,
    vertexColors: source.vertexColors,
  });
}

/** 渲染失败时把整棵场景换成基础材质，并隐藏 lilToon 自动生成的描边代理网格 */
function replaceLilToonMaterials(root: THREE.Object3D) {
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (mesh.name.includes(':lilToon-')) {
      mesh.visible = false;
      return;
    }
    if (Array.isArray(mesh.material)) {
      mesh.material = mesh.material.map(toBasicMaterial);
    } else if (mesh.material) {
      mesh.material = toBasicMaterial(mesh.material);
    }
  });
}

/**
 * 启用 lilToon 的描边与附加 Pass，每次挂载单独租约，卸载时释放。
 * 部分移动 GPU 的纹理单元/cubemap 上限更低，lilToon 会在 render 阶段直接抛错，
 * 导致渲染循环中断、画布保持透明（看起来像模型没加载）。这里兜底降级为基础材质，
 * 保证模型仍能显示，而不是整块画布空白。
 */
function LilToonRenderer() {
  const gl = useThree((state) => state.gl);

  useEffect(() => {
    const baseRender = gl.render.bind(gl);
    const release = enableLilToon(gl);
    const lilRender = gl.render.bind(gl);
    let recovered = false;

    const renderWithFallback = ((
      scene: THREE.Scene,
      camera: THREE.Camera
    ) => {
      if (recovered) {
        baseRender(scene, camera);
        return;
      }
      try {
        lilRender(scene, camera);
      } catch (error) {
        recovered = true;
        console.error(
          '[viewer] lilToon 渲染失败，已降级为基础材质：',
          error
        );
        release();
        replaceLilToonMaterials(scene);
        gl.render = baseRender;
        baseRender(scene, camera);
      }
    }) as typeof gl.render;

    gl.render = renderWithFallback;
    return () => {
      gl.render = baseRender;
      release();
    };
  }, [gl]);

  return null;
}

function ModelScene({
  modelUrl,
  animationUrls,
  animationIndex = 0,
  expressions,
  morphs,
  interactive = false,
  interactiveChains,
  parts,
  hiddenParts,
  boneRotations,
  onMorphsAvailable,
  rotationY,
  pivotNode,
  onProgress,
  autoRotate,
  showGrid,
  resetSignal,
  onReady,
}: ModelCanvasProps) {
  const gl = useThree((state) => state.gl);
  const camera = useThree((state) => state.camera) as THREE.PerspectiveCamera;
  const rootScene = useThree((state) => state.scene);
  // 解析结果从模块缓存里取，首次下载时把进度回调给加载层
  const { scene, vrm, clips } = use(
    loadModel(modelUrl, animationUrls, gl, onProgress)
  );
  const controlsRef = useRef<ComponentRef<typeof OrbitControls>>(null);
  /** 整个对象的原始包围盒，用来算落地高度与覆盖全部部件的取景半径 */
  const boundsRef = useRef<THREE.Box3 | null>(null);
  /** 取景参数：圆心取参考节点，半径覆盖整个对象（含尾巴等不参与定位的部件） */
  const frameRef = useRef<{ target: THREE.Vector3; radius: number } | null>(
    null
  );
  const [metrics, setMetrics] = useState({ height: 1.6 });
  /** 贴图预上传与着色器编译完成前不显示模型，避免首帧一次性卡住主线程 */
  const [revealed, setRevealed] = useState(false);
  const framedRef = useRef(false);

  // 模型落地：修正朝向、以参考节点居中、脚底贴到 y=0，并预先算好取景参数
  useEffect(() => {
    scene.rotation.y = resolveRotationY(vrm, rotationY);
    // 模型缓存返回的是同一个 scene 实例，二次进入时带着上次的位移，先归零再测量
    scene.position.set(0, 0, 0);
    if (!boundsRef.current) {
      boundsRef.current = new THREE.Box3().setFromObject(scene);
    }
    const wholeBox = boundsRef.current;
    if (wholeBox.isEmpty()) return;

    // 圆心优先取配置节点，取不到（没配 / 名字对不上）就退回整个对象的中心
    const pivot = resolvePivotCenter(scene, pivotNode, vrm);
    const center = pivot ?? wholeBox.getCenter(new THREE.Vector3());
    // 脚底始终按整个对象的最低点落地，尾巴等部件不会让模型悬空
    scene.position.set(-center.x, -wholeBox.min.y, -center.z);

    const height = Math.max(wholeBox.max.y - wholeBox.min.y, 0.001);
    const target = new THREE.Vector3(0, center.y - wholeBox.min.y, 0);
    // 被远离圆心的部件（尾巴等）同样要框进视野，所以半径按整个对象算
    const shiftedWhole = wholeBox.clone().translate(scene.position);
    frameRef.current = {
      target,
      radius: Math.max(farthestCornerDistance(shiftedWhole, target), 0.001),
    };
    setMetrics({ height });
  }, [scene, vrm, rotationY, pivotNode]);

  const mixerRef = useRef<THREE.AnimationMixer | null>(null);
  const actionsRef = useRef<THREE.AnimationAction[]>([]);
  // morph 名 → 各网格上的索引，切换表情时逐帧插值写入
  const morphBindingsRef = useRef<
    Map<string, Array<{ influences: number[]; index: number }>>
  >(new Map());
  // 实际渲染出来的权重与目标权重，两者之间做指数插值
  const renderedMorphsRef = useRef<Record<string, number>>({});
  const targetMorphsRef = useRef(morphs);
  // 骨骼按名字分组（同名的骨骼可能不止一个），附加旋转要逐块覆盖
  const skeletonBonesRef = useRef<Map<string, THREE.Bone[]>>(new Map());
  const boneRotationsRef = useRef(boneRotations);
  // 附加旋转的当前值：弹簧每帧都会重算骨骼，不能直接 slerp 弹簧结果
  const boneRotationCurrentRef = useRef(new WeakMap<THREE.Object3D, THREE.Quaternion>());
  // 没有回正力的弹簧骨（stiffness 与 gravity 都是 0），Unity 里是靠动画/父骨骼带动的
  const staticSpringBonesRef = useRef<THREE.Object3D[]>([]);

  // 可拖拽的弹簧链：按根骨骼名前缀筛选，再沿 joint.child 串成完整链条
  const interactiveChainList = useMemo<InteractiveChain[]>(() => {
    const manager = vrm?.springBoneManager;
    if (!manager || !interactiveChains?.length) return [];

    const joints = Array.from(manager.joints) as unknown as SpringJoint[];
    const childBones = new Set(
      joints
        .map((joint) => joint.child)
        .filter((bone): bone is THREE.Object3D => bone !== null)
    );
    const byBone = new Map(joints.map((joint) => [joint.bone, joint]));

    return joints
      .filter((joint) => !childBones.has(joint.bone))
      .filter((joint) =>
        interactiveChains.some((prefix) => joint.bone.name.includes(prefix))
      )
      .map((root) => {
        const chain: SpringJoint[] = [];
        let current: SpringJoint | undefined = byBone.get(root.bone);
        while (current) {
          chain.push(current);
          current = current.child ? byBone.get(current.child) : undefined;
        }
        return { joints: chain };
      })
      .filter((chain) => chain.joints.length > 1);
  }, [interactiveChains, vrm]);

  const dragRef = useRef<{
    joint: SpringJointState;
    plane: THREE.Plane;
    target: THREE.Vector3;
  } | null>(null);

  /**
   * 拖拽命中的那一节骨骼：把骨骼指向指针，并把指针位置写回弹簧内部尾巴，
   * 这样拖动期间不会被拉回，下面的关节继续摆动，松手后带着惯性回弹。
   */
  const applyChainDrag = useCallback(() => {
    const drag = dragRef.current;
    if (!drag) return;

    const { joint, target } = drag;
    const bone = joint.bone;
    const bonePosition = bone.getWorldPosition(new THREE.Vector3());
    const length = joint.worldSpaceBoneLength || 0.07;

    const center = joint.center;
    if (center) center.updateWorldMatrix(true, false);
    const worldToCenter = center
      ? center.matrixWorld.clone().invert()
      : new THREE.Matrix4();

    // 末节没有 child，尾巴位置直接取弹簧内部状态
    const tailWorld = joint.child
      ? joint.child.getWorldPosition(new THREE.Vector3())
      : joint._currentTail
          .clone()
          .applyMatrix4(center ? center.matrixWorld : new THREE.Matrix4());

    const currentAxis = tailWorld.sub(bonePosition);
    const direction = target.clone().sub(bonePosition);
    if (currentAxis.lengthSq() < 1e-8 || direction.lengthSq() < 1e-8) return;

    const currentWorld = bone.getWorldQuaternion(new THREE.Quaternion());
    const aim = new THREE.Quaternion()
      .setFromUnitVectors(currentAxis.normalize(), direction.normalize())
      .multiply(currentWorld);
    currentWorld.slerp(aim, 0.45);

    const parentWorld = bone.parent
      ? bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert()
      : new THREE.Quaternion();
    bone.quaternion.copy(parentWorld.multiply(currentWorld));
    // 弹簧骨的 bone 是 matrixAutoUpdate=false，必须手动重算矩阵才会生效
    bone.updateMatrix();

    // 保留上一帧尾巴作为速度，松手后会有惯性摆动
    joint._prevTail.copy(joint._currentTail);
    joint._currentTail
      .copy(bonePosition)
      .addScaledVector(direction.normalize(), length)
      .applyMatrix4(worldToCenter);
  }, []);

  // 所有动作一起跑，只让当前下标有权重，切换动画时不用重建 mixer
  useEffect(() => {
    if (!clips.length) return;
    const mixer = new THREE.AnimationMixer(scene);
    const actions = clips.map((clip) => mixer.clipAction(clip).play());
    for (const action of actions) action.setEffectiveWeight(0);
    mixerRef.current = mixer;
    actionsRef.current = actions;

    return () => {
      mixer.stopAllAction();
      mixer.uncacheRoot(scene);
      mixerRef.current = null;
      actionsRef.current = [];
    };
  }, [scene, clips]);

  useEffect(() => {
    actionsRef.current.forEach((action, index) => {
      action.setEffectiveWeight(index === animationIndex ? 1 : 0);
    });
  }, [animationIndex, clips]);

  // 把面板的目标权重逐帧插值到模型，切换预设时不再瞬间跳变
  const applyMorphTransition = useCallback((delta: number) => {
    const targets = targetMorphsRef.current;
    const rendered = renderedMorphsRef.current;
    const alpha = 1 - Math.exp(-delta / MORPH_TRANSITION_SECONDS);

    for (const [name, bindings] of morphBindingsRef.current) {
      const target = targets?.[name] ?? 0;
      const current = rendered[name] ?? 0;
      const next =
        Math.abs(target - current) < 0.001
          ? target
          : current + (target - current) * alpha;
      if (next === current) continue;

      rendered[name] = next;
      for (const binding of bindings) {
        binding.influences[binding.index] = next;
      }
    }
  }, []);

  // 还原 VRMA 导出时被迫删除的非 humanoid 骨骼动画（如头发）：
  // 用 Unity 的 localEulerAngles 覆盖骨骼局部旋转，注意坐标系的轴要翻符号
  const applyBoneRotations = useCallback((delta: number) => {
    const config = boneRotationsRef.current;
    if (!config) return;

    const alpha = 1 - Math.exp(-delta / MORPH_TRANSITION_SECONDS);

    for (const [name, euler] of Object.entries(config)) {
      const bones = skeletonBonesRef.current.get(name);
      if (!bones) continue;

      const unity = new THREE.Quaternion().setFromEuler(
        new THREE.Euler(
          THREE.MathUtils.degToRad(euler[0]),
          THREE.MathUtils.degToRad(euler[1]),
          THREE.MathUtils.degToRad(euler[2])
        )
      );
      // Unity 左手系 → three 右手系
      unity.set(-unity.x, -unity.y, unity.z, unity.w);

      for (const bone of bones) {
        const rest = bone.userData.restQuaternion as THREE.Quaternion;
        const target = new THREE.Quaternion().multiplyQuaternions(rest, unity);
        // 自己维护当前值：弹簧每帧都会把骨骼写回去，直接 slerp 弹簧结果永远到不了目标
        const current =
          boneRotationCurrentRef.current.get(bone) ?? bone.quaternion.clone();
        current.slerp(target, alpha);
        boneRotationCurrentRef.current.set(bone, current);
        bone.quaternion.copy(current);
        bone.updateMatrix();
      }
    }
  }, []);

  // 没有回正力的弹簧骨保持绑定姿势的局部旋转，效果等同于 Unity 里"未被动画驱动、跟随父骨骼"
  const holdStaticSpringBones = useCallback(() => {
    for (const bone of staticSpringBonesRef.current) {
      const rest = bone.userData.restQuaternion as THREE.Quaternion | undefined;
      if (!rest) continue;
      bone.quaternion.copy(rest);
      bone.updateMatrix();
    }
  }, []);

  useFrame((_, delta) => {
    mixerRef.current?.update(delta);
    vrm?.update(delta);
    // 表情向目标权重渐变，切换预设时不再瞬间跳变
    applyMorphTransition(delta);
    // 无回正力的弹簧骨先回到绑定姿势，避免世界坐标漂移
    holdStaticSpringBones();
    // 头发等非 humanoid 骨骼的附加旋转，要放在弹簧模拟之后
    applyBoneRotations(delta);
    // 弹簧算完再覆盖拖拽的链根，保证拖动优先
    applyChainDrag();
  });

  // 表情跟随当前动画：先清掉上一段动画的权重，再应用这一段配置的表情
  useEffect(() => {
    const manager = vrm?.expressionManager;
    if (!manager) return;
    for (const expression of manager.expressions) {
      manager.setValue(expression.expressionName, 0);
    }
    for (const [name, weight] of Object.entries(expressions ?? {})) {
      manager.setValue(name, weight);
    }
  }, [vrm, expressions]);

  // 按部件配置切换显隐：只改 visible，节点和骨骼仍留在场景里，动画不受影响。
  // 不能用 getObjectByName：VRM 里骨骼与网格可能同名（Eku 既有 Tail 骨骼也有 Tail 网格），
  // 它只返回先遍历到的骨骼。另外 GLTFLoader 会给重名节点加后缀（网格实际叫 Tail_1），
  // 原始名字保存在 userData.name，所以两个都要比对。
  useEffect(() => {
    for (const part of parts ?? []) {
      const visible = !hiddenParts?.includes(part.id);
      for (const name of part.nodes) {
        scene.traverse((object) => {
          if (object.name === name || object.userData?.name === name) {
            object.visible = visible;
          }
        });
      }
    }
  }, [scene, parts, hiddenParts]);

  // 记录骨骼与绑定姿势旋转；场景会被缓存复用，restQuaternion 只记第一次
  useEffect(() => {
    const bones = new Map<string, THREE.Bone[]>();
    scene.traverse((object) => {
      if (!(object as THREE.Bone).isBone) return;
      const bone = object as THREE.Bone;
      bone.userData.restQuaternion ??= bone.quaternion.clone();
      const list = bones.get(bone.name) ?? [];
      list.push(bone);
      bones.set(bone.name, list);
    });
    skeletonBonesRef.current = bones;
  }, [scene]);

  useEffect(() => {
    boneRotationsRef.current = boneRotations;
  }, [boneRotations]);

  // 收集自身没有任何回正力的弹簧关节：它们在世界坐标里不会归位，切换姿势时头发会"漂"在原地
  useEffect(() => {
    if (!vrm) return;
    const bones: THREE.Object3D[] = [];
    for (const joint of vrm.springBoneManager?.joints ?? []) {
      const { stiffness, gravityPower } = joint.settings;
      if (stiffness === 0 && gravityPower === 0) bones.push(joint.bone);
    }
    staticSpringBonesRef.current = bones;
  }, [vrm]);

  // 模型加载后建立 morph 名称 → 网格索引的映射，并把名称交给上层面板
  useEffect(() => {
    const bindings = new Map<
      string,
      Array<{ influences: number[]; index: number }>
    >();
    const names: string[] = [];

    scene.traverse((object) => {
      const mesh = object as THREE.Mesh;
      const dictionary = mesh.morphTargetDictionary;
      const influences = mesh.morphTargetInfluences;
      if (!dictionary || !influences) return;

      for (const [name, index] of Object.entries(dictionary)) {
        // vrc.* 由 VRM expressionManager 驱动，这里不能再写
        if (name.startsWith('vrc.')) continue;
        const list = bindings.get(name);
        if (list) list.push({ influences, index });
        else {
          bindings.set(name, [{ influences, index }]);
          names.push(name);
        }
      }
    });

    morphBindingsRef.current = bindings;
    renderedMorphsRef.current = {};
    onMorphsAvailable?.(names);
  }, [scene, onMorphsAvailable]);

  // 面板勾选 / 预设只更新目标值，实际权重交给 applyMorphTransition 逐帧插值
  useEffect(() => {
    targetMorphsRef.current = morphs;
  }, [morphs]);

  // 互动模式下的指针拾取与拖拽：只对弹簧骨链做射线检测，不碰蒙皮网格
  useEffect(() => {
    if (!interactive || interactiveChainList.length === 0) return;

    const canvas = gl.domElement;
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();

    const updateRay = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      pointer.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1
      );
      raycaster.setFromCamera(pointer, camera);
    };

    const handlePointerDown = (event: PointerEvent) => {
      updateRay(event);
      scene.updateMatrixWorld(true);
      const hit = pickSpringJoint(interactiveChainList, raycaster);
      if (!hit) return;

      const normal = camera.getWorldDirection(new THREE.Vector3());
      dragRef.current = {
        joint: hit.joint as SpringJointState,
        plane: new THREE.Plane().setFromNormalAndCoplanarPoint(
          normal,
          hit.point
        ),
        target: hit.point.clone(),
      };
      canvas.setPointerCapture(event.pointerId);
      canvas.style.cursor = 'grabbing';
    };

    const handlePointerMove = (event: PointerEvent) => {
      updateRay(event);
      const drag = dragRef.current;
      if (drag) {
        const point = new THREE.Vector3();
        if (raycaster.ray.intersectPlane(drag.plane, point)) {
          drag.target.copy(point);
        }
        return;
      }
      canvas.style.cursor = pickSpringJoint(interactiveChainList, raycaster)
        ? 'grab'
        : 'default';
    };

    const handlePointerUp = (event: PointerEvent) => {
      if (!dragRef.current) return;
      dragRef.current = null;
      if (canvas.hasPointerCapture(event.pointerId)) {
        canvas.releasePointerCapture(event.pointerId);
      }
      canvas.style.cursor = 'grab';
    };

    canvas.style.cursor = 'grab';
    canvas.addEventListener('pointerdown', handlePointerDown);
    canvas.addEventListener('pointermove', handlePointerMove);
    canvas.addEventListener('pointerup', handlePointerUp);
    canvas.addEventListener('pointercancel', handlePointerUp);

    return () => {
      canvas.removeEventListener('pointerdown', handlePointerDown);
      canvas.removeEventListener('pointermove', handlePointerMove);
      canvas.removeEventListener('pointerup', handlePointerUp);
      canvas.removeEventListener('pointercancel', handlePointerUp);
      canvas.style.cursor = '';
      dragRef.current = null;
    };
  }, [camera, gl, interactive, interactiveChainList, scene]);

  /**
   * 对齐 Unity Scene 视图的 Frame Selected（按 F）：
   * 把对象整体框进视野、注视本体中心，只平移相机，保留当前观察方向。
   */
  const frameSubject = useCallback(
    (direction?: THREE.Vector3) => {
      const controls = controlsRef.current;
      const frame = frameRef.current;
      if (!controls || !frame) return;

      // 垂直/水平视场角取更窄的一侧，横竖屏都能完整框住
      const vFov = THREE.MathUtils.degToRad(camera.fov);
      const hFov = 2 * Math.atan(Math.tan(vFov / 2) * camera.aspect);
      const distance =
        (frame.radius / Math.sin(Math.min(vFov, hFov) / 2)) * 1.05;

      const dir = (
        direction ?? camera.position.clone().sub(controls.target)
      ).clone();
      if (dir.lengthSq() < 1e-8) dir.set(0, 0.25, 1);
      dir.normalize();

      controls.target.copy(frame.target);
      camera.position.copy(frame.target).addScaledVector(dir, distance);
      camera.near = Math.max(0.01, distance / 200);
      camera.far = distance * 20;
      camera.updateProjectionMatrix();

      controls.minDistance = frame.radius * 0.6;
      controls.maxDistance = frame.radius * 8;
      controls.update();
    },
    [camera]
  );

  // 首次进入固定到正面机位；之后按 F / 重置都按当前朝向重新框住对象
  useEffect(() => {
    if (framedRef.current) return;
    framedRef.current = true;
    frameSubject(new THREE.Vector3(0, 0.06, 1));
  }, [frameSubject]);

  useEffect(() => {
    if (resetSignal === 0) return;
    frameSubject();
  }, [frameSubject, resetSignal]);

  /**
   * 首帧的主要开销是贴图上传和着色器编译，都只能在主线程做（Web Worker 帮不上忙）。
   * 这里把贴图按帧分批上传，再用 compileAsync 走 KHR_parallel_shader_compile，
   * 期间模型保持隐藏、加载遮罩还在，避免界面一次性冻住。
   */
  useEffect(() => {
    const textures = collectModelTextures(scene);
    let index = 0;
    let frame = 0;
    let disposed = false;

    const uploadNext = () => {
      if (disposed) return;
      for (let i = 0; i < 2 && index < textures.length; i++, index++) {
        gl.initTexture(textures[index]);
      }
      if (index < textures.length) {
        frame = requestAnimationFrame(uploadNext);
        return;
      }
      gl.compileAsync(rootScene, camera).then(() => {
        if (disposed) return;
        setRevealed(true);
        onReady();
      });
    };

    uploadNext();
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
    };
  }, [gl, rootScene, camera, scene, onReady]);

  return (
    <>
      <primitive object={scene} visible={revealed} />
      <OrbitControls
        ref={controlsRef}
        makeDefault
        enabled={!interactive}
        autoRotate={autoRotate && !interactive}
        autoRotateSpeed={0.9}
        enableDamping
        dampingFactor={0.08}
        minPolarAngle={0.15}
        maxPolarAngle={Math.PI * 0.56}
        touches={{
          ONE: THREE.TOUCH.ROTATE,
          TWO: THREE.TOUCH.DOLLY_PAN,
        }}
      />
      {/* frames={1} 只烘一次，必须等模型显出来再挂，否则会烘到一张空阴影 */}
      {revealed && (
        <ContactShadows
          position={[0, 0.002, 0]}
          scale={metrics.height * 1.8}
          blur={2.6}
          opacity={0.45}
          far={metrics.height}
          frames={1}
        />
      )}
      {showGrid && (
        <Grid
          position={[0, 0, 0]}
          args={[metrics.height * 12, metrics.height * 12]}
          cellSize={metrics.height / 16}
          cellThickness={0.6}
          cellColor="#232a3a"
          sectionSize={metrics.height / 4}
          sectionThickness={1}
          sectionColor="#3a4560"
          fadeDistance={metrics.height * 4}
          fadeStrength={1.5}
          infiniteGrid
        />
      )}
    </>
  );
}

/** 只在客户端加载的通用模型预览渲染器 */
export default function ModelCanvas(props: ModelCanvasProps) {
  return (
    <Canvas
      dpr={[1, 1.75]}
      camera={{ position: [0, 1.2, 3.4], fov: 32, near: 0.01, far: 100 }}
      gl={{ antialias: true, powerPreference: 'high-performance' }}
      onCreated={({ gl }) => {
        gl.toneMapping = THREE.ACESFilmicToneMapping;
        gl.toneMappingExposure = 1.05;
      }}
    >
      <color attach="background" args={['#0a0c12']} />
      <LilToonRenderer />
      {/* lilToon 把场景里第一盏平行光当作主光 */}
      <ambientLight intensity={0.35} />
      <directionalLight position={[4, 6, 5]} intensity={1.4} />
      <directionalLight
        position={[-5, 3, -4]}
        intensity={0.5}
        color="#9db4ff"
      />
      <Suspense fallback={null}>
        {/* 切换模型时重建场景实例，让包围盒与取景重新计算 */}
        <ModelScene
          key={`${props.modelUrl}|${props.animationUrls?.join(',') ?? ''}`}
          {...props}
        />
      </Suspense>
    </Canvas>
  );
}
