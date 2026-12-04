'use client';

import dynamic from 'next/dynamic';
import { SlidersHorizontal } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { WebGLGuard } from '@/components/shared/webgl-guard';
import { AuroraControls } from './aurora-controls';
import {
  AURORA_DEFAULTS,
  AURORA_PRESETS,
  type AuroraLabels,
  type AuroraParams,
  type AuroraPresetId,
  type AuroraViewState,
} from './presets';

// three 体积较大，且 <Canvas> 参与 SSR 会进入 HTML（存在水合风险），只做客户端懒加载。
const AuroraCanvas = dynamic(() => import('./_components/aurora-canvas'), {
  ssr: false,
});

/** 拖拽灵敏度：每像素转动的弧度 */
const DRAG_YAW_PER_PX = 0.004;
const DRAG_PITCH_PER_PX = 0.003;
/** 垂直视角上限，避免拖到球体两极产生畸变 */
const MAX_PITCH = 0.45;

/** WebGL 不可用时的兜底：保留同样的夜空基调，不让页面出现纯黑空洞 */
const fallback = (
  <div className="absolute inset-0 bg-[#05070f] bg-[radial-gradient(120%_90%_at_50%_0%,#0b3b34_0%,#071a2c_45%,#05070f_100%)]" />
);

interface AuroraExperienceProps {
  title: string;
  subtitle: string;
  hint: string;
  labels: AuroraLabels;
}

export function AuroraExperience({
  title,
  subtitle,
  hint,
  labels,
}: AuroraExperienceProps) {
  const [params, setParams] = useState<AuroraParams>(AURORA_DEFAULTS);
  const [preset, setPreset] = useState<AuroraPresetId | null>('classic');
  const [panelOpen, setPanelOpen] = useState(false);

  const viewRef = useRef<AuroraViewState>({
    yaw: 0,
    pitch: 0,
    targetYaw: 0,
    targetPitch: 0,
    dragging: false,
  });
  const dragLayerRef = useRef<HTMLDivElement>(null);

  // 独立的透明拖拽层：canvas 已设为 pointer-events:none，
  // 事件不会经过 R3F，鼠标和触摸都只作用于这个普通 div。
  useEffect(() => {
    const layer = dragLayerRef.current;
    if (!layer) return;

    let dragging = false;
    let lastX = 0;
    let lastY = 0;

    const handleDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      dragging = true;
      lastX = event.clientX;
      lastY = event.clientY;
      viewRef.current.dragging = true;
      layer.setPointerCapture(event.pointerId);
    };

    const handleMove = (event: PointerEvent) => {
      if (!dragging) return;
      const dx = event.clientX - lastX;
      const dy = event.clientY - lastY;
      lastX = event.clientX;
      lastY = event.clientY;

      const view = viewRef.current;
      view.targetYaw += dx * DRAG_YAW_PER_PX;
      view.targetPitch = Math.max(
        -MAX_PITCH,
        Math.min(MAX_PITCH, view.targetPitch + dy * DRAG_PITCH_PER_PX)
      );
    };

    const handleEnd = (event: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      viewRef.current.dragging = false;
      if (layer.hasPointerCapture(event.pointerId)) {
        layer.releasePointerCapture(event.pointerId);
      }
    };

    layer.addEventListener('pointerdown', handleDown);
    window.addEventListener('pointermove', handleMove, true);
    window.addEventListener('pointerup', handleEnd, true);
    window.addEventListener('pointercancel', handleEnd, true);

    return () => {
      layer.removeEventListener('pointerdown', handleDown);
      window.removeEventListener('pointermove', handleMove, true);
      window.removeEventListener('pointerup', handleEnd, true);
      window.removeEventListener('pointercancel', handleEnd, true);
    };
  }, []);

  const handleParamsChange = useCallback((patch: Partial<AuroraParams>) => {
    setParams((current) => ({ ...current, ...patch }));
    // 手改配色/亮度/速度后就不再算「当前预设」
    if ('hue' in patch || 'brightness' in patch || 'speed' in patch) {
      setPreset(null);
    }
  }, []);

  const handlePreset = useCallback((id: AuroraPresetId) => {
    // 只替换配色相关字段，保留用户调好的性能档位
    setParams((current) => ({ ...current, ...AURORA_PRESETS[id] }));
    setPreset(id);
  }, []);

  const handleReset = useCallback(() => {
    setParams(AURORA_DEFAULTS);
    setPreset('classic');
  }, []);

  return (
    <div className="relative flex h-svh w-full flex-col justify-end overflow-hidden">
      {/* 渲染层：canvas 不接收指针事件 */}
      <div className="absolute inset-0 z-0">
        <WebGLGuard fallback={fallback}>
          <AuroraCanvas params={params} viewRef={viewRef} />
        </WebGLGuard>
      </div>

      {/* 拖拽层：盖在 canvas 之上、文案之下，专门接收上下左右拖拽 */}
      <div
        ref={dragLayerRef}
        aria-hidden
        className="absolute inset-0 z-[5] cursor-grab touch-none active:cursor-grabbing"
      />

      {/* 背景固定为深色夜空，文案颜色不跟随主题，保证浅色主题下也可读 */}
      <section className="pointer-events-none relative z-10 mx-auto w-full max-w-6xl px-4 pb-20 sm:px-6 lg:px-8">
        <p className="text-[11px] font-medium tracking-[0.35em] text-white/40 uppercase">
          Three.js · GLSL
        </p>
        <h1 className="mt-3 text-3xl font-semibold tracking-tight text-white sm:text-4xl">
          {title}
        </h1>
        <p className="mt-3 max-w-xl text-sm leading-relaxed text-white/60">
          {subtitle}
        </p>
        <p className="mt-4 text-[11px] tracking-wide text-white/35">{hint}</p>
      </section>

      <button
        type="button"
        onClick={() => setPanelOpen(true)}
        aria-expanded={panelOpen}
        aria-haspopup="dialog"
        aria-label={labels.title}
        className="group absolute bottom-6 left-4 z-20 inline-flex items-center gap-2 rounded-full border border-white/15 bg-black/35 py-2 pr-4 pl-3 text-[12px] text-white/70 backdrop-blur-md transition-colors hover:border-white/30 hover:text-white sm:left-6"
      >
        <SlidersHorizontal className="size-3.5 transition-transform group-hover:rotate-90" />
        {labels.open}
      </button>

      <AuroraControls
        open={panelOpen}
        onOpenChange={setPanelOpen}
        params={params}
        preset={preset}
        onChange={handleParamsChange}
        onPreset={handlePreset}
        onReset={handleReset}
        labels={labels}
      />
    </div>
  );
}
