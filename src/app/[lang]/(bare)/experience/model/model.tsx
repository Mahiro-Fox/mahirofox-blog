'use client';

import { Boxes, Loader2, RefreshCw } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent as ReactDragEvent } from 'react';
import { getPublicViewerModels } from '@/actions/admin/viewer-model-actions';
import { Button } from '@/components/shadcn-ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/shadcn-ui/select';
import { SplitPane } from '@/components/shared/split-pane';
import { WebGLGuard } from '@/components/shared/webgl-guard';
import { useT } from '@/i18n/dictionary-provider';
import { withAssetVersion } from '@/lib/model/asset-url';
import {
  readCachedModel,
  readParamSnapshot,
  sha1Hex,
  writeCachedModel,
  writeParamSnapshot,
  type CachedModelAssets,
  type ParamSnapshotTarget,
} from '@/lib/model/idb';
import type { InteractionDebug } from '@/lib/model/interaction-debug';
import type { InteractionMode } from '@/lib/model/interaction-input';
import {
  trackModelDownload,
  type ModelDownload,
  type ModelLoadState,
} from '@/lib/model/loading';
import {
  avatarValues,
  indexMenu,
  savedParamValues,
  type ParamWrite,
} from '@/lib/model/menu';
import {
  analyzeParamUsage,
  isUnusedParam,
  suggestQuickParams,
} from '@/lib/model/param-roles';
import {
  readQuickPins,
  sanitizeQuickPins,
  writeQuickPins,
} from '@/lib/model/quick-pins';
import type { ViewerModel } from '@/lib/model/viewer-model-types';
import type { LabInstance } from '@/lib/model/vrm-instance';
import { isMobileDevice } from '@/lib/shared/device';
import type { Animator } from '@/lib/unity-animator/animator';
import {
  findDanglingRefs,
  parseBundle,
  summarize,
} from '@/lib/unity-animator/bundle';
import { avatarParams } from '@/lib/unity-animator/params';
import type {
  AvatarBundle,
  BundleClip,
  BundleParam,
} from '@/lib/unity-animator/types';
import { BUNDLE_VERSION } from '@/lib/unity-animator/types';
import { AssetLoader } from './_components/asset-loader';
import { CompatibilityPanel } from './_components/compatibility-panel';
import { ExpressionWheel } from './_components/expression-wheel';
import { GesturePad, type GestureParam } from './_components/gesture-pad';
import { InteractionPanel } from './_components/interaction-panel';
import type { LabControls, LabMode, LabStats } from './_components/lab-canvas';
import { ModelGuide } from './_components/model-guide';
import { ModelLoading } from './_components/model-loading';
import { ParamPanel, QuickPanel } from './_components/param-panel';
import { StateInspector } from './_components/state-inspector';

const LabCanvas = dynamic(
  () => import('./_components/lab-canvas').then((m) => m.LabCanvas),
  {
    ssr: false,
    loading: () => (
      <div className="text-muted-foreground grid h-full place-items-center text-sm">
        加载渲染器…
      </div>
    ),
  }
);

const DEBUG_KEY = 'mahiro:model:debug';
const GUIDE_KEY = 'mahiro:model:guide-seen';

/** 调试面板开关记在本地：关心它的人只想开一次 */
function persistDebug(on: boolean) {
  try {
    window.localStorage.setItem(DEBUG_KEY, on ? '1' : '0');
  } catch {
    // 隐私模式 / 配额满：记不住不影响使用
  }
}

async function initialValues(
  bundle: AvatarBundle,
  target: ParamSnapshotTarget | null
) {
  return avatarValues(bundle, target ? await readParamSnapshot(target) : null);
}

function toVrmBlob(vrm: Blob | ArrayBuffer): Blob {
  if (vrm instanceof ArrayBuffer) {
    return new Blob([vrm], { type: 'model/gltf-binary' });
  }
  return vrm;
}

type InstallBundleOptions = {
  target: ParamSnapshotTarget | null;
  /** 提供时用本地 ObjectURL 覆盖 bundle.avatar.vrm */
  vrmBlob?: Blob | null;
  local?: { name: string; warning: string | null };
  /** 仅当 VRM 解析成功后写入 IndexedDB（单条 put 原子替换旧缓存） */
  cacheToWrite?: CachedModelAssets | null;
  /** 命中缓存后若解析失败，自动绕过缓存重试一次网络 */
  cacheRetryModel?: ViewerModel | null;
};

type LoadError = {
  kind: 'bundle' | 'model';
  message: string;
};

type ModelEntry = ViewerModel & { development?: true };

/** 开发时可直接打开未录入后台的 public/avatar/<id> 目录。 */
function developmentModel(): ModelEntry | null {
  const id = new URLSearchParams(window.location.search).get('avatar');
  if (!id || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id)) return null;
  return {
    id,
    name: id,
    bundleUrl: `/avatar/${id}/${id}.bundle.json`,
    url: `/avatar/${id}/${id}.vrm`,
    development: true,
  };
}

export function Model() {
  const t = useT();
  const [bundle, setBundle] = useState<AvatarBundle | null>(null);
  const [cached, setCached] = useState(false);
  const [error, setError] = useState<LoadError | null>(null);
  const [clipKey, setClipKey] = useState<string | null>(null);
  const [stats, setStats] = useState<LabStats | null>(null);
  const [playing, setPlaying] = useState(true);
  // three-vrm 的 humanoid 回写会盖掉 Animator 的写入，默认关闭；开着可以对照「被盖掉」的现场
  const [humanoidUpdate, setHumanoidUpdate] = useState(false);
  const [mode, setMode] = useState<LabMode>('stack');
  const [values, setValues] = useState<Record<string, number>>({});
  /** 模型原始身高（米），载入后量一次；「头像高度」滑杆的基准与默认值 */
  const [baseHeight, setBaseHeight] = useState<number | null>(null);
  /** 当前头像高度（米）；null = 还没量出来 */
  const [height, setHeight] = useState<number | null>(null);
  const [solo, setSolo] = useState<{
    name: string;
    playable: string;
    index: number;
  } | null>(null);
  // 播放层权重滑块的本地值：stats 每 400ms 才回来一次，直接绑 stats 会顿
  const [weights, setWeights] = useState<Record<string, number> | null>(null);
  // 调试面板（参数表 / 状态检查器 / 帧统计）默认收起：不懂 Unity 的人看这些只有噪音
  const [debug, setDebug] = useState(false);
  const [interactionDebug, setInteractionDebug] =
    useState<InteractionDebug | null>(null);
  const [wheelOpen, setWheelOpen] = useState(false);
  const [interactionMode, setInteractionMode] = useState<InteractionMode>({
    contacts: false,
    drag: false,
    tag: '',
  });
  const [guideOpen, setGuideOpen] = useState(false);
  const guideChecked = useRef(false);
  // 画布容器尺寸：够宽够高时轮盘贴右下角按钮展开，窄屏回退居中弹窗
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [canvasBox, setCanvasBox] = useState({ w: 0, h: 0 });
  // 未实现的行为 / 曲线计数，动画器挂上时读一次（静态）
  const [ignored, setIgnored] = useState<Record<string, number>>({});
  const [ready, setReady] = useState(false);
  const [canvasKey, setCanvasKey] = useState(0);
  const [mobile, setMobile] = useState<boolean | null>(null);
  const [source, setSource] = useState<'default' | 'local'>('default');
  const [fileName, setFileName] = useState<string | null>(null);
  const [assetWarning, setAssetWarning] = useState<string | null>(null);
  const [clipQuery, setClipQuery] = useState('');
  const [dropActive, setDropActive] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadState, setLoadState] = useState<ModelLoadState>({
    stage: 'bundle',
  });
  // 常用区自选：null = 用按用法推断的结果；数组 = 用户自己定的（空数组也算）
  const [quickPins, setQuickPins] = useState<string[] | null>(null);
  const [models, setModels] = useState<ModelEntry[]>([]);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [selectedModelId, setSelectedModelId] = useState<string | null>(null);
  const modelsRequest = useRef(0);

  // 播放时间放在可变对象里：每帧读写不触发 React 重渲染
  const controls = useRef<LabControls>({ playing: true, time: 0 });
  const animatorRef = useRef<Animator | null>(null);
  const [audit, setAudit] = useState<LabInstance['audit']>();
  // 旧 Canvas 的清理可能晚于新 Canvas 挂载，回调只接受当前实例。
  const generation = useRef(0);
  const restartCanvas = useCallback(() => {
    setInteractionMode({ contacts: false, drag: false, tag: '' });
    animatorRef.current = null;
    setAudit(undefined);
    controls.current.time = 0;
    setStats(null);
    setIgnored({});
    setReady(false);
    const next = ++generation.current;
    setCanvasKey(next);
    return next;
  }, []);
  const valuesRef = useRef<Record<string, number>>({});
  // 默认包的缓存回显、网络刷新和本地导入共用同一代请求。过期任务不能安装实例。
  const pendingLoad = useRef<AbortController | null>(null);
  const startLoad = useCallback(() => {
    pendingLoad.current?.abort();
    setLoadState({ stage: 'bundle' });
    const controller = new AbortController();
    pendingLoad.current = controller;
    return controller.signal;
  }, []);
  const vrmUrlRef = useRef<string | null>(null);
  const dropDepthRef = useRef(0);
  // 参数快照：防抖写小键；切换 / 重载 / 卸载前先按旧目标刷盘，避免改动丢失或串模型
  const snapshotTargetRef = useRef<ParamSnapshotTarget | null>(null);
  const pendingSnapshotRef = useRef<{
    target: ParamSnapshotTarget;
    values: Record<string, number>;
  } | null>(null);
  const snapshotTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const snapshotChainRef = useRef<Promise<void>>(Promise.resolve());
  const flushSnapshot = useCallback((): Promise<void> => {
    if (snapshotTimerRef.current) {
      clearTimeout(snapshotTimerRef.current);
      snapshotTimerRef.current = null;
    }
    const pending = pendingSnapshotRef.current;
    if (!pending) return snapshotChainRef.current;
    pendingSnapshotRef.current = null;
    const write = snapshotChainRef.current
      .then(() => writeParamSnapshot(pending.target, pending.values))
      .catch(() => {
        // 快照写失败不阻断加载；保持链可继续
      });
    snapshotChainRef.current = write;
    return write;
  }, []);
  // VRM 解析成功后落缓存；记录所属画布代，过期回调不写
  const pendingCacheRef = useRef<{
    generation: number;
    entry: CachedModelAssets;
  } | null>(null);
  // 命中缓存但 VRM 解析失败时，绕过缓存重试一次网络
  const cacheRetryRef = useRef<{
    generation: number;
    model: ViewerModel;
  } | null>(null);
  // 重挂画布时同步缓存 / 重试回调所属代，避免解析完成前重置丢掉写入或恢复能力
  const remountCanvas = useCallback(() => {
    setLoadState({ stage: 'read' });
    const pending = pendingCacheRef.current;
    const retry = cacheRetryRef.current;
    const next = restartCanvas();
    if (pending) pendingCacheRef.current = { ...pending, generation: next };
    if (retry) cacheRetryRef.current = { ...retry, generation: next };
  }, [restartCanvas]);

  useEffect(() => {
    const save = () => void flushSnapshot();
    window.addEventListener('pagehide', save);
    return () => {
      window.removeEventListener('pagehide', save);
      pendingLoad.current?.abort();
      void flushSnapshot();
      if (vrmUrlRef.current) {
        URL.revokeObjectURL(vrmUrlRef.current);
        vrmUrlRef.current = null;
      }
    };
  }, [flushSnapshot]);

  // bundle 清空会卸载旧画布：此时释放旧的 Blob URL，后续加载失败也不会一直持有
  useEffect(() => {
    if (bundle) return;
    if (vrmUrlRef.current) {
      URL.revokeObjectURL(vrmUrlRef.current);
      vrmUrlRef.current = null;
    }
  }, [bundle]);

  useEffect(() => {
    controls.current.playing = playing;
  }, [playing]);

  useEffect(() => {
    setMobile(isMobileDevice());
  }, []);

  // 画布尺寸用 ResizeObserver 跟：分栏拖动 / 开关调试面板都会改变它
  useEffect(() => {
    if (mobile !== false) return;
    const el = canvasRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.round(rect.width);
      const h = Math.round(rect.height);
      setCanvasBox((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [mobile]);

  // 调试面板默认收起，只认上次的选择（首屏不读，避免 hydration 不一致）
  useEffect(() => {
    try {
      if (window.localStorage.getItem(DEBUG_KEY) === '1') setDebug(true);
    } catch {
      // 隐私模式：按默认收起
    }
  }, []);

  // Alt+D 切换调试面板
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.code !== 'KeyD' || event.repeat) return;
      event.preventDefault();
      setDebug((value) => {
        const next = !value;
        persistDebug(next);
        return next;
      });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  /** 把一份已解析的 bundle 装上（参数、快照、clip、canvas 全部重来） */
  const installBundle = useCallback(
    async (
      next: AvatarBundle,
      fromCache: boolean,
      signal: AbortSignal,
      options: InstallBundleOptions
    ): Promise<boolean> => {
      if (signal.aborted) return false;
      // 切换前先按旧目标把未落库的快照刷掉并等它完成
      await flushSnapshot();
      if (signal.aborted) return false;
      const initial = await initialValues(next, options.target);
      if (signal.aborted) return false;

      const vrmUrl = options.vrmBlob
        ? URL.createObjectURL(options.vrmBlob)
        : null;
      if (vrmUrl) next.avatar.vrm = vrmUrl;
      if (vrmUrlRef.current) URL.revokeObjectURL(vrmUrlRef.current);
      vrmUrlRef.current = vrmUrl;
      setSource(options.local ? 'local' : 'default');
      setFileName(options.local?.name ?? null);
      setAssetWarning(options.local?.warning ?? null);
      valuesRef.current = initial;
      snapshotTargetRef.current = options.target;
      pendingSnapshotRef.current = null;
      setValues(initial);
      setLoadState({ stage: 'read' });
      setBundle(next);
      setCached(fromCache);
      setError(null);
      setWeights(null);
      setSolo(null);
      setBaseHeight(null);
      setHeight(null);
      const nextCanvasKey = restartCanvas();
      pendingCacheRef.current = options.cacheToWrite
        ? { generation: nextCanvasKey, entry: options.cacheToWrite }
        : null;
      cacheRetryRef.current = options.cacheRetryModel
        ? { generation: nextCanvasKey, model: options.cacheRetryModel }
        : null;
      setClipKey(
        Object.keys(next.clips).find(
          (key) => next.clips[key].curves.length > 0
        ) ?? null
      );
      // 常用区跟着模型走：存过就按存的（过期的名字由 sanitize 过滤），没存过用推断
      const stored = readQuickPins(next.avatar.name);
      setQuickPins(
        stored ? sanitizeQuickPins(stored, avatarParams(next)) : null
      );
      return true;
    },
    [flushSnapshot, restartCanvas]
  );

  const activeModel = useMemo(() => {
    if (models.length === 0) return null;
    return models.find((model) => model.id === selectedModelId) ?? models[0];
  }, [models, selectedModelId]);

  const loadModels = useCallback(async () => {
    const requestId = ++modelsRequest.current;
    setModelsLoading(true);
    setModelsError(null);
    try {
      const local = developmentModel();
      const list = local ? [local] : await getPublicViewerModels();
      if (requestId !== modelsRequest.current) return;
      if (!list) {
        setModels([]);
        setSelectedModelId(null);
        setModelsError(t('model.models.error'));
        setLoading(false);
        return;
      }
      const available = list.filter(
        (model) =>
          model && model.id && model.url?.trim() && model.bundleUrl?.trim()
      );
      setModels(available);
      setLoading(available.length > 0);
      setSelectedModelId((prev) =>
        prev && available.some((model) => model.id === prev)
          ? prev
          : (available[0]?.id ?? null)
      );
    } catch {
      if (requestId !== modelsRequest.current) return;
      setModels([]);
      setSelectedModelId(null);
      setModelsError(t('model.models.error'));
      setLoading(false);
    } finally {
      if (requestId === modelsRequest.current) setModelsLoading(false);
    }
  }, [t]);

  /**
   * 远程资产：按 id + assetsVersion 命中完整缓存时直接用本地 JSON + VRM，
   * 不发任何远端请求（包括验证请求）；版本变化或缺失才带 version 下载，
   * 解析成功后把 bundle 原文与 VRM 二进制原子写回 IndexedDB。
   */
  const loadRemoteModel = useCallback(
    async (model: ModelEntry, bypassCache = false) => {
      const signal = startLoad();
      void flushSnapshot();
      pendingCacheRef.current = null;
      cacheRetryRef.current = null;
      setLoading(true);
      setError(null);
      setAssetWarning(null);
      setCached(false);
      setSource('default');
      setFileName(null);
      setWheelOpen(false);
      setBundle(null);
      setClipKey(null);
      setQuickPins(null);
      setWeights(null);
      setSolo(null);
      setBaseHeight(null);
      setHeight(null);
      valuesRef.current = {};
      setValues({});
      restartCanvas();

      const bundleUrl = model.bundleUrl?.trim();
      if (!bundleUrl) {
        if (signal.aborted) return;
        setLoading(false);
        setError({
          kind: 'bundle',
          message: t('model.models.missing_bundle'),
        });
        return;
      }

      const id = model.id;
      const version = model.assetsVersion ?? 0;
      const dev =
        new URLSearchParams(window.location.search).get('dev') === 'true';

      const vrmUrl = dev ? model.url : withAssetVersion(model.url, version);
      const fetchUrl = dev ? bundleUrl : withAssetVersion(bundleUrl, version);

      const cachedEntry =
        dev || bypassCache ? null : await readCachedModel(id, version);
      if (signal.aborted) return;
      if (cachedEntry) {
        try {
          const parsed = parseBundle(JSON.parse(cachedEntry.text));
          // 后台 VRM 地址始终覆盖 bundle.json 里的 avatar.vrm（实际使用本地 Blob）
          parsed.avatar.vrm = vrmUrl;
          if (signal.aborted) return;
          const installed = await installBundle(parsed, true, signal, {
            target: { scope: 'remote', id, sha1: cachedEntry.sha1 },
            vrmBlob: toVrmBlob(cachedEntry.vrm),
            cacheRetryModel: model,
          });
          if (signal.aborted) return;
          if (installed) {
            setLoading(false);
            return;
          }
        } catch {
          // JSON / 缓存记录损坏：不预删除，走网络下载成功后原子覆盖
        }
      }

      const fetchController = new AbortController();
      const abortFetch = () => fetchController.abort();
      signal.addEventListener('abort', abortFetch, { once: true });
      try {
        // 两个请求并行。VRM 先开始传输时也要展示进度，保留动画包尚未就绪的提示。
        let bundleReady = false;
        let progress: ModelDownload = {
          stage: 'download',
          received: 0,
          total: null,
        };
        const fetchBundle = async () => {
          const response = await fetch(fetchUrl, {
            cache: dev ? 'no-store' : 'no-cache',
            signal: fetchController.signal,
          });
          if (!response.ok)
            throw new Error(`bundle 请求失败：${response.status}`);
          const text = await response.text();
          fetchController.signal.throwIfAborted();
          const parsed = parseBundle(JSON.parse(text));
          parsed.avatar.vrm = vrmUrl;
          bundleReady = true;
          setLoadState(progress);
          return { text, parsed, sha1: await sha1Hex(text) };
        };
        const fetchModel = async () => {
          const response = await fetch(vrmUrl, {
            cache: dev ? 'no-store' : 'default',
            signal: fetchController.signal,
          });
          if (!response.ok) throw new Error(`VRM 请求失败：${response.status}`);
          return trackModelDownload(
            response,
            fetchController.signal,
            (next) => {
              progress = next;
              setLoadState(
                bundleReady ? next : { ...next, bundlePending: true }
              );
            }
          ).blob();
        };
        const [{ text, parsed, sha1 }, vrmBlob] = await Promise.all([
          fetchBundle(),
          fetchModel(),
        ]);
        if (signal.aborted) return;
        setLoadState({ stage: 'read' });
        const target: ParamSnapshotTarget | null = sha1
          ? dev
            ? { scope: 'local', sha1 }
            : { scope: 'remote', id, sha1 }
          : null;
        const cacheToWrite: CachedModelAssets | null =
          !dev && sha1
            ? { id, version, sha1, text, vrm: vrmBlob, savedAt: Date.now() }
            : null;
        const installed = await installBundle(parsed, false, signal, {
          target,
          vrmBlob,
          cacheToWrite,
        });
        if (signal.aborted || !installed) return;
      } catch (err) {
        fetchController.abort();
        if (signal.aborted) return;
        setError({
          kind: 'bundle',
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        signal.removeEventListener('abort', abortFetch);
        if (!signal.aborted) setLoading(false);
      }
    },
    [flushSnapshot, installBundle, restartCanvas, startLoad, t]
  );

  const handleSelectModel = useCallback(
    (id: string) => {
      if (id === selectedModelId) return;
      void flushSnapshot();
      pendingLoad.current?.abort();
      pendingCacheRef.current = null;
      cacheRetryRef.current = null;
      setWheelOpen(false);
      setBundle(null);
      setClipKey(null);
      setQuickPins(null);
      valuesRef.current = {};
      setValues({});
      setError(null);
      setLoading(true);
      setLoadState({ stage: 'bundle' });
      setSource('default');
      setFileName(null);
      setAssetWarning(null);
      restartCanvas();
      setSelectedModelId(id);
    },
    [flushSnapshot, restartCanvas, selectedModelId]
  );

  useEffect(() => {
    void loadModels();
  }, [loadModels]);

  useEffect(() => {
    if (mobile !== false || !activeModel) return;
    void loadRemoteModel(activeModel);
  }, [mobile, activeModel, loadRemoteModel]);

  // 参数快照：改动停下 1.2s 后落库；切换 / 重载 / 卸载前由 flushSnapshot 立即刷盘
  useEffect(() => {
    if (!bundle) return;
    const target = snapshotTargetRef.current;
    if (!target || Object.keys(values).length === 0) return;
    pendingSnapshotRef.current = {
      target,
      values: savedParamValues(bundle, values),
    };
    if (snapshotTimerRef.current) clearTimeout(snapshotTimerRef.current);
    snapshotTimerRef.current = setTimeout(() => {
      void flushSnapshot();
    }, 1200);
    return () => {
      if (snapshotTimerRef.current) {
        clearTimeout(snapshotTimerRef.current);
        snapshotTimerRef.current = null;
      }
    };
  }, [bundle, values, flushSnapshot]);

  const summary = useMemo(() => (bundle ? summarize(bundle) : null), [bundle]);
  const dangling = useMemo(
    () => (bundle ? findDanglingRefs(bundle) : []),
    [bundle]
  );
  const params = useMemo(() => (bundle ? avatarParams(bundle) : []), [bundle]);

  /** 仅含交互配置的头像也可以打开基础选项。 */
  const menu = useMemo(() => (bundle ? indexMenu(bundle) : null), [bundle]);

  // 参数用法 / 常用区推荐：只依赖 bundle 内容，换模型自动适配
  const usage = useMemo(
    () => (bundle ? analyzeParamUsage({ ...bundle, params }) : null),
    [bundle, params]
  );
  const suggestion = useMemo(
    () =>
      bundle && usage
        ? suggestQuickParams(bundle, usage)
        : { switches: [], tuners: [] },
    [bundle, usage]
  );
  /** 没有任何动画读的参数：拖了不会有反应（`Finger` 这种 Unity 里也没接的） */
  const unusedParams = useMemo(() => {
    const set = new Set<string>();
    if (!usage) return set;
    for (const item of usage.values())
      if (isUnusedParam(item)) set.add(item.name);
    return set;
  }, [usage]);
  const quickNames = useMemo(
    () => quickPins ?? [...suggestion.switches, ...suggestion.tuners],
    [quickPins, suggestion]
  );
  const quickSwitches = useMemo(
    () =>
      quickNames
        .map((name) => params.find((param) => param.name === name))
        .filter((param): param is BundleParam => param?.type === 'bool'),
    [quickNames, params]
  );
  const quickTuners = useMemo(
    () =>
      quickNames
        .map((name) => params.find((param) => param.name === name))
        .filter(
          (param): param is BundleParam =>
            param?.type === 'float' || param?.type === 'int'
        ),
    [quickNames, params]
  );
  const pins = useMemo(() => new Set(quickNames), [quickNames]);

  // 手势盘独占的参数：内置名，但模型没声明就不渲染 / 不占用分组
  const gesture = useMemo(() => {
    const has = (name: string) => params.some((param) => param.name === name);
    return {
      left: has('GestureLeft'),
      right: has('GestureRight'),
      voice: has('Voice'),
    };
  }, [params]);

  /**
   * 分组要剔除的参数 = 常用区 + 手势盘占用的内置参数。
   * 用 `useMemo` 固定集合身份，否则每次渲染都会重算整个分组。
   */
  const excluded = useMemo(() => {
    const set = new Set<string>();
    for (const param of quickSwitches) set.add(param.name);
    for (const param of quickTuners) set.add(param.name);
    if (gesture.left) set.add('GestureLeft');
    if (gesture.right) set.add('GestureRight');
    if (gesture.voice) set.add('Voice');
    return set;
  }, [quickSwitches, quickTuners, gesture]);

  const clipOptions = useMemo(() => {
    if (!bundle) return [];
    const q = clipQuery.trim().toLowerCase();
    return Object.entries(bundle.clips)
      .filter(([key, clip]) => {
        if (clip.curves.length === 0) return false;
        if (!q) return true;
        return (
          clip.name.toLowerCase().includes(q) || key.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a[1].name.localeCompare(b[1].name))
      .map(([key, clip]) => ({
        key,
        name: clip.name,
        curves: clip.curves.length,
      }));
  }, [bundle, clipQuery]);

  const currentClip: BundleClip | null =
    bundle && clipKey ? (bundle.clips[clipKey] ?? null) : null;

  const handleSeek = useCallback((value: number) => {
    controls.current.time = value;
    controls.current.playing = false;
    setPlaying(false);
  }, []);

  const handleStats = useCallback(
    (next: LabStats) => {
      if (generation.current === canvasKey) setStats(next);
    },
    [canvasKey]
  );
  const handleGuideChange = useCallback((open: boolean) => {
    if (open) {
      setWheelOpen(false);
      guideChecked.current = true;
      try {
        window.localStorage.setItem(GUIDE_KEY, '1');
      } catch {
        // 无法持久化时，本次访问内仍只自动显示一次。
      }
    }
    setGuideOpen(open);
  }, []);

  const handleReady = useCallback(() => {
    if (generation.current !== canvasKey) return;
    setReady(true);
    // 模型加载失败不消耗首次提示，切换头像和重置画布不重复弹窗。
    if (guideChecked.current) return;
    guideChecked.current = true;
    try {
      if (window.localStorage.getItem(GUIDE_KEY) === '1') return;
    } catch {
      // 浏览器禁止读取本地存储时按首次访问处理。
    }
    handleGuideChange(true);
  }, [canvasKey, handleGuideChange]);
  const handleLoadStage = useCallback(
    (state: ModelLoadState) => {
      if (generation.current === canvasKey) setLoadState(state);
    },
    [canvasKey]
  );
  const handleModelParsed = useCallback(() => {
    if (generation.current !== canvasKey) return;
    setLoadState({ stage: 'warmup' });
    cacheRetryRef.current = null;
    const pending = pendingCacheRef.current;
    if (!pending || pending.generation !== canvasKey) return;
    pendingCacheRef.current = null;
    void writeCachedModel(pending.entry);
  }, [canvasKey]);
  const handleLoadError = useCallback(
    (message: string) => {
      if (generation.current !== canvasKey) return;
      const retry = cacheRetryRef.current;
      if (retry && retry.generation === canvasKey) {
        // 缓存里的 VRM 解析失败：绕过缓存重试一次网络（不依赖删除旧缓存是否成功）
        cacheRetryRef.current = null;
        pendingCacheRef.current = null;
        void loadRemoteModel(retry.model, true);
        return;
      }
      setError({ kind: 'model', message });
    },
    [canvasKey, loadRemoteModel]
  );

  // 动画器晚于参数面板创建：挂上时先把当前参数值灌进去
  const handleAnimator = useCallback(
    (next: Animator | null, inspect?: LabInstance['audit']) => {
      if (generation.current !== canvasKey) return;
      animatorRef.current = next;
      setAudit(() => inspect);
      if (!next) return;
      setIgnored(next.ignored());
      for (const [name, value] of Object.entries(valuesRef.current)) {
        next.setParam(name, value);
      }
    },
    [canvasKey]
  );

  const setParam = useCallback((name: string, value: number) => {
    const next = { ...valuesRef.current, [name]: value };
    valuesRef.current = next;
    setValues(next);
    animatorRef.current?.setParam(name, value);
  }, []);

  /** 轮盘一次可能写多个参数（摇杆两轴），统一走 setParam 保证与面板同一个真相 */
  const writeMenuParams = useCallback((writes: ParamWrite[]) => {
    if (writes.length === 0) return;
    const next = { ...valuesRef.current };
    for (const write of writes) {
      next[write.name] = write.value;
      animatorRef.current?.setParam(write.name, write.value);
    }
    valuesRef.current = next;
    setValues(next);
    // 轮盘连续点击不能等下一次调试快照才看到刚写入的值。
    setStats(
      (prev) =>
        prev && {
          ...prev,
          params: {
            ...prev.params,
            ...Object.fromEntries(writes.map((w) => [w.name, w.value])),
          },
        }
    );
  }, []);

  // 临时主参数只作用于当前动画实例，退出轮盘或切换模型时不写入持久快照。
  const holdMenuParam = useCallback((name: string, value: number) => {
    const animator = animatorRef.current;
    animator?.setParam(name, value);
    const held = animator?.params.get(name);
    return () => {
      if (
        animator &&
        animator === animatorRef.current &&
        animator.params.get(name) === held
      )
        animator.setParam(name, 0);
    };
  }, []);

  /** 画布量到模型原始身高：默认高度 = 原始身高 */
  const handleModelHeight = useCallback(
    (next: number) => {
      if (generation.current !== canvasKey) return;
      setBaseHeight(next);
      setHeight(next);
    },
    [canvasKey]
  );

  const handleHeightChange = useCallback((next: number) => {
    setHeight(next);
  }, []);

  const resetHeight = useCallback(() => {
    setHeight(baseHeight);
  }, [baseHeight]);

  /**
   * 重置模型：参数回默认值 + 高度回原始身高 + 重挂画布。
   * 重挂 Canvas 是最彻底的「初始状态」——状态机回到 entry、骨骼 / 表情 / 弹簧骨全部重来，
   * 不会留下上一个表情写过的 morph 或拖过的姿势。
   */
  const resetAvatar = useCallback(() => {
    if (!bundle) return;
    const defaults = avatarValues(bundle);
    setError(null);
    valuesRef.current = defaults;
    setValues(defaults);
    const target = snapshotTargetRef.current;
    if (target) {
      pendingSnapshotRef.current = { target, values: {} };
      void flushSnapshot();
    }
    setWheelOpen(false);
    setSolo(null);
    setWeights(null);
    setHeight(baseHeight);
    remountCanvas();
  }, [baseHeight, bundle, flushSnapshot, remountCanvas]);

  const modelScale =
    baseHeight && height && baseHeight > 0 ? height / baseHeight : 1;

  /** 固定 / 移出常用区；第一次操作时以推断结果为底，之后完全按用户 */
  const togglePin = useCallback(
    (name: string, next: boolean) => {
      if (!bundle) return;
      const base = quickPins ?? [...suggestion.switches, ...suggestion.tuners];
      const merged = next
        ? [...base, name]
        : base.filter((item) => item !== name);
      const sanitized = sanitizeQuickPins(merged, params);
      setQuickPins(sanitized);
      writeQuickPins(bundle.avatar.name, sanitized);
    },
    [bundle, params, quickPins, suggestion]
  );

  const toggleSolo = useCallback(
    (name: string, playable: string, index: number) => {
      const same = solo?.index === index && solo.playable === playable;
      const target = same ? null : { name, playable, index };
      setSolo(target);
      animatorRef.current?.setSolo(
        target?.name ?? null,
        target?.playable,
        target?.index
      );
    },
    [solo]
  );

  const setPlayableWeight = useCallback((id: string, weight: number) => {
    setWeights((prev) => ({ ...(prev ?? {}), [id]: weight }));
    animatorRef.current?.setPlayableWeight(id, weight);
  }, []);

  // 播放层权重以动画器为准（行为会改它），本地只在拖动瞬间领先
  const playableStats = useMemo(() => {
    const list = stats?.playables ?? [];
    if (!weights) return list;
    return list.map((item) =>
      weights[item.id] === undefined
        ? item
        : { ...item, weight: weights[item.id] }
    );
  }, [stats, weights]);

  // 面板显示以动画器里的实际值为准（驱动器会改参数），动画器还没挂上时用本地值
  const active = stats?.params ?? values;

  /** 本地文件：bundle.json 必需，.vrm 可选（给了就替换 bundle 里的路径） */
  const handleFiles = useCallback(
    async (files: File[]) => {
      // 统一导出的三个文件可以一起拖入，诊断报告不能当作动画包解析。
      const jsonFile =
        files.find((file) => /\.bundle\.json$/i.test(file.name)) ??
        files.find(
          (file) =>
            /\.json$/i.test(file.name) &&
            !/\.diagnostics\.json$/i.test(file.name)
        );
      const vrmFile = files.find((file) => /\.(vrm|glb)$/i.test(file.name));
      if (!jsonFile) {
        setError({
          kind: 'bundle',
          message: t('model.assets.need_bundle'),
        });
        return;
      }
      void flushSnapshot();
      pendingCacheRef.current = null;
      cacheRetryRef.current = null;
      const signal = startLoad();
      setLoading(true);
      setError(null);
      try {
        const text = await jsonFile.text();
        if (signal.aborted) return;
        const parsed = parseBundle(JSON.parse(text));
        const sha1 = await sha1Hex(text);
        if (signal.aborted) return;
        const target: ParamSnapshotTarget | null = sha1
          ? { scope: 'local', sha1 }
          : null;
        await installBundle(parsed, false, signal, {
          target,
          vrmBlob: vrmFile ?? null,
          local: {
            name: vrmFile
              ? `${jsonFile.name} + ${vrmFile.name}`
              : jsonFile.name,
            warning: vrmFile ? null : t('model.assets.missing_vrm'),
          },
        });
      } catch (err) {
        if (signal.aborted) return;
        setError({
          kind: 'bundle',
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    },
    [flushSnapshot, installBundle, startLoad, t]
  );

  const handleReloadAssets = useCallback(() => {
    if (activeModel) void loadRemoteModel(activeModel);
    else void loadModels();
  }, [activeModel, loadModels, loadRemoteModel]);

  const handleReset = useCallback(() => {
    setWheelOpen(false);
    handleReloadAssets();
  }, [handleReloadAssets]);

  const handleRetry = useCallback(() => {
    setError(null);
    remountCanvas();
  }, [remountCanvas]);

  // 拖拽：整页接收，drop 时清掉子元素的冒泡计数
  const handleDragEnter = (event: ReactDragEvent) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    dropDepthRef.current += 1;
    setDropActive(true);
  };
  const handleDragOver = (event: ReactDragEvent) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
  };
  const handleDragLeave = (event: ReactDragEvent) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    // relatedTarget 为空 = 指针离开窗口，直接复位，避免计数卡住
    if (!event.relatedTarget) {
      dropDepthRef.current = 0;
      setDropActive(false);
      return;
    }
    dropDepthRef.current = Math.max(0, dropDepthRef.current - 1);
    if (dropDepthRef.current === 0) setDropActive(false);
  };
  const handleDrop = (event: ReactDragEvent) => {
    event.preventDefault();
    dropDepthRef.current = 0;
    setDropActive(false);
    const files = Array.from(event.dataTransfer.files ?? []);
    if (files.length > 0) void handleFiles(files);
  };

  const wheelDocked = canvasBox.w >= 760 && canvasBox.h >= 420;
  const currentLoad: ModelLoadState = modelsLoading
    ? { stage: 'catalog' }
    : loadState;
  const modelLoading = (!ready || loading) && !error && (
    <ModelLoading state={currentLoad} />
  );
  // 轮盘边长：留出 crumbs、入口按钮与一点空隙
  const wheelSize = Math.round(
    Math.max(300, Math.min(420, canvasBox.w - 24, canvasBox.h - 104))
  );

  if (mobile === null) {
    return <div className="h-svh" aria-busy="true" />;
  }

  if (mobile) {
    return (
      <div className="mt-16 grid h-[calc(100dvh-4rem)] place-items-center p-6">
        <div className="border-border max-w-sm space-y-2 rounded-xl border p-5 text-center">
          <h1 className="text-sm font-medium">{t('model.error.mobile')}</h1>
          <p className="text-muted-foreground text-xs leading-relaxed">
            {t('model.error.mobile_hint')}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      className="mt-16 w-full p-3"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <SplitPane
        className="xl:h-[calc(100dvh-5.5rem)]"
        storageKey="mahiro:model:split"
        defaultRightWidth={380}
        minRightWidth={340}
        minLeftWidth={420}
        left={
          <div
            ref={canvasRef}
            className="border-border bg-muted/20 relative h-[60vh] overflow-hidden rounded-xl border xl:h-[calc(100dvh-5.5rem)]"
          >
            <div className="absolute top-2 left-2 z-20 w-[min(18rem,calc(100%-4rem))]">
              <div className="bg-background/85 border-border rounded-lg border p-2 shadow-sm backdrop-blur-[2px]">
                <div className="text-muted-foreground mb-1 flex items-center gap-1.5 text-[10px]">
                  <Boxes className="size-3.5" aria-hidden />
                  <span>{t('model.models.label')}</span>
                </div>
                {modelsLoading ? (
                  <div className="text-muted-foreground flex items-center gap-1.5 text-xs">
                    <Loader2 className="size-3.5 animate-spin" />
                    <span>{t('model.models.loading')}</span>
                  </div>
                ) : modelsError ? (
                  <div className="space-y-1.5">
                    <p className="text-destructive text-xs">{modelsError}</p>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-xs"
                      onClick={() => void loadModels()}
                    >
                      <RefreshCw className="mr-1 size-3.5" />
                      {t('model.models.retry')}
                    </Button>
                  </div>
                ) : models.length === 0 ? (
                  <div className="space-y-1.5">
                    <p className="text-muted-foreground text-xs">
                      {t('model.models.empty')}
                    </p>
                    <p className="text-muted-foreground text-[10px] leading-relaxed">
                      {t('model.models.empty_hint')}
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-xs"
                      onClick={() => void loadModels()}
                    >
                      <RefreshCw className="mr-1 size-3.5" />
                      {t('model.models.retry')}
                    </Button>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-1.5">
                      <Select
                        value={activeModel?.id ?? ''}
                        onValueChange={handleSelectModel}
                      >
                        <SelectTrigger
                          size="sm"
                          aria-label={t('model.models.label')}
                          className="bg-background/80 min-w-0 flex-1"
                        >
                          <SelectValue
                            placeholder={t('model.models.placeholder')}
                          />
                        </SelectTrigger>
                        <SelectContent position="popper" align="start">
                          {models.map((model) => (
                            <SelectItem key={model.id} value={model.id}>
                              {model.name || model.id}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {source === 'local' ? (
                        <span className="border-border bg-muted text-muted-foreground shrink-0 rounded-md border px-1.5 py-0.5 text-[10px]">
                          {t('model.models.local_active')}
                        </span>
                      ) : loading ? (
                        <Loader2 className="text-muted-foreground size-3.5 shrink-0 animate-spin" />
                      ) : null}
                    </div>
                    {activeModel && (
                      <p className="text-muted-foreground truncate font-mono text-[10px]">
                        {activeModel.development
                          ? activeModel.bundleUrl
                          : `${activeModel.id} · v${activeModel.assetsVersion ?? 0}`}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>

            {bundle ? (
              <WebGLGuard
                pending={modelLoading}
                fallback={
                  <div className="grid h-full place-items-center p-6 text-center">
                    <div className="space-y-1">
                      <p className="text-sm font-medium">
                        {t('model.error.webgl')}
                      </p>
                      <p className="text-muted-foreground text-xs">
                        {t('model.error.webgl_hint')}
                      </p>
                    </div>
                  </div>
                }
              >
                <LabCanvas
                  interactionDebug={
                    debug && mode === 'stack' ? interactionDebug : null
                  }
                  interactionMode={interactionMode}
                  key={`${canvasKey}:${source}`}
                  bundle={bundle}
                  url={bundle.avatar.vrm}
                  clipKey={clipKey}
                  controls={controls.current}
                  mode={mode}
                  humanoidUpdate={humanoidUpdate}
                  modelScale={modelScale}
                  onStats={handleStats}
                  onAnimator={handleAnimator}
                  onModelHeight={handleModelHeight}
                  onReady={handleReady}
                  onLoadStage={handleLoadStage}
                  onModelLoaded={handleModelParsed}
                  onLoadError={handleLoadError}
                />
                {modelLoading}
              </WebGLGuard>
            ) : loading || modelsLoading ? (
              modelLoading
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-1 p-6 text-center text-sm">
                <span className="text-muted-foreground">
                  {modelsError ??
                    (models.length === 0
                      ? t('model.models.empty')
                      : t('model.error.bundle'))}
                </span>
                {error && (
                  <span className="text-destructive max-w-md text-[11px] leading-relaxed">
                    {error.message}
                  </span>
                )}
                <button
                  type="button"
                  onClick={handleReloadAssets}
                  className="border-border hover:bg-muted mt-1 rounded-md border px-2 py-1 text-[11px]"
                >
                  {t('model.error.retry')}
                </button>
              </div>
            )}

            {error?.kind === 'model' && (
              <div className="bg-background/85 absolute inset-0 grid place-items-center p-6">
                <div className="max-w-sm space-y-2 text-center">
                  <p className="text-sm font-medium">{t('model.error.load')}</p>
                  <p className="text-muted-foreground text-[11px] leading-relaxed break-words">
                    {error.message}
                  </p>
                  <button
                    type="button"
                    onClick={handleRetry}
                    className="border-border hover:bg-muted rounded-md border px-2 py-1 text-[11px]"
                  >
                    {t('model.error.retry')}
                  </button>
                </div>
              </div>
            )}

            {/* 调试面板默认收起，可通过齿轮或 Alt+D 打开。 */}
            <div className="absolute top-2 right-2 flex items-center gap-1">
              <button
                type="button"
                aria-label={t(debug ? 'model.debug.hide' : 'model.debug.show')}
                title={`${t(
                  debug ? 'model.debug.hide' : 'model.debug.show'
                )} · Alt+D`}
                onClick={() => {
                  const next = !debug;
                  setDebug(next);
                  persistDebug(next);
                }}
                className={`border-border bg-background/80 hover:bg-muted rounded-md border px-1.5 py-0.5 text-[10px] ${
                  debug
                    ? 'border-foreground/40'
                    : 'opacity-70 hover:opacity-100'
                }`}
              >
                ⚙
              </button>
            </div>

            <div className="absolute right-14 bottom-2 z-30 flex items-center gap-2">
              <ModelGuide open={guideOpen} onOpenChange={handleGuideChange} />
              {menu && (
                <button
                  type="button"
                  onClick={() => setWheelOpen((open) => !open)}
                  className="border-border bg-background/85 hover:bg-muted flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs shadow-sm backdrop-blur-[2px]"
                >
                  <span aria-hidden>◉</span>
                  {t('model.wheel.open')}
                </button>
              )}
            </div>

            {wheelOpen && menu && bundle && wheelDocked && (
              <ExpressionWheel
                interactionMode={mode === 'stack' ? interactionMode : null}
                onInteractionMode={setInteractionMode}
                mode="docked"
                size={wheelSize}
                bundle={bundle}
                index={menu}
                values={active}
                height={height}
                baseHeight={baseHeight}
                onWrite={writeMenuParams}
                onHold={holdMenuParam}
                onHeightChange={handleHeightChange}
                onResetAvatar={resetAvatar}
                onResetHeight={resetHeight}
                onClose={() => setWheelOpen(false)}
              />
            )}

            {debug && stats && (
              <div className="border-border bg-background/85 pointer-events-none absolute bottom-2 left-2 space-y-0.5 rounded-lg border px-2.5 py-1.5 font-mono text-[10px] leading-relaxed">
                <div>
                  {mode === 'stack'
                    ? t('model.stats.ticked', { count: stats.ticked })
                    : t('model.stats.time', {
                        time: stats.time.toFixed(2),
                      })}
                  {' · '}
                  {t('model.stats.written', { count: stats.composited })}
                </div>
                <div className={stats.fps < 45 ? 'text-amber-500' : ''}>
                  {t('model.stats.fps', { fps: stats.fps.toFixed(0) })}
                </div>
                <div>{t('model.stats.applied', { count: stats.applied })}</div>
                {stats.constraints && (
                  <div
                    className={
                      stats.constraints.missing.length > 0
                        ? 'text-amber-500'
                        : ''
                    }
                  >
                    {t('model.debug.constraints', {
                      applied: stats.constraints.applied,
                      total: stats.constraints.total,
                      passes: stats.constraints.passes,
                    })}
                  </div>
                )}
                <div className={stats.missingNode > 0 ? 'text-amber-500' : ''}>
                  {t('model.stats.missing_node', {
                    count: stats.missingNode,
                  })}
                </div>
                <div className={stats.missingMorph > 0 ? 'text-amber-500' : ''}>
                  {t('model.stats.missing_morph', {
                    count: stats.missingMorph,
                  })}
                </div>
                <div
                  className={stats.missingMaterial > 0 ? 'text-amber-500' : ''}
                >
                  {t('model.stats.missing_material', {
                    count: stats.missingMaterial,
                  })}
                </div>
              </div>
            )}

            {dropActive && (
              <div className="bg-background/70 pointer-events-none absolute inset-0 z-10 grid place-items-center">
                <p className="border-foreground/30 bg-background rounded-lg border-2 border-dashed px-6 py-4 text-sm">
                  {t('model.assets.drop')}
                </p>
              </div>
            )}
          </div>
        }
        right={
          debug ? (
            <aside className="border-border h-auto space-y-3 overflow-y-auto rounded-xl border p-3 pb-20 xl:h-[calc(100dvh-5.5rem)]">
              <div>
                <h1 className="text-sm font-medium">{t('model.title')}</h1>
                <p className="text-muted-foreground mt-1 text-[11px] leading-relaxed">
                  {t(
                    mode === 'stack'
                      ? 'model.subtitle.stack'
                      : 'model.subtitle.clip'
                  )}
                </p>
              </div>

              {!bundle &&
                (error || modelsError || loading || modelsLoading) && (
                  <p
                    className={`text-[11px] leading-relaxed ${error || modelsError ? 'text-destructive' : 'text-muted-foreground'}`}
                  >
                    {error?.message ??
                      modelsError ??
                      t(`model.loading.${currentLoad.stage}`)}
                  </p>
                )}

              {bundle && (
                <>
                  <div className="flex gap-1">
                    <button
                      type="button"
                      title={t('model.mode.stack_hint')}
                      onClick={() => setMode('stack')}
                      className={`flex-1 rounded-md border px-2 py-1 text-xs ${
                        mode === 'stack'
                          ? 'border-foreground/40 bg-muted'
                          : 'border-border hover:bg-muted'
                      }`}
                    >
                      {t('model.mode.stack')}
                    </button>
                    <button
                      type="button"
                      title={t('model.mode.clip_hint')}
                      onClick={() => setMode('clip')}
                      className={`flex-1 rounded-md border px-2 py-1 text-xs ${
                        mode === 'clip'
                          ? 'border-foreground/40 bg-muted'
                          : 'border-border hover:bg-muted'
                      }`}
                    >
                      {t('model.mode.clip')}
                    </button>
                  </div>

                  {summary && (
                    <dl className="text-muted-foreground grid grid-cols-3 gap-1 text-[11px]">
                      <div>层 {summary.layers}</div>
                      <div>状态 {summary.states}</div>
                      <div>clip {summary.clips}</div>
                    </dl>
                  )}

                  {audit && mode === 'stack' && (
                    <InteractionPanel
                      key={'interaction-' + canvasKey}
                      mode={interactionMode}
                      available={!!bundle.interactions}
                      onDebug={setInteractionDebug}
                    />
                  )}
                  {audit && (
                    <CompatibilityPanel key={canvasKey} audit={audit} />
                  )}

                  {mode === 'stack' ? (
                    <>
                      <section data-lab="quick">
                        <div className="text-muted-foreground mb-1 text-[11px]">
                          {t('model.quick')}
                        </div>
                        <QuickPanel
                          usage={usage}
                          switches={quickSwitches}
                          tuners={quickTuners}
                          values={active}
                          source={quickPins ? 'pinned' : 'suggested'}
                          onChange={setParam}
                          onUnpin={(name) => togglePin(name, false)}
                        />
                      </section>

                      {(gesture.left || gesture.right) && (
                        <section data-lab="gesture">
                          <div className="text-muted-foreground mb-1 text-[11px]">
                            {t('model.gesture')} · {t('model.gesture.hint')}
                          </div>
                          <GesturePad
                            left={active.GestureLeft ?? 0}
                            right={active.GestureRight ?? 0}
                            voice={active.Voice ?? 0}
                            available={gesture}
                            onChange={(param: GestureParam, value: number) =>
                              setParam(param, value)
                            }
                          />
                        </section>
                      )}

                      <section
                        className="border-border border-t pt-2"
                        data-lab="params"
                      >
                        <ParamPanel
                          usage={usage}
                          params={params}
                          values={active}
                          onChange={setParam}
                          excluded={excluded}
                          pins={pins}
                          unused={unusedParams}
                          onTogglePin={togglePin}
                        />
                      </section>

                      <section className="border-border border-t pt-2">
                        <StateInspector
                          playables={playableStats}
                          layers={stats?.layers ?? []}
                          solo={solo}
                          onSolo={toggleSolo}
                          onWeight={setPlayableWeight}
                          debug={debug}
                          ignored={ignored}
                          constraints={stats?.constraints}
                          missing={
                            stats
                              ? {
                                  node: stats.missingNode,
                                  morph: stats.missingMorph,
                                  material: stats.missingMaterial,
                                }
                              : undefined
                          }
                        />
                      </section>
                    </>
                  ) : (
                    <div className="space-y-2">
                      <input
                        value={clipQuery}
                        onChange={(event) => setClipQuery(event.target.value)}
                        placeholder={t('model.clip.search')}
                        aria-label={t('model.clip.search')}
                        className="border-border focus:border-foreground/40 w-full rounded-md border bg-transparent px-2 py-1.5 text-xs outline-none"
                      />
                      <select
                        aria-label={t('model.clip.search')}
                        value={clipKey ?? ''}
                        onChange={(event) => {
                          setClipKey(event.target.value);
                          controls.current.time = 0;
                        }}
                        className="border-border bg-background w-full rounded-md border px-2 py-1.5 text-xs"
                      >
                        {clipOptions.map((option) => (
                          <option key={option.key} value={option.key}>
                            {option.name} ({option.curves})
                          </option>
                        ))}
                      </select>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setPlaying((value) => !value)}
                          className="border-border hover:bg-muted rounded-md border px-2 py-1 text-xs"
                        >
                          {t(playing ? 'model.clip.play' : 'model.clip.pause')}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSeek(0)}
                          className="border-border hover:bg-muted rounded-md border px-2 py-1 text-xs"
                        >
                          {t('model.clip.restart')}
                        </button>
                      </div>
                      <input
                        type="range"
                        aria-label={t('model.clip.duration', {
                          duration: currentClip?.duration.toFixed(2) ?? '—',
                        })}
                        min={0}
                        max={Math.max(currentClip?.duration ?? 1, 0.01)}
                        step={0.01}
                        value={stats?.time ?? 0}
                        onChange={(event) =>
                          handleSeek(Number(event.target.value))
                        }
                        className="w-full"
                      />
                      <p className="text-muted-foreground text-[11px]">
                        {t('model.clip.duration', {
                          duration: currentClip
                            ? currentClip.duration.toFixed(2)
                            : '—',
                        })}{' '}
                        ·{' '}
                        {t(
                          currentClip?.loop
                            ? 'model.clip.loop'
                            : 'model.clip.once'
                        )}
                      </p>
                    </div>
                  )}
                </>
              )}

              <label className="text-muted-foreground flex items-center gap-1.5 text-[11px]">
                <input
                  type="checkbox"
                  checked={humanoidUpdate}
                  onChange={(event) => setHumanoidUpdate(event.target.checked)}
                />
                {t('model.option.humanoid_update')}
              </label>

              {dangling.length > 0 && (
                <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-2 text-[11px] text-amber-600">
                  <div>
                    {t('model.error.dangling', { count: dangling.length })}
                  </div>
                  <div className="mt-0.5 text-[10px] break-words">
                    {t('model.error.dangling_hint', {
                      list: dangling.slice(0, 10).join('；'),
                    })}
                  </div>
                </div>
              )}

              {error && error.kind === 'bundle' && bundle && (
                <div className="border-destructive/40 text-destructive rounded-lg border p-2 text-[11px]">
                  {error.message}
                </div>
              )}

              <div className="border-border border-t pt-2">
                <AssetLoader
                  source={source}
                  fileName={fileName}
                  modelName={activeModel?.name ?? null}
                  cached={cached}
                  warning={assetWarning}
                  compat={
                    bundle && bundle.version < BUNDLE_VERSION
                      ? { version: bundle.version, current: BUNDLE_VERSION }
                      : null
                  }
                  onFiles={(files) => void handleFiles(files)}
                  onReset={handleReset}
                />
              </div>
            </aside>
          ) : null
        }
      />

      {wheelOpen && menu && bundle && !wheelDocked && (
        <ExpressionWheel
          interactionMode={mode === 'stack' ? interactionMode : null}
          onInteractionMode={setInteractionMode}
          mode="modal"
          bundle={bundle}
          index={menu}
          values={active}
          height={height}
          baseHeight={baseHeight}
          onWrite={writeMenuParams}
          onHold={holdMenuParam}
          onHeightChange={handleHeightChange}
          onResetAvatar={resetAvatar}
          onResetHeight={resetHeight}
          onClose={() => setWheelOpen(false)}
        />
      )}
    </div>
  );
}
