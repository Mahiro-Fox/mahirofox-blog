'use client';

import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import type { RefObject } from 'react';
import type { ShaderMaterial } from 'three';
import type { AuroraParams, AuroraViewState } from '../presets';
import {
  auroraFragmentShader,
  auroraVertexShader,
  createAuroraUniforms,
} from './aurora-shader';

/** 无操作时视角自转速度（弧度/秒） */
const DRIFT_SPEED = 0.06;
/** 单帧最大时间步进，避免标签页切回时时间跳变 */
const MAX_DELTA = 0.1;

const CAMERA = {
  position: [0, 0, 0] as [number, number, number],
  fov: 90,
  near: 0.1,
  far: 100,
};

const GL_OPTIONS = {
  alpha: false,
  antialias: false,
  depth: false,
  stencil: false,
  powerPreference: 'high-performance',
} as const;

interface AuroraCanvasProps {
  params: AuroraParams;
  viewRef: RefObject<AuroraViewState>;
}

/**
 * 帧率节流：R3F 用 demand 模式，只在下面的循环里主动 invalidate 才渲染。
 * 30fps 档能直接把 GPU 占用减半，对集成显卡更友好；页面隐藏时 rAF 自动暂停。
 */
function FramePacer({ fps }: { fps: number }) {
  const invalidate = useThree((state) => state.invalidate);

  useEffect(() => {
    const interval = 1000 / fps;
    let raf = 0;
    let last = 0;

    const loop = (now: number) => {
      if (now - last >= interval) {
        last = now;
        invalidate();
      }
      raf = requestAnimationFrame(loop);
    };

    invalidate();
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [fps, invalidate]);

  return null;
}

function AuroraSky({ params, viewRef }: AuroraCanvasProps) {
  const materialRef = useRef<ShaderMaterial>(null);
  const gl = useThree((state) => state.gl);

  // 只在挂载时创建一次，之后所有参数都通过 uniform 实时同步
  const [uniforms] = useState(() =>
    createAuroraUniforms({
      steps: params.steps,
      iterations: params.iterations,
    })
  );

  // canvas 只负责绘制，指针事件全部交给页面上的拖拽层，避免和 R3F 的事件系统打架
  useEffect(() => {
    const canvas = gl.domElement;
    const previousPointerEvents = canvas.style.pointerEvents;
    canvas.style.pointerEvents = 'none';
    return () => {
      canvas.style.pointerEvents = previousPointerEvents;
    };
  }, [gl]);

  useEffect(() => {
    uniforms.uSteps.value = params.steps;
    uniforms.uIterations.value = params.iterations;
    uniforms.uExposure.value = params.brightness;
    uniforms.uHueFlow.value = params.hueFlow ? 1 : 0;
    const [r, g, b] = params.hue;
    uniforms.uHueOffset.value.set(r, g, b);
  }, [uniforms, params]);

  useFrame(({ camera }, delta) => {
    const material = materialRef.current;
    if (!material) return;

    const view = viewRef.current;
    if (params.autoDrift && !view.dragging) {
      view.targetYaw += delta * DRIFT_SPEED;
    }

    // 指数阻尼跟随目标角，拖拽时不会生硬
    const damp = 1 - Math.exp(-delta * 8);
    view.yaw += (view.targetYaw - view.yaw) * damp;
    view.pitch += (view.targetPitch - view.pitch) * damp;

    // 相机位于球心，用第一人称欧拉角转动视角
    camera.rotation.set(view.pitch, view.yaw, 0, 'YXZ');

    if (!params.paused) {
      material.uniforms.uTime.value += Math.min(delta, MAX_DELTA) * params.speed;
    }
  });

  return (
    <mesh>
      <sphereGeometry args={[1, 64, 64]} />
      <shaderMaterial
        ref={materialRef}
        uniforms={uniforms}
        vertexShader={auroraVertexShader}
        fragmentShader={auroraFragmentShader}
        side={THREE.DoubleSide}
        depthTest={false}
        depthWrite={false}
        toneMapped={false}
      />
    </mesh>
  );
}

/**
 * 极光渲染器（仅在客户端加载）。
 *
 * 相机放在球心、朝向 -Z：球面世界坐标即视线方向，配合 90° 视场正好铺满屏幕。
 * R3F 默认会让相机 lookAt 原点，位置与目标重合会得到退化的视图矩阵，
 * 所以在 onCreated 里显式重置旋转（之后由 AuroraSky 每帧接管）。
 */
export default function AuroraCanvas({ params, viewRef }: AuroraCanvasProps) {
  return (
    <Canvas
      flat
      dpr={params.highResolution ? 1.5 : 1}
      camera={CAMERA}
      frameloop="demand"
      onCreated={({ camera }) => {
        camera.position.set(0, 0, 0);
        camera.rotation.set(0, 0, 0, 'YXZ');
        camera.updateMatrixWorld();
      }}
      gl={GL_OPTIONS}
    >
      <FramePacer fps={params.highFrameRate ? 60 : 30} />
      <AuroraSky params={params} viewRef={viewRef} />
    </Canvas>
  );
}
