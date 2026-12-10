'use client';

import {
  Grid3x3,
  Hand,
  Loader2,
  RotateCcw,
  RotateCw,
  Shirt,
  Smile,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import dynamic from 'next/dynamic';
import { toast } from 'sonner';
import useSWR from 'swr';
import { useCallback, useEffect, useState } from 'react';
import { getExpressionPresets } from '@/actions/app/expression-presets';
import { WebGLGuard } from '@/components/shared/webgl-guard';
import { cn } from '@/utils/utils';
import {
  ExpressionControls,
  type ExpressionLabels,
} from './_components/expression-controls';
import { PartControls, type PartLabels } from './_components/part-controls';
import type { ExpressionPreset, ViewerModel } from './models';

// three 体积较大且不能参与 SSR，预览器只做客户端懒加载
const ModelCanvas = dynamic(() => import('./_components/model-canvas'), {
  ssr: false,
});

export interface ModelViewerLabels {
  mobileHint: string;
  loading: string;
  autoRotate: string;
  grid: string;
  reset: string;
  interact: string;
  webglUnsupported: string;
  webglHint: string;
  expression: ExpressionLabels;
  parts: PartLabels;
}

interface ModelExperienceProps {
  models: ViewerModel[];
  title: string;
  subtitle: string;
  hint: string;
  labels: ModelViewerLabels;
}

/** 表情预设 JSON 是静态资源，直接 fetch 即可 */
const fetchExpressionPresets = (url: string) =>
  fetch(url).then((res) => res.json() as Promise<ExpressionPreset[]>);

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

/**
 * 移动端判定。iPadOS 13+ 的 Safari 会伪装成 Macintosh，
 * 需要配合 maxTouchPoints 才能识别出来。
 */
const isMobileDevice = () => {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  return (
    /Android|iPhone|iPad|iPod|Mobile/i.test(ua) ||
    (navigator.maxTouchPoints > 1 && /Macintosh/i.test(ua))
  );
};

/** 初始隐藏的部件：default 为 false 的部件加载即隐藏，不配置视为显示 */
const resolveDefaultHiddenParts = (model?: ViewerModel) =>
  (model?.parts ?? [])
    .filter((part) => part.defaultShow === false)
    .map((part) => part.id);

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
  // 模型上可用的 morph 列表与当前勾选的权重
  const [morphNames, setMorphNames] = useState<string[]>([]);
  const [morphValues, setMorphValues] = useState<Record<string, number>>({});
  const [expressionOpen, setExpressionOpen] = useState(false);
  // 首次打开表情面板后才解析预设，避免和模型加载抢带宽 / 主线程
  const [presetsRequested, setPresetsRequested] = useState(false);
  const [partsOpen, setPartsOpen] = useState(false);
  const [hiddenParts, setHiddenParts] = useState<string[]>(() =>
    resolveDefaultHiddenParts(models[0])
  );
  // 弹簧骨拖拽模式：开启后相机旋转让位给尾巴/耳朵的拖拽
  const [interactive, setInteractive] = useState(false);
  const [altHeld, setAltHeld] = useState(false);
  // 先等客户端挂载后再判断，避免 SSR 与首帧不一致；移动端直接拦住，不加载模型
  const [isMobile, setIsMobile] = useState<boolean | null>(null);

  useEffect(() => {
    const mobile = isMobileDevice();
    setIsMobile(mobile);
    if (mobile) {
      toast(labels.mobileHint, { id: 'model-mobile-hint', duration: 6000 });
    }
  }, [labels.mobileHint]);

  const activeModel =
    models.find((model) => model.id === activeId) ?? models[0];

  // 优先读 R2 上的 .anim 目录（服务端现场解析），没配置时退回 CDN 上的 JSON；
  // 两者都只在首次打开表情面板后才请求
  // key 里带上 assetsVersion：后台增删 .anim 后版本号变化，缓存自动失效重新解析
  const prefixPresetsKey =
    presetsRequested && activeModel?.expressionPresetsPrefix
      ? ([
          activeModel.expressionPresetsPrefix,
          activeModel.assetsVersion ?? 0,
        ] as const)
      : null;
  const { data: prefixPresets, isLoading: prefixLoading } = useSWR(
    prefixPresetsKey,
    ([prefix]) => getExpressionPresets(prefix),
    { revalidateIfStale: false, revalidateOnFocus: false }
  );
  const { data: urlPresets, isLoading: urlLoading } = useSWR(
    presetsRequested ? activeModel?.expressionPresetsUrl : null,
    fetchExpressionPresets,
    { revalidateIfStale: false, revalidateOnFocus: false }
  );
  const expressionPresets = prefixPresets ?? urlPresets;
  const handleReady = useCallback(() => setReady(true), []);
  const handleReset = useCallback(
    () => setResetSignal((value) => value + 1),
    []
  );
  const handleProgress = useCallback(
    (ratio: number) => setDownloadProgress(ratio),
    []
  );
  const handleMorphNames = useCallback(
    (names: string[]) => setMorphNames(names),
    []
  );
  const handleToggleMorph = useCallback((name: string) => {
    setMorphValues((prev) => ({ ...prev, [name]: prev[name] ? 0 : 1 }));
  }, []);
  const handleClearMorphs = useCallback(() => setMorphValues({}), []);
  const handleTogglePart = useCallback((id: string) => {
    setHiddenParts((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }, []);
  const handleShowAllParts = useCallback(() => setHiddenParts([]), []);
  const handleApplyPreset = useCallback(
    (values: Record<string, number>) => setMorphValues({ ...values }),
    []
  );

  const handleSelect = useCallback(
    (id: string) => {
      if (id === activeId) return;
      setReady(false);
      setDownloadProgress(null);
      setAnimationIndex(0);
      setMorphValues({});
      setMorphNames([]);
      setHiddenParts(
        resolveDefaultHiddenParts(models.find((model) => model.id === id))
      );
      setActiveId(id);
    },
    [activeId, models]
  );

  // F 聚焦模型；输入框内不拦截
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'f') return;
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

  // 按住 Alt 临时进入互动，松开立即退出；窗口失焦时复位，避免状态卡住
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Alt') return;
      event.preventDefault();
      setAltHeld(true);
    };
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key !== 'Alt') return;
      event.preventDefault();
      setAltHeld(false);
    };
    const handleBlur = () => setAltHeld(false);

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, []);

  const isInteractive = interactive || altHeld;

  // 面板上有任意面部 morph 时，暂停动画自带的表情（如 AFK 的 blink），
  // 否则闭眼会和预设里的眼睛形状叠加，导致眼睛被盖住
  const hasFaceMorphs = Object.values(morphValues).some((weight) => weight > 0);

  // 移动端不挂载 Canvas，也不触发模型 / 预设请求
  if (isMobile === null) {
    return <div className="h-svh w-full bg-[#0a0c12]" />;
  }
  if (isMobile) {
    return (
      <div className="flex h-svh w-full items-center justify-center bg-[#0a0c12] px-6 text-center">
        <p className="text-sm text-white/70">{labels.mobileHint}</p>
      </div>
    );
  }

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
              modelUrl={`${process.env.NEXT_PUBLIC_UPLOADS_ORIGIN}${activeModel.url}`}
              animationUrls={activeModel.animations?.map(
                (animation) =>
                  `${process.env.NEXT_PUBLIC_UPLOADS_ORIGIN}${animation.url}`
              )}
              animationIndex={animationIndex}
              expressions={
                hasFaceMorphs
                  ? undefined
                  : activeModel.animations?.[animationIndex]?.expressions
              }
              rotationY={activeModel.rotationY}
              pivotNode={activeModel.pivotNode}
              autoRotate={autoRotate}
              showGrid={showGrid}
              resetSignal={resetSignal}
              morphs={morphValues}
              parts={activeModel.parts}
              hiddenParts={hiddenParts}
              boneRotations={
                activeModel.animations?.[animationIndex]?.boneRotations
              }
              interactive={isInteractive}
              interactiveChains={activeModel.interactiveChains}
              onMorphsAvailable={handleMorphNames}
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
                <ControlButton
                  active={expressionOpen}
                  icon={Smile}
                  label={labels.expression.open}
                  onClick={() => {
                    setPresetsRequested(true);
                    setExpressionOpen(true);
                  }}
                />
                {(activeModel?.parts?.length ?? 0) > 0 && (
                  <ControlButton
                    active={partsOpen}
                    icon={Shirt}
                    label={labels.parts.open}
                    onClick={() => setPartsOpen(true)}
                  />
                )}
                <ControlButton
                  active={interactive}
                  icon={Hand}
                  label={labels.interact}
                  onClick={() => setInteractive((value) => !value)}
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

      <ExpressionControls
        open={expressionOpen}
        onOpenChange={setExpressionOpen}
        names={morphNames}
        values={morphValues}
        onToggle={handleToggleMorph}
        presets={expressionPresets}
        presetsLoading={prefixLoading || urlLoading}
        onApplyPreset={handleApplyPreset}
        onClear={handleClearMorphs}
        labels={labels.expression}
      />

      <PartControls
        open={partsOpen}
        onOpenChange={setPartsOpen}
        parts={activeModel?.parts ?? []}
        hidden={hiddenParts}
        onToggle={handleTogglePart}
        onShowAll={handleShowAllParts}
        labels={labels.parts}
      />
    </div>
  );
}
