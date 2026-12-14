'use client';

import dynamic from 'next/dynamic';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Animator } from '@/lib/unity-animator/animator';
import {
  findDanglingRefs,
  parseBundle,
  summarize,
} from '@/lib/unity-animator/bundle';
import type {
  AvatarBundle,
  BundleParam,
  ParamType,
} from '@/lib/unity-animator/types';
import type { LabControls, LabMode, LabStats } from './_components/lab-canvas';
import { GesturePad, PlayableWeights } from './_components/lab-panels';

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

const BUNDLE_URL = '/avatar/koharu/bundle.json';

/** 常用参数放面板顶部，其余按类型折叠 */
const QUICK_PARAMS = [
  'HAT_ENABLE',
  'SHOES_ENABLE',
  'BIKINI_ENABLE',
  'BAG_ENABLE',
  'GUN_ENABLE',
  'GUN_COVER_ENABLE',
  'BLUSH_TOTAL',
  'PALE_TOTAL',
  'EYE_CONTROL_VERTICAL',
  'EYE_CONTROL_HORIZONTAL',
];

function defaultValue(type: ParamType, raw: number): number {
  if (type === 'bool' || type === 'trigger') return raw ? 1 : 0;
  if (type === 'int') return Math.round(raw);
  return raw;
}

function ParamRow({
  param,
  value,
  onChange,
}: {
  param: BundleParam;
  value: number;
  onChange: (value: number) => void;
}) {
  if (param.type === 'bool' || param.type === 'trigger') {
    const on = value > 0;
    return (
      <button
        type="button"
        onClick={() => onChange(param.type === 'trigger' ? 1 : on ? 0 : 1)}
        className={`flex w-full items-center justify-between rounded-md border px-2 py-1 text-[11px] ${
          on ? 'border-foreground/40 bg-muted' : 'border-border hover:bg-muted'
        }`}
      >
        <span className="truncate font-mono">{param.name}</span>
        <span className={on ? 'text-emerald-500' : 'text-muted-foreground'}>
          {param.type === 'trigger'
            ? on
              ? '已触发'
              : '触发'
            : on
              ? 'ON'
              : 'OFF'}
        </span>
      </button>
    );
  }

  if (param.type === 'int') {
    return (
      <div className="border-border flex items-center gap-1 rounded-md border px-2 py-1 text-[11px]">
        <span className="truncate font-mono">{param.name}</span>
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            aria-label={`${param.name} 减一`}
            className="px-1"
            onClick={() => onChange(value - 1)}
          >
            −
          </button>
          <span className="w-6 text-center tabular-nums">
            {Math.round(value)}
          </span>
          <button
            type="button"
            aria-label={`${param.name} 加一`}
            className="px-1"
            onClick={() => onChange(value + 1)}
          >
            +
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="border-border rounded-md border px-2 py-1 text-[11px]">
      <div className="flex items-center justify-between">
        <span className="truncate font-mono">{param.name}</span>
        <span className="text-muted-foreground tabular-nums">
          {value.toFixed(2)}
        </span>
      </div>
      <input
        type="range"
        aria-label={param.name}
        min={0}
        max={1}
        step={0.01}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="mt-1 w-full"
      />
    </div>
  );
}

export function AvatarLab() {
  const [bundle, setBundle] = useState<AvatarBundle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [clipKey, setClipKey] = useState<string | null>(null);
  const [stats, setStats] = useState<LabStats | null>(null);
  const [playing, setPlaying] = useState(true);
  // three-vrm 的 humanoid 回写会盖掉 Animator 的写入，默认关闭；开着可以对照「被盖掉」的现场
  const [humanoidUpdate, setHumanoidUpdate] = useState(false);
  const [query, setQuery] = useState('');
  // M2 默认跑整个 FX 层栈；M0 的单 clip 模式保留作对照
  const [mode, setMode] = useState<LabMode>('stack');
  const [values, setValues] = useState<Record<string, number>>({});
  const [solo, setSolo] = useState<{ name: string; playable: string } | null>(
    null
  );
  // 播放层权重滑块的本地值：stats 每 400ms 才回来一次，直接绑 stats 会顿
  const [weights, setWeights] = useState<Record<string, number> | null>(null);

  // 播放时间放在可变对象里：每帧读写不触发 React 重渲染
  const controls = useRef<LabControls>({
    playing: true,
    time: 0,
  });
  const animatorRef = useRef<Animator | null>(null);
  const valuesRef = useRef<Record<string, number>>({});

  useEffect(() => {
    controls.current.playing = playing;
  }, [playing]);

  useEffect(() => {
    let cancelled = false;
    fetch(BUNDLE_URL)
      .then((res) => {
        if (!res.ok) throw new Error(`bundle 请求失败：${res.status}`);
        return res.json();
      })
      .then((json) => {
        if (cancelled) return;
        const parsed = parseBundle(json);
        setBundle(parsed);
        const first = Object.keys(parsed.clips).find(
          (key) => parsed.clips[key].curves.length > 0
        );
        setClipKey(first ?? null);

        const initial: Record<string, number> = {};
        for (const param of parsed.params) {
          initial[param.name] = defaultValue(param.type, param.default);
        }
        // 本地预览：这几个参数在 VRChat 里由客户端提供，网页里必须自己补。
        // - Upright/Grounded 不补，base 会一路 Crouching → Prone；
        // - TrackingType 保持 Unity 的默认 0：koharu 的 additive / FX 的 Idle 层
        //   在 TrackingType==6（VRChat 桌面）时切到空 state 去避让桌面 IK，
        //   结果是「站姿完全不呼吸」。网页端没有那套 IK，取 0 才能让 additive 待机叠加。
        const runtime: Record<string, number> = {
          IsLocal: 1,
          Upright: 1,
          Grounded: 1,
          TrackingType: 0,
        };
        for (const [name, value] of Object.entries(runtime)) {
          if (name in initial) initial[name] = value;
        }
        valuesRef.current = initial;
        setValues(initial);
      })
      .catch((err: unknown) => {
        if (!cancelled)
          setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const summary = useMemo(() => (bundle ? summarize(bundle) : null), [bundle]);
  const dangling = useMemo(
    () => (bundle ? findDanglingRefs(bundle) : []),
    [bundle]
  );

  const layers = useMemo(() => {
    const playable =
      bundle?.playables.find((item) => item.id === 'fx') ??
      bundle?.playables[0];
    return playable?.layers ?? [];
  }, [bundle]);

  const quick = useMemo(
    () =>
      QUICK_PARAMS.map((name) =>
        bundle?.params.find((param) => param.name === name)
      ).filter((param): param is BundleParam => Boolean(param)),
    [bundle]
  );

  const filtered = useMemo(() => {
    if (!bundle) return [];
    const q = query.trim().toLowerCase();
    return bundle.params
      .filter((param) => !QUICK_PARAMS.includes(param.name))
      .filter((param) => (q ? param.name.toLowerCase().includes(q) : true));
  }, [bundle, query]);

  const clipOptions = useMemo(() => {
    if (!bundle) return [];
    const q = query.trim().toLowerCase();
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
  }, [bundle, query]);

  const current = bundle && clipKey ? bundle.clips[clipKey] : null;

  const handleSeek = useCallback((value: number) => {
    controls.current.time = value;
    controls.current.playing = false;
    setPlaying(false);
  }, []);

  const handleStats = useCallback((next: LabStats) => setStats(next), []);

  // 动画器晚于参数面板创建：挂上时先把当前参数值灌进去
  const handleAnimator = useCallback((next: Animator | null) => {
    animatorRef.current = next;
    if (!next) return;
    for (const [name, value] of Object.entries(valuesRef.current)) {
      next.setParam(name, value);
    }
  }, []);

  const setParam = useCallback((name: string, value: number) => {
    const next = { ...valuesRef.current, [name]: value };
    valuesRef.current = next;
    setValues(next);
    animatorRef.current?.setParam(name, value);
  }, []);

  const toggleSolo = useCallback(
    (name: string, playable: string) => {
      const same = solo?.name === name && solo?.playable === playable;
      const target = same ? null : { name, playable };
      setSolo(target);
      animatorRef.current?.setSolo(target ? name : null, target?.playable);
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

  return (
    <div className="mt-16 flex h-[calc(100dvh-4rem)] w-full flex-col gap-3 p-3 lg:flex-row">
      <div className="border-border bg-muted/20 relative min-h-[55vh] flex-1 overflow-hidden rounded-xl border">
        {bundle ? (
          <LabCanvas
            bundle={bundle}
            url={bundle.avatar.vrm}
            clipKey={clipKey}
            controls={controls.current}
            mode={mode}
            humanoidUpdate={humanoidUpdate}
            onStats={handleStats}
            onAnimator={handleAnimator}
          />
        ) : (
          <div className="text-muted-foreground grid h-full place-items-center text-sm">
            {error ?? '读取 bundle…'}
          </div>
        )}
        {stats && (
          <div className="border-border bg-background/80 pointer-events-none absolute bottom-3 left-3 rounded-lg border px-3 py-2 font-mono text-[11px] leading-relaxed">
            <div>
              {mode === 'stack'
                ? `tick ${stats.ticked} 层 · 写 ${stats.composited} 槽`
                : `t = ${stats.time.toFixed(2)}s`}
            </div>
            <div className={stats.fps < 45 ? 'text-amber-500' : ''}>
              {stats.fps.toFixed(0)} fps
            </div>
            <div>applied {stats.applied}</div>
            {stats.constraints && (
              <div
                className={
                  stats.constraints.missing.length > 0 ? 'text-amber-500' : ''
                }
              >
                {`约束 ${stats.constraints.applied}/${stats.constraints.total}`}
                {stats.constraints.unsupported.length > 0
                  ? ` · ${stats.constraints.unsupported.join('/')} 未实现`
                  : ''}
              </div>
            )}
            <div className={stats.missingNode > 0 ? 'text-amber-500' : ''}>
              missingNode {stats.missingNode}
            </div>
            <div className={stats.missingMorph > 0 ? 'text-amber-500' : ''}>
              missingMorph {stats.missingMorph}
            </div>
            <div className={stats.missingMaterial > 0 ? 'text-amber-500' : ''}>
              missingMaterial {stats.missingMaterial}
            </div>
          </div>
        )}
      </div>

      <aside className="border-border w-full shrink-0 space-y-3 overflow-y-auto rounded-xl border p-3 lg:w-[360px]">
        <div>
          <h1 className="text-sm font-medium">Animator 运行时调试台</h1>
          <p className="text-muted-foreground mt-1 text-[11px] leading-relaxed">
            {mode === 'stack'
              ? `M3：五个播放层 ${layers.length > 0 ? `（FX ${layers.length} 层）` : ''}按 VRChat 顺序堆叠求值，Base→Additive→Gesture→Action→FX。`
              : 'M0：单 clip 直接写入，用于校验路径绑定与坐标换算。'}
          </p>
        </div>

        <div className="flex gap-1">
          <button
            type="button"
            onClick={() => setMode('stack')}
            className={`flex-1 rounded-md border px-2 py-1 text-xs ${
              mode === 'stack'
                ? 'border-foreground/40 bg-muted'
                : 'border-border hover:bg-muted'
            }`}
          >
            层栈
          </button>
          <button
            type="button"
            onClick={() => setMode('clip')}
            className={`flex-1 rounded-md border px-2 py-1 text-xs ${
              mode === 'clip'
                ? 'border-foreground/40 bg-muted'
                : 'border-border hover:bg-muted'
            }`}
          >
            单 clip
          </button>
        </div>

        {summary && (
          <dl className="text-muted-foreground grid grid-cols-3 gap-1 text-[11px]">
            <div>层 {summary.layers}</div>
            <div>状态 {summary.states}</div>
            <div>clip {summary.clips}</div>
          </dl>
        )}

        {mode === 'stack' ? (
          <>
            <div>
              <div className="text-muted-foreground mb-1 text-[11px]">
                五个播放层（实时权重，可拖）
              </div>
              <PlayableWeights
                playables={playableStats}
                onWeight={setPlayableWeight}
              />
            </div>

            <div>
              <div className="text-muted-foreground mb-1 text-[11px]">
                手势盘（驱动 GestureLeft / GestureRight）
              </div>
              <GesturePad
                left={active.GestureLeft ?? 0}
                right={active.GestureRight ?? 0}
                onChange={(param, value) => setParam(param, value)}
              />
            </div>

            <div className="grid grid-cols-2 gap-1">
              {quick.map((param) => (
                <div
                  key={param.name}
                  className={param.type === 'float' ? 'col-span-2' : ''}
                >
                  <ParamRow
                    param={param}
                    value={active[param.name] ?? 0}
                    onChange={(value) => setParam(param.name, value)}
                  />
                </div>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索参数"
                aria-label="搜索参数"
                className="border-border focus:border-foreground/40 w-full rounded-md border bg-transparent px-2 py-1 text-[11px] outline-none"
              />
            </div>

            <div className="max-h-[220px] space-y-1 overflow-y-auto pr-1">
              {filtered.map((param) => (
                <ParamRow
                  key={param.name}
                  param={param}
                  value={active[param.name] ?? 0}
                  onChange={(value) => setParam(param.name, value)}
                />
              ))}
            </div>

            <div>
              <div className="text-muted-foreground mb-1 flex items-center justify-between text-[11px]">
                <span>层（点名字只看这一层）</span>
                {solo && (
                  <button
                    type="button"
                    className="underline"
                    onClick={() => toggleSolo(solo.name, solo.playable)}
                  >
                    取消 solo
                  </button>
                )}
              </div>
              <div className="max-h-[260px] space-y-0.5 overflow-y-auto pr-1 font-mono text-[10px]">
                {(stats?.layers ?? []).map((layer) => {
                  const isSolo =
                    solo?.name === layer.name &&
                    solo?.playable === layer.playable;
                  return (
                    <button
                      key={`${layer.playable}/${layer.index}/${layer.name}`}
                      type="button"
                      onClick={() => toggleSolo(layer.name, layer.playable)}
                      className={`flex w-full items-center gap-1 rounded px-1 py-0.5 text-left ${
                        isSolo
                          ? 'bg-muted'
                          : layer.weight === 0
                            ? 'text-muted-foreground/60 hover:bg-muted/50'
                            : 'hover:bg-muted/50'
                      }`}
                    >
                      <span className="w-9 shrink-0 truncate opacity-50">
                        {layer.playable}
                      </span>
                      <span className="w-8 shrink-0 text-center opacity-70">
                        w{layer.weight.toFixed(2)}
                      </span>
                      {layer.mask >= 0 && (
                        <span className="shrink-0 text-amber-500">M</span>
                      )}
                      <span className="truncate">{layer.state}</span>
                      {layer.progress !== null && (
                        <span className="ml-auto shrink-0 opacity-60">
                          {(layer.progress * 100).toFixed(0)}%
                        </span>
                      )}
                    </button>
                  );
                })}
                {!stats?.layers?.length && (
                  <p className="text-[11px] text-amber-600">
                    还没有层快照，检查 bundle 里是否有 FX 播放层。
                  </p>
                )}
              </div>
            </div>
          </>
        ) : (
          <div className="space-y-2">
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="筛选 clip 名"
              aria-label="筛选 clip 名"
              className="border-border focus:border-foreground/40 w-full rounded-md border bg-transparent px-2 py-1.5 text-xs outline-none"
            />
            <select
              aria-label="选择 clip"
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
                {playing ? '暂停' : '播放'}
              </button>
              <button
                type="button"
                onClick={() => handleSeek(0)}
                className="border-border hover:bg-muted rounded-md border px-2 py-1 text-xs"
              >
                回到 0
              </button>
            </div>
            <input
              type="range"
              aria-label="播放进度"
              min={0}
              max={Math.max(current?.duration ?? 1, 0.01)}
              step={0.01}
              value={stats?.time ?? 0}
              onChange={(event) => handleSeek(Number(event.target.value))}
              className="w-full"
            />
            <p className="text-muted-foreground text-[11px]">
              时长 {current ? current.duration.toFixed(2) : '—'}s ·
              {current?.loop ? ' 循环' : ' 单次'}
            </p>
          </div>
        )}

        <label className="text-muted-foreground flex items-center gap-1.5 text-[11px]">
          <input
            type="checkbox"
            checked={humanoidUpdate}
            onChange={(event) => setHumanoidUpdate(event.target.checked)}
          />
          VRM humanoid 回写（开启会盖掉动画，默认关闭）
        </label>

        {dangling.length > 0 && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-2 text-[11px] text-amber-600">
            悬空引用 {dangling.length} 条：{dangling.slice(0, 3).join('；')}
          </div>
        )}

        {error && (
          <div className="border-destructive/40 text-destructive rounded-lg border p-2 text-[11px]">
            {error}
          </div>
        )}
      </aside>
    </div>
  );
}
