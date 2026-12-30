'use client';

import {
  ArrowLeft,
  Eye,
  EyeOff,
  LayoutGrid,
  MessageCircle,
  MousePointer2,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  SlidersHorizontal,
} from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/shadcn-ui/button';
import { MorphingText } from '@/components/shadcn-ui/morphing-text';
import { Progress } from '@/components/shadcn-ui/progress';
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/shadcn-ui/sheet';
import { Slider } from '@/components/shadcn-ui/slider';
import { Toggle } from '@/components/shadcn-ui/toggle';
import { useT } from '@/i18n/dictionary-provider';
import { cn, formatSize } from '@/utils/utils';
import type { Quality } from './assets';
import { createSpineReader, type SpineSource } from './cache';
import type { SpineLoadState } from './loading';
import type { mountScene, Preferences } from './scene';

interface Character extends SpineSource {
  id: string;
  name: string;
  preview: string;
}

function LoadingProgress({ state }: { state: SpineLoadState }) {
  const t = useT();
  const label = t('wallpaper.loading.' + state.stage);
  const percent =
    state.stage !== 'prepare' && state.total
      ? Math.floor((state.received / state.total) * 100)
      : null;
  return (
    <div className="w-80 max-w-[85%] space-y-2.5">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span role="status" className="text-white/80">
          {label}
        </span>
        {percent !== null && (
          <span className="font-medium tabular-nums">{percent}%</span>
        )}
      </div>
      <Progress
        aria-label={label}
        value={percent}
        className="h-1.5 bg-white/15 [&>[data-slot=progress-indicator]]:bg-sky-300"
      />
      <div className="h-4 text-center text-xs text-white/60 tabular-nums">
        {state.stage !== 'prepare' &&
          state.total !== null &&
          `${formatSize(state.received)} / ${formatSize(state.total)}`}
      </div>
    </div>
  );
}

function Preview({
  character,
  size,
  className,
}: {
  character: Character;
  size: number;
  className: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let url: string | undefined;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      createSpineReader(
        character,
        signal
      )('preview.gif')
        .then((blob) => {
          if (signal.aborted) return;
          url = URL.createObjectURL(blob);
          setSrc(url);
        })
        .catch(() => {
          if (!signal.aborted) setSrc(character.preview);
        });
    });
    observer.observe(ref.current!);
    return () => {
      observer.disconnect();
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [character]);
  return (
    <span
      ref={ref}
      style={{ width: size, maxWidth: '100%' }}
      className={cn(
        'inline-block aspect-square shrink-0 overflow-hidden bg-white/10',
        className
      )}
    >
      {src && (
        <Image
          unoptimized
          src={src}
          alt=""
          width={size}
          height={size}
          className="size-full object-cover"
        />
      )}
    </span>
  );
}
const defaults: Preferences = {
  zoom: 1,
  offsetX: 0,
  offsetY: 0,
  tracking: true,
  trackingStrength: 4,
  trail: true,
  musicVolume: 0.3,
  volume: 0.5,
  paused: false,
};
const glass =
  'rounded-full border border-white/20 bg-black/45 text-white shadow-sm backdrop-blur-xl hover:bg-black/65 hover:text-white';
const ranges = [
  ['musicVolume', 0, 1],
  ['volume', 0, 1],
  ['trackingStrength', 0.5, 5],
  ['zoom', 0.5, 2],
  ['offsetX', -0.7, 0.7],
  ['offsetY', -0.7, 0.7],
] as const;

export function SpinePlayer({
  characters,
  initialCharacter,
  lang,
}: {
  characters: Character[];
  initialCharacter: Character;
  lang: string;
}) {
  const t = useT();
  const [current, setCurrent] = useState(initialCharacter);
  const [options, setOptions] = useState(defaults);
  const [preferredQuality, setQuality] = useState<Quality>('2k');
  const qualities = (['2k', '4k', '8k'] as const).filter((q) =>
    Object.keys(current.versions).some(
      (file) => file.startsWith(`models/${q}/`) && file.endsWith('.skel')
    )
  );
  const quality = qualities.includes(preferredQuality)
    ? preferredQuality
    : (qualities[0] ?? '2k');
  const [hidden, setHidden] = useState(false);
  const [revision, setRevision] = useState(0);
  const retry = useRef(false);
  const [line, setLine] = useState('');
  const [loading, setLoading] = useState<SpineLoadState>({ stage: 'prepare' });
  const [status, setStatus] = useState<'loading' | 'playing' | 'error'>(
    'loading'
  );
  const host = useRef<HTMLDivElement>(null);
  const preferences = useRef(options);
  const [idle, setIdle] = useState(false);
  const scene = useRef<Awaited<ReturnType<typeof mountScene>> | null>(null);
  useEffect(() => {
    preferences.current = options;
    scene.current?.syncPreferences();
  }, [options]);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const controller = new AbortController();
    const { signal } = controller;
    const refresh = retry.current;
    retry.current = false;
    setStatus('loading');
    setLoading({ stage: 'prepare' });
    setIdle(false);
    setLine('');
    import('./scene')
      .then(({ mountScene }) =>
        mountScene({
          host: element,
          source: current,
          refresh,
          quality,
          lang,
          signal,
          preferences: () => preferences.current,
          caption: setLine,
          report: setLoading,
          onIdle: () => setIdle(true),
        })
      )
      .then((api) => {
        if (signal.aborted) return;
        scene.current = api;
        setStatus('playing');
      })
      .catch((error) => {
        if (signal.aborted) return;
        controller.abort();
        console.error('Spine', error);
        setStatus('error');
        setHidden(false);
      });
    return () => {
      controller.abort();
      scene.current = null;
    };
  }, [current, quality, lang, revision]);

  function update(patch: Partial<Preferences>) {
    setOptions((previous) => ({ ...previous, ...patch }));
  }
  function restart() {
    retry.current = true;
    update({ paused: false });
    setRevision((n) => n + 1);
  }
  function select(character: Character) {
    if (character.id === current.id) return;
    const url = new URL(window.location.href);
    url.pathname = `/${lang}/experience/wallpaper/${character.id}`;
    window.history.replaceState(null, '', url);
    document.title = `${t('wallpaper.title')}-${character.name}`;
    setLine('');
    setCurrent(character);
    update({ zoom: 1, offsetX: 0, offsetY: 0, paused: false });
  }
  const label = options.paused ? t('wallpaper.play') : t('wallpaper.pause');
  return (
    <div className="fixed inset-0 isolate z-[60] overflow-hidden bg-slate-950 text-white">
      <div
        ref={host}
        className="absolute inset-0 touch-none select-none [&_canvas]:block"
      />
      {status !== 'playing' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-slate-950">
          <Preview
            key={current.base}
            character={current}
            size={112}
            className="rounded-3xl"
          />
          <strong className="text-xl">{current.name}</strong>
          {status === 'loading' ? (
            <LoadingProgress state={loading} />
          ) : (
            <p role="alert" className="text-sm text-white/75">
              {t('wallpaper.error')}
            </p>
          )}
          {status === 'error' && (
            <Button variant="secondary" onClick={restart}>
              {t('wallpaper.retry')}
            </Button>
          )}
        </div>
      )}
      <p
        key={current.id}
        aria-live="polite"
        className={cn(
          'pointer-events-none absolute inset-x-4 bottom-28 mx-auto max-w-xl rounded-2xl bg-black/55 px-6 py-4 text-center whitespace-pre-line shadow-lg backdrop-blur-md',
          !line &&
            'opacity-0 transition-opacity duration-1000 motion-reduce:transition-none'
        )}
      >
        <MorphingText text={line} className="font-medium wrap-anywhere" />
      </p>
      <div className="absolute top-4 right-4 flex gap-2 sm:top-6 sm:right-6">
        {!hidden && (
          <Sheet>
            <SheetTrigger asChild>
              <Button
                variant="ghost"
                className={glass}
                size="icon-lg"
                aria-label={t('wallpaper.settings')}
              >
                <SlidersHorizontal />
              </Button>
            </SheetTrigger>
            <SheetContent
              className="overflow-y-auto sm:max-w-sm"
              overlayClassName="bg-black/20"
            >
              <SheetHeader>
                <SheetTitle>{t('wallpaper.settings')}</SheetTitle>
                <SheetDescription>{t('wallpaper.hint')}</SheetDescription>
              </SheetHeader>
              <div className="space-y-7 px-5 pb-8">
                <div>
                  <p className="mb-3 text-sm font-medium">
                    {t('wallpaper.quality')}
                  </p>
                  <div className="flex gap-2">
                    {(['2k', '4k', '8k'] as const).map((q) => (
                      <Button
                        key={q}
                        disabled={!qualities.includes(q)}
                        className="flex-1"
                        variant={quality === q ? 'default' : 'outline'}
                        aria-pressed={quality === q}
                        onClick={() => {
                          setQuality(q);
                          update({ paused: false });
                        }}
                      >
                        {q.toUpperCase()}
                      </Button>
                    ))}
                  </div>
                </div>
                {ranges.map(([key, min, max]) => (
                  <div key={key}>
                    <div className="mb-4 flex justify-between text-sm">
                      <span id={key}>{t('wallpaper.' + key)}</span>
                      <span className="text-muted-foreground tabular-nums">
                        {Math.round(options[key] * 100)}%
                      </span>
                    </div>
                    <Slider
                      aria-labelledby={key}
                      disabled={key === 'trackingStrength' && !options.tracking}
                      value={[options[key]]}
                      min={min}
                      max={max}
                      step={0.01}
                      onValueChange={([v]) => update({ [key]: v })}
                    />
                  </div>
                ))}
                <div className="grid grid-cols-2 gap-2">
                  <Toggle
                    variant="outline"
                    pressed={options.tracking}
                    onPressedChange={(tracking) => update({ tracking })}
                    className="w-full"
                  >
                    {options.tracking ? <Eye /> : <EyeOff />}
                    {t('wallpaper.tracking')}
                  </Toggle>
                  <Toggle
                    variant="outline"
                    pressed={options.trail}
                    onPressedChange={(trail) => update({ trail })}
                    className="w-full"
                  >
                    <MousePointer2 />
                    {t('wallpaper.trail')}
                  </Toggle>
                </div>
                <Button
                  variant="secondary"
                  className="w-full"
                  onClick={() => {
                    setOptions(defaults);
                    setQuality('2k');
                  }}
                >
                  {t('wallpaper.reset')}
                </Button>
              </div>
            </SheetContent>
          </Sheet>
        )}
        <Button
          size="icon-lg"
          variant="ghost"
          className={cn(
            glass,
            hidden && 'opacity-20 hover:opacity-100 focus-visible:opacity-100'
          )}
          aria-label={t(hidden ? 'wallpaper.show' : 'wallpaper.hide')}
          onClick={() => setHidden(!hidden)}
        >
          {hidden ? <Eye /> : <EyeOff />}
        </Button>
      </div>
      {!hidden && (
        <>
          <Button
            asChild
            variant="ghost"
            size="icon-lg"
            className={cn(glass, 'absolute top-4 left-4 sm:top-6 sm:left-6')}
          >
            <Link
              href={`/${lang}/experience/wallpaper`}
              aria-label={t('wallpaper.back')}
            >
              <ArrowLeft />
            </Link>
          </Button>
          <div className="absolute bottom-[max(1.25rem,env(safe-area-inset-bottom))] left-1/2 flex w-max max-w-[95vw] -translate-x-1/2 items-center gap-1 rounded-full border border-white/20 bg-black/50 p-1.5 shadow-xl backdrop-blur-xl">
            <Sheet>
              <SheetTrigger asChild>
                <Button
                  variant="ghost"
                  aria-label={t('wallpaper.choose')}
                  className="h-11 gap-2 rounded-full pr-3 pl-1 hover:bg-white/15 hover:text-white"
                >
                  {status === 'playing' && (
                    <Preview
                      key={current.base}
                      character={current}
                      size={36}
                      className="rounded-full"
                    />
                  )}
                  <span className="max-w-[27vw] truncate">{current.name}</span>
                  <LayoutGrid className="opacity-70" />
                </Button>
              </SheetTrigger>
              <SheetContent side="left" className="w-[90vw] sm:max-w-md">
                <SheetHeader>
                  <SheetTitle>{t('wallpaper.choose')}</SheetTitle>
                  <SheetDescription>{t('wallpaper.hint')}</SheetDescription>
                </SheetHeader>
                <div className="grid grid-cols-3 gap-x-3 gap-y-5 overflow-y-auto px-4 pt-1 pb-6">
                  {characters.map((item) => (
                    <SheetClose key={item.id} asChild>
                      <button
                        type="button"
                        aria-pressed={item.id === current.id}
                        onClick={() => select(item)}
                        className="group cursor-pointer text-sm"
                      >
                        <Preview
                          character={item}
                          size={150}
                          className={cn(
                            'mb-2 aspect-square w-full rounded-xl object-cover transition-opacity group-hover:opacity-80',
                            item.id === current.id &&
                              'ring-primary ring-2 ring-offset-2'
                          )}
                        />
                        {item.name}
                      </button>
                    </SheetClose>
                  ))}
                </div>
              </SheetContent>
            </Sheet>
            <span className="mx-1 h-5 w-px bg-white/25" />
            <Button
              variant="ghost"
              size="icon"
              className="rounded-full hover:bg-white/15 hover:text-white"
              disabled={status !== 'playing'}
              aria-label={t(idle ? 'wallpaper.replay' : 'wallpaper.skip')}
              title={t(idle ? 'wallpaper.replay' : 'wallpaper.skip')}
              onClick={() => {
                update({ paused: false });
                scene.current?.intro(!idle);
                setIdle(!idle);
              }}
            >
              {idle ? <RotateCcw /> : <SkipForward />}
            </Button>
            <Button
              variant="ghost"
              size="icon-lg"
              disabled={status !== 'playing'}
              className="rounded-full bg-white text-black hover:bg-white/90 hover:text-black"
              aria-label={label}
              title={label}
              onClick={() => update({ paused: !options.paused })}
            >
              {options.paused ? <Play /> : <Pause />}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="rounded-full hover:bg-white/15 hover:text-white"
              disabled={status !== 'playing' || !idle || options.paused}
              aria-label={t('wallpaper.talk')}
              title={t('wallpaper.talk')}
              onClick={() => scene.current?.talk()}
            >
              <MessageCircle />
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
