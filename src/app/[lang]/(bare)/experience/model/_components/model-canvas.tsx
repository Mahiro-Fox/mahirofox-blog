'use client';

import { enableLilToon } from '@mochiya/three-liltoon';
import { GLTFLilToonExtension } from '@mochiya/three-liltoon/gltf';
import { ContactShadows, Grid, OrbitControls } from '@react-three/drei';
import { Canvas, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { Suspense, use, useCallback, useEffect, useRef, useState } from 'react';
import type { ComponentRef } from 'react';

/** 解析结果按 URL 缓存，切换模型回来不重复下载；下载进度通过回调透给加载层 */
const modelCache = new Map<string, Promise<THREE.Group>>();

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

function loadModelScene(
  url: string,
  gl: THREE.WebGLRenderer,
  onProgress?: (ratio: number) => void
): Promise<THREE.Group> {
  const cached = modelCache.get(url);
  if (cached) return cached;

  const promise = new Promise<THREE.Group>((resolve, reject) => {
    const loader = new GLTFLoader();
    loader.register((parser) => new GLTFLilToonExtension(parser));
    // 支持资源流水线转出的 KTX2 贴图与 meshopt 压缩几何
    loader.setKTX2Loader(getKTX2Loader(gl));
    loader.setMeshoptDecoder(MeshoptDecoder);
    loader.load(
      url,
      (gltf) => resolve(gltf.scene),
      (event) => {
        if (event.lengthComputable && event.total > 0) {
          onProgress?.(event.loaded / event.total);
        }
      },
      reject
    );
  });

  // 失败时清掉缓存，允许重新点击重试
  promise.catch(() => modelCache.delete(url));
  modelCache.set(url, promise);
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

export interface ModelCanvasProps {
  modelUrl: string;
  /** 模型朝向修正，默认按 VRM 的 -Z 转 180° */
  rotationY?: number;
  /** 取景与旋转圆心的参考节点名，见 ViewerModel.pivotNode */
  pivotNode?: string;
  /** GLB 下载进度（0~1） */
  onProgress?: (ratio: number) => void;
  autoRotate: boolean;
  showGrid: boolean;
  resetSignal: number;
  onReady: () => void;
}

/**
 * 取配置节点的中心作为旋转/取景圆心：节点带网格时用其包围盒中心，
 * 纯骨骼节点没有几何体，直接用世界坐标。找不到节点返回 null，由调用方兜底。
 */
function resolvePivotCenter(
  scene: THREE.Object3D,
  nodeName: string | undefined
): THREE.Vector3 | null {
  if (!nodeName) return null;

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

/** 启用 lilToon 的描边与附加 Pass，每次挂载单独租约，卸载时释放 */
function LilToonRenderer() {
  const gl = useThree((state) => state.gl);

  useEffect(() => enableLilToon(gl), [gl]);

  return null;
}

function ModelScene({
  modelUrl,
  rotationY = Math.PI,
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
  const scene = use(loadModelScene(modelUrl, gl, onProgress));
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
    scene.rotation.y = rotationY;
    // 模型缓存返回的是同一个 scene 实例，二次进入时带着上次的位移，先归零再测量
    scene.position.set(0, 0, 0);
    if (!boundsRef.current) {
      boundsRef.current = new THREE.Box3().setFromObject(scene);
    }
    const wholeBox = boundsRef.current;
    if (wholeBox.isEmpty()) return;

    // 圆心优先取配置节点，取不到（没配 / 名字对不上）就退回整个对象的中心
    const pivot = resolvePivotCenter(scene, pivotNode);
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
  }, [scene, rotationY, pivotNode]);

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
        autoRotate={autoRotate}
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
        <ModelScene key={props.modelUrl} {...props} />
      </Suspense>
    </Canvas>
  );
}
