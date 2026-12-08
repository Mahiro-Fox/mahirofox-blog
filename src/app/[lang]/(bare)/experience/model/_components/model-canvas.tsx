'use client';

import { enableLilToon } from '@mochiya/three-liltoon';
import { GLTFLilToonExtension } from '@mochiya/three-liltoon/gltf';
import { ContactShadows, Grid, OrbitControls } from '@react-three/drei';
import { Canvas, useFrame, useLoader, useThree } from '@react-three/fiber';
import { Suspense, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { ComponentRef } from 'react';

/** 注册 lilToon 的 glTF 扩展；函数放模块顶层，保证 useLoader 的缓存键稳定 */
const extendLoader = (loader: GLTFLoader) => {
  loader.register((parser) => new GLTFLilToonExtension(parser));
};

export interface ModelCanvasProps {
  modelUrl: string;
  /** 模型朝向修正，默认按 VRM 的 -Z 转 180° */
  rotationY?: number;
  autoRotate: boolean;
  showGrid: boolean;
  resetSignal: number;
  onReady: () => void;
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
  autoRotate,
  showGrid,
  resetSignal,
  onReady,
}: ModelCanvasProps) {
  const { scene } = useLoader(GLTFLoader, modelUrl, extendLoader);
  const camera = useThree((state) => state.camera) as THREE.PerspectiveCamera;
  const controlsRef = useRef<ComponentRef<typeof OrbitControls>>(null);
  /** 首次加载时的包围盒，重置视角时复用它，避免基于已位移的场景重复计算 */
  const boundsRef = useRef<THREE.Box3 | null>(null);
  const [metrics, setMetrics] = useState({ height: 1.6 });

  // 模型落地：修正朝向、居中到原点、脚底贴到 y=0，然后按包围盒自动取景
  useEffect(() => {
    scene.rotation.y = rotationY;
    if (!boundsRef.current) {
      boundsRef.current = new THREE.Box3().setFromObject(scene);
    }
    const box = boundsRef.current;
    if (box.isEmpty()) return;

    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const height = Math.max(size.y, 0.001);
    const spread = Math.max(size.x, size.z, 0.001);

    scene.position.set(-center.x, -box.min.y, -center.z);

    const fov = THREE.MathUtils.degToRad(camera.fov);
    const distance =
      (Math.max(height, spread) / (2 * Math.tan(fov / 2))) * 1.35;
    camera.position.set(0, height * 0.52, distance);
    camera.near = Math.max(0.01, distance / 200);
    camera.far = distance * 20;
    camera.updateProjectionMatrix();

    setMetrics({ height });
  }, [scene, camera, resetSignal, rotationY]);

  // OrbitControls 的观察中心指向模型中心，而不是世界原点（脚底）
  const needsRecenter = useRef(true);
  useEffect(() => {
    needsRecenter.current = true;
  }, [metrics, resetSignal]);

  useFrame(() => {
    if (!needsRecenter.current) return;
    const controls = controlsRef.current;
    if (!controls) return;
    controls.target.set(0, metrics.height * 0.5, 0);
    controls.minDistance = metrics.height * 0.4;
    controls.maxDistance = metrics.height * 6;
    controls.update();
    needsRecenter.current = false;
  });

  useEffect(() => {
    onReady();
  }, [onReady]);

  return (
    <>
      <primitive object={scene} />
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
      <ContactShadows
        position={[0, 0.002, 0]}
        scale={metrics.height * 1.8}
        blur={2.6}
        opacity={0.45}
        far={metrics.height}
        frames={1}
      />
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
