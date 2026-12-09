'use client';

import dynamic from 'next/dynamic';
import { Grid3x3, Loader2, RotateCcw, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { WebGLGuard } from '@/components/shared/webgl-guard';
import { cn } from '@/utils/utils';
import type { ViewerModel } from './models';
import type { LucideIcon } from 'lucide-react';

// three 体积较大且不能参与 SSR，预览器只做客户端懒加载
const ModelCanvas = dynamic(() => import('./_components/model-canvas'), {
  ssr: false,
});

export interface ModelViewerLabels {
  loading: string;
  autoRotate: string;
  grid: string;
  reset: string;
  webglUnsupported: string;
  webglHint: string;
}

interface ModelExperienceProps {
  models: ViewerModel[];
  title: string;
  subtitle: string;
  hint: string;
  labels: ModelViewerLabels;
}

interface ControlButtonProps {
  active?: boolean;
  icon: LucideIcon;
  label: string;
  onClick: () => void;
}

function ControlButton({
  active,
  icon: Icon,
  label,
  onClick,
}: ControlButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12px] backdrop-blur-md transition-colors',
        active
          ? 'border-white/35 bg-white/15 text-white'
          : 'border-white/10 bg-black/35 text-white/60 hover:border-white/25 hover:text-white'
      )}
    >
      <Icon className="size-3.5" />
      {label}
    </button>
  );
}

export function ModelExperience({
  models,
  title,
  subtitle,
  hint,
  labels,
}: ModelExperienceProps) {
  const [activeId, setActiveId] = useState(models[0]?.id ?? '');
  // 当前模型播放的动画下标，切换模型时回到第一段
  const [animationIndex, setAnimationIndex] = useState(0);
  // 默认静止，方便直接观察正面；需要环绕时再手动开启
  const [autoRotate, setAutoRotate] = useState(false);
  const [showGrid, setShowGrid] = useState(true);
  const [resetSignal, setResetSignal] = useState(0);
  const [ready, setReady] = useState(false);
  // GLB 下载进度（0~1），null 表示还没有可用的进度信息
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);

  const activeModel = models.find((model) => model.id === activeId) ?? models[0];
  const handleReady = useCallback(() => setReady(true), []);
  const handleReset = useCallback(() => setResetSignal((value) => value + 1), []);
  const handleProgress = useCallback(
    (ratio: number) => setDownloadProgress(ratio),
    []
  );

  const handleSelect = useCallback(
    (id: string) => {
      if (id === activeId) return;
      setReady(false);
      setDownloadProgress(null);
      setAnimationIndex(0);
      setActiveId(id);
    },
    [activeId]
  );

  // 按 F 聚焦模型（类似 Unity 的 Frame Selected），输入框内不拦截
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'f' && event.key !== 'F') return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target?.isContentEditable ||
        /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName ?? '')
      ) {
        return;
      }
      event.preventDefault();
      handleReset();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleReset]);

  const fallback = (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#0a0c12] px-6 text-center">
      <p className="text-sm text-white/70">{labels.webglUnsupported}</p>
      <p className="text-xs text-white/35">{labels.webglHint}</p>
    </div>
  );

  return (
    <div className="relative h-svh w-full overflow-hidden bg-[#0a0c12]">
      <div className="absolute inset-0">
        <WebGLGuard fallback={fallback}>
          {activeModel && (
            <ModelCanvas
              modelUrl={activeModel.url}
              animationUrls={activeModel.animations?.map(
                (animation) => animation.url
              )}
              animationIndex={animationIndex}
              expressions={
                activeModel.animations?.[animationIndex]?.expressions
              }
              rotationY={activeModel.rotationY}
              pivotNode={activeModel.pivotNode}
              autoRotate={autoRotate}
              showGrid={showGrid}
              resetSignal={resetSignal}
              onProgress={handleProgress}
              onReady={handleReady}
            />
          )}
        </WebGLGuard>
      </div>

      {/* 四周压暗，突出模型 */}
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(120%_90%_at_50%_10%,transparent_40%,rgba(0,0,0,0.6)_100%)]" />

      {!ready && (
        <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-[#0a0c12] text-white/55">
          <Loader2 className="size-6 animate-spin" />
          <span className="text-[11px] tracking-[0.3em] uppercase">
            {labels.loading}
          </span>
          {/* 只反映 GLB 下载；下载完还要贴图上传 + 着色器编译，所以停在 100% 是正常的 */}
          {downloadProgress !== null && (
            <div className="flex items-center gap-2">
              <div
                className="h-1 w-40 overflow-hidden rounded-full bg-white/10"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(downloadProgress * 100)}
              >
                <div
                  className="h-full rounded-full bg-white/60 transition-[width] duration-200"
                  style={{ width: `${Math.round(downloadProgress * 100)}%` }}
                />
              </div>
              <span className="text-[10px] tabular-nums">
                {Math.round(downloadProgress * 100)}%
              </span>
            </div>
          )}
        </div>
      )}

      <section className="pointer-events-none absolute inset-x-0 bottom-0 z-10">
        <div className="bg-gradient-to-t from-black/80 via-black/40 to-transparent px-4 pt-24 pb-6 sm:px-6 lg:px-8">
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="text-[11px] font-medium tracking-[0.35em] text-white/40 uppercase">
                Three.js · lilToon
              </p>
              <h1 className="mt-2 text-3xl font-semibold tracking-tight text-white sm:text-4xl">
                {title}
              </h1>
              <p className="mt-2 max-w-xl text-sm leading-relaxed text-white/60">
                {subtitle}
              </p>
              <p className="mt-3 text-[11px] tracking-wide text-white/35">
                {hint}
              </p>
            </div>

            <div className="flex flex-col items-start gap-3 sm:items-end">
              {activeModel?.animations && activeModel.animations.length > 1 && (
                <div className="pointer-events-auto flex flex-wrap items-center gap-2">
                  {activeModel.animations.map((animation, index) => {
                    const active = index === animationIndex;
                    return (
                      <button
                        key={animation.url}
                        type="button"
                        onClick={() => setAnimationIndex(index)}
                        aria-pressed={active}
                        className={cn(
                          'rounded-full border px-3 py-1.5 text-[12px] backdrop-blur-md transition-colors',
                          active
                            ? 'border-white/35 bg-white/15 text-white'
                            : 'border-white/10 bg-black/35 text-white/60 hover:border-white/25 hover:text-white'
                        )}
                      >
                        {animation.name}
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="pointer-events-auto flex flex-wrap items-center gap-2">
                {models.map((model) => {
                  const active = model.id === activeModel?.id;
                  return (
                    <button
                      key={model.id}
                      type="button"
                      onClick={() => handleSelect(model.id)}
                      aria-pressed={active}
                      className={cn(
                        'rounded-full border px-3 py-1.5 text-[12px] backdrop-blur-md transition-colors',
                        active
                          ? 'border-white/35 bg-white/15 text-white'
                          : 'border-white/10 bg-black/35 text-white/60 hover:border-white/25 hover:text-white'
                      )}
                    >
                      {model.name}
                    </button>
                  );
                })}
              </div>

              <div className="pointer-events-auto flex flex-wrap items-center gap-2">
                <ControlButton
                  active={autoRotate}
                  icon={RotateCw}
                  label={labels.autoRotate}
                  onClick={() => setAutoRotate((value) => !value)}
                />
                <ControlButton
                  active={showGrid}
                  icon={Grid3x3}
                  label={labels.grid}
                  onClick={() => setShowGrid((value) => !value)}
                />
                <button
                  type="button"
                  onClick={handleReset}
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-black/35 px-3 py-1.5 text-[12px] text-white/60 backdrop-blur-md transition-colors hover:border-white/25 hover:text-white"
                >
                  <RotateCcw className="size-3.5" />
                  {labels.reset}
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
