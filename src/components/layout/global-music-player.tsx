'use client';

import { PlayMode, useMusic } from '@/context/music-provider';
import {
  AudioLines,
  ListMusic,
  LucideProps,
  Minimize2,
  Music,
  Pause,
  Play,
  Repeat,
  RotateCw,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import Image from 'next/image';
import React, { useRef, useState } from 'react';
import { Slider } from '@/components/shadcn-ui/slider';
import { useClickOutside } from '@/hooks/use-click-outside';
import { useT } from '@/i18n/dictionary-provider';
import { trackEvent } from '@/utils/tracker';
import { cn } from '@/utils/utils';

const formatTime = (time: number) => {
  const minutes = Math.floor(time / 60);
  const seconds = Math.floor(time % 60);
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
};

type LucideIcon = React.ForwardRefExoticComponent<
  Omit<LucideProps, 'ref'> & React.RefAttributes<SVGSVGElement>
>;

/** 唱臂落针 / 抬起的弹簧参数 */
const TONEARM_SPRING = {
  type: 'spring',
  stiffness: 220,
  damping: 22,
} as const;

/** 收起 / 展开面板的弹簧参数 */
const PANEL_SPRING = {
  type: 'spring',
  stiffness: 320,
  damping: 30,
} as const;

interface VinylDiscProps {
  cover: string;
  name: string;
  isPlaying: boolean;
  className?: string;
}

/** 黑胶唱片：外圈沟槽 + 旋转封面 + 中心孔 */
function VinylDisc({ cover, name, isPlaying, className }: VinylDiscProps) {
  return (
    <div
      className={cn(
        'relative aspect-square rounded-full bg-neutral-950 p-[7%] shadow-[0_10px_30px_-12px_rgba(0,0,0,0.6),inset_0_0_0_1px_rgba(255,255,255,0.06)]',
        className
      )}
    >
      {/* 沟槽反光 */}
      <span
        className="pointer-events-none absolute inset-0 rounded-full bg-[conic-gradient(from_210deg,rgba(255,255,255,0.14),transparent_26%,rgba(255,255,255,0.05)_50%,transparent_76%,rgba(255,255,255,0.14))]"
        aria-hidden
      />
      <Image
        width={128}
        height={128}
        src={cover}
        alt={name}
        unoptimized
        className="animate-spin-slow h-full w-full rounded-full object-cover"
        style={{ animationPlayState: isPlaying ? 'running' : 'paused' }}
      />
      {/* 中心孔 */}
      <span
        className="bg-background/80 absolute top-1/2 left-1/2 h-[9%] w-[9%] -translate-x-1/2 -translate-y-1/2 rounded-full ring-1 ring-black/30"
        aria-hidden
      />
    </div>
  );
}

/** 唱臂：播放时落到唱片上，暂停时抬起 */
function Tonearm({ isPlaying }: { isPlaying: boolean }) {
  return (
    <div className="pointer-events-none absolute inset-0 z-10" aria-hidden>
      <m.div
        className="bg-foreground/70 absolute top-1 right-0 h-1.5 w-[62%] origin-right rounded-full shadow-sm"
        animate={{ rotate: isPlaying ? -26 : 16 }}
        transition={TONEARM_SPRING}
      >
        {/* 转轴 */}
        <span className="border-background/70 bg-foreground/80 absolute top-1/2 -right-2 h-5 w-5 -translate-y-1/2 rounded-full border" />
        {/* 唱头 */}
        <span className="bg-foreground/80 absolute top-1/2 -left-1 h-2.5 w-3 -translate-y-1/2 rounded-[2px]" />
      </m.div>
    </div>
  );
}

interface CollapsedPlayerProps {
  song: Music;
  isPlaying: boolean;
  onExpand: () => void;
}

/** 收起状态：悬浮黑胶唱片 */
function CollapsedPlayer({ song, isPlaying, onExpand }: CollapsedPlayerProps) {
  const t = useT();
  const Icon = isPlaying ? Pause : Play;
  return (
    <m.button
      type="button"
      onClick={onExpand}
      aria-label={t('global-music-player.expand')}
      title={t('global-music-player.expand')}
      initial={{ scale: 0.7, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      exit={{ scale: 0.7, opacity: 0 }}
      transition={PANEL_SPRING}
      className="group focus-visible:ring-ring relative block h-16 w-16 cursor-pointer rounded-full focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none"
    >
      <VinylDisc
        cover={song.cover}
        name={song.name}
        isPlaying={isPlaying}
        className="h-full w-full"
      />
      <span className="absolute inset-0 flex items-center justify-center rounded-full bg-black/25 transition-opacity sm:bg-black/0 sm:opacity-0 sm:group-hover:bg-black/25 sm:group-hover:opacity-100">
        <Icon className="ml-0.5 h-4 w-4 text-white" />
      </span>
    </m.button>
  );
}

interface PlayerViewProps {
  song: Music;
  isPlaying: boolean;
  progress: number;
  duration: number;
  volume: number;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (time: number) => void;
  onSetVolume: (volume: number) => void;
}

/** 展开面板 - 播放器视图 */
function PlayerView({
  song,
  isPlaying,
  progress,
  duration,
  volume,
  onTogglePlay,
  onPrev,
  onNext,
  onSeek,
  onSetVolume,
}: PlayerViewProps) {
  const t = useT();
  const Icon = isPlaying ? Pause : Play;
  const playButtonText = isPlaying
    ? t('global-music-player.pause')
    : t('global-music-player.play');

  return (
    <div className="flex flex-col gap-3">
      {/* 唱片 + 歌曲信息（移动端横排，桌面端竖排） */}
      <div className="flex items-center gap-4 sm:flex-col sm:gap-3">
        <div className="relative h-[92px] w-[92px] shrink-0 sm:h-32 sm:w-32">
          <VinylDisc
            cover={song.cover}
            name={song.name}
            isPlaying={isPlaying}
            className="h-full w-full"
          />
          <Tonearm isPlaying={isPlaying} />
        </div>
        <div className="min-w-0 flex-1 sm:w-full sm:text-center">
          <p className="text-foreground truncate text-sm font-semibold">
            {song.name}
          </p>
          <p className="text-muted-foreground mt-0.5 truncate text-xs">
            {song.artist}
          </p>
        </div>
      </div>

      {/* 进度 */}
      <div className="space-y-1">
        <Slider
          min={0}
          max={duration > 0 ? duration : 1}
          step={1}
          value={[Math.min(progress, duration > 0 ? duration : 1)]}
          onValueChange={([value]) => onSeek(value)}
          disabled={duration <= 0}
          aria-label={t('global-music-player.progress')}
          className="w-full"
        />
        <div className="text-muted-foreground flex justify-between text-[11px] tabular-nums">
          <span>{formatTime(progress)}</span>
          <span>{formatTime(duration)}</span>
        </div>
      </div>

      {/* 播放控制 */}
      <div className="flex items-center justify-center gap-3">
        <button
          type="button"
          onClick={onPrev}
          aria-label={t('global-music-player.prev')}
          title={t('global-music-player.prev')}
          className="hover:bg-accent/60 text-foreground/70 hover:text-foreground cursor-pointer rounded-full p-2 transition-colors"
        >
          <SkipBack className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={onTogglePlay}
          aria-label={playButtonText}
          title={playButtonText}
          className="bg-primary text-primary-foreground cursor-pointer rounded-full p-3 shadow-md transition-transform hover:scale-105 active:scale-95"
        >
          <Icon className="ml-0.5 h-5 w-5" />
        </button>
        <button
          type="button"
          onClick={onNext}
          aria-label={t('global-music-player.next')}
          title={t('global-music-player.next')}
          className="hover:bg-accent/60 text-foreground/70 hover:text-foreground cursor-pointer rounded-full p-2 transition-colors"
        >
          <SkipForward className="h-4 w-4" />
        </button>
      </div>

      {/* 音量 */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => onSetVolume(volume > 0 ? 0 : 0.7)}
          aria-label={
            volume > 0
              ? t('global-music-player.mute')
              : t('global-music-player.unmute')
          }
          title={
            volume > 0
              ? t('global-music-player.mute')
              : t('global-music-player.unmute')
          }
          className="hover:bg-accent/60 text-foreground/70 hover:text-foreground cursor-pointer rounded-full p-1.5 transition-colors"
        >
          {volume > 0 ? (
            <Volume2 className="h-4 w-4" />
          ) : (
            <VolumeX className="h-4 w-4" />
          )}
        </button>
        <Slider
          min={0}
          max={1}
          step={0.1}
          value={[volume]}
          onValueChange={([value]) => onSetVolume(value)}
          aria-label={t('global-music-player.volume')}
          className="flex-1"
        />
      </div>
    </div>
  );
}

interface PlaylistViewProps {
  playlist: Music[];
  currentMusicId: string;
  isPlaying: boolean;
  onSwitch: (index: number, song: Music) => void;
}

/** 展开面板 - 播放列表视图 */
function PlaylistView({
  playlist,
  currentMusicId,
  isPlaying,
  onSwitch,
}: PlaylistViewProps) {
  const t = useT();
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between px-1">
        <h3 className="text-foreground text-sm font-semibold">
          {t('global-music-player.playlist')}
        </h3>
        <span className="text-muted-foreground text-[11px] tabular-nums">
          {playlist.length}
        </span>
      </div>
      <ul className="flex max-h-[42dvh] flex-col gap-0.5 overflow-y-auto pr-0.5 sm:max-h-[300px]">
        {playlist.map((song, index) => {
          const active = song.id === currentMusicId;
          return (
            <li key={song.id}>
              <button
                type="button"
                onClick={() => onSwitch(index, song)}
                className={cn(
                  'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors',
                  active ? 'bg-primary/10' : 'hover:bg-accent/60'
                )}
              >
                <span className="bg-muted relative h-8 w-8 shrink-0 overflow-hidden rounded-md">
                  <Image
                    width={32}
                    height={32}
                    src={song.cover}
                    alt={song.name}
                    unoptimized
                    className="h-full w-full object-cover"
                  />
                </span>
                <span className="min-w-0 flex-1">
                  <span
                    className={cn(
                      'block truncate text-[13px] font-medium',
                      active ? 'text-primary' : 'text-foreground'
                    )}
                  >
                    {song.name}
                  </span>
                  <span className="text-muted-foreground block truncate text-[11px]">
                    {song.artist}
                  </span>
                </span>
                {active ? (
                  <AudioLines
                    className={cn(
                      'text-primary h-4 w-4 shrink-0',
                      !isPlaying && 'opacity-40'
                    )}
                  />
                ) : (
                  <span className="text-muted-foreground text-[11px] tabular-nums">
                    {index + 1}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

interface PlayerControlsProps {
  currentView: 'player' | 'playlist';
  playModeText: string;
  PlayModeIcon: LucideIcon;
  onSetView: (view: 'player' | 'playlist') => void;
  onCycleMode: () => void;
  onCollapse: () => void;
}

/** 展开面板 - 底部视图切换与播放模式 */
function PlayerControls({
  currentView,
  playModeText,
  PlayModeIcon,
  onSetView,
  onCycleMode,
  onCollapse,
}: PlayerControlsProps) {
  const t = useT();
  return (
    <div className="border-border/50 flex items-center justify-between gap-2 border-t pt-2.5">
      <div className="bg-muted/70 flex items-center gap-1 rounded-full p-1">
        <button
          type="button"
          onClick={() => onSetView('player')}
          aria-label={t('global-music-player.play')}
          title={t('global-music-player.play')}
          aria-pressed={currentView === 'player'}
          className={cn(
            'cursor-pointer rounded-full p-1.5 transition-colors',
            currentView === 'player'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          )}
        >
          <Music className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => onSetView('playlist')}
          aria-label={t('global-music-player.playlist')}
          title={t('global-music-player.playlist')}
          aria-pressed={currentView === 'playlist'}
          className={cn(
            'cursor-pointer rounded-full p-1.5 transition-colors',
            currentView === 'playlist'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          )}
        >
          <ListMusic className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={onCycleMode}
          title={playModeText}
          className="text-muted-foreground hover:text-foreground flex cursor-pointer items-center gap-1.5 rounded-full px-2 py-1.5 transition-colors"
        >
          <PlayModeIcon className="h-4 w-4" />
          <span className="text-[11px]">{playModeText}</span>
        </button>
      </div>
      <button
        type="button"
        onClick={onCollapse}
        aria-label={t('global-music-player.collapse')}
        title={t('global-music-player.collapse')}
        className="hover:bg-accent/60 text-foreground/70 hover:text-foreground cursor-pointer rounded-full p-2 transition-colors"
      >
        <Minimize2 className="h-4 w-4" />
      </button>
    </div>
  );
}

interface ExpandedPlayerProps {
  playerRef: React.RefObject<HTMLDivElement | null>;
  currentMusic: Music;
  isPlaying: boolean;
  progress: number;
  duration: number;
  volume: number;
  playlist: Music[];
  currentView: 'player' | 'playlist';
  playModeText: string;
  PlayModeIcon: LucideIcon;
  onSetView: (view: 'player' | 'playlist') => void;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (time: number) => void;
  onSetVolume: (volume: number) => void;
  onSwitch: (index: number, song: Music) => void;
  onCycleMode: () => void;
  onCollapse: () => void;
}

/** 展开状态的面板（播放器/播放列表 左右滑动切换） */
function ExpandedPlayer({
  playerRef,
  currentMusic,
  isPlaying,
  progress,
  duration,
  volume,
  playlist,
  currentView,
  playModeText,
  PlayModeIcon,
  onSetView,
  onTogglePlay,
  onPrev,
  onNext,
  onSeek,
  onSetVolume,
  onSwitch,
  onCycleMode,
  onCollapse,
}: ExpandedPlayerProps) {
  return (
    <div className="flex w-full flex-col gap-3" ref={playerRef}>
      {/* 移动端抽屉把手 */}
      <span
        className="bg-muted-foreground/30 mx-auto h-1.5 w-10 rounded-full sm:hidden"
        aria-hidden
      />

      {/* pt-6 给抬起的唱臂留出空间，避免被 overflow-hidden 裁掉 */}
      <div className="relative overflow-hidden pt-6">
        <div
          className="flex transition-transform duration-300 ease-out"
          style={{
            transform: `translateX(-${currentView === 'player' ? 0 : 100}%)`,
          }}
        >
          <div className="w-full flex-shrink-0">
            <PlayerView
              song={currentMusic}
              isPlaying={isPlaying}
              progress={progress}
              duration={duration}
              volume={volume}
              onTogglePlay={onTogglePlay}
              onPrev={onPrev}
              onNext={onNext}
              onSeek={onSeek}
              onSetVolume={onSetVolume}
            />
          </div>

          <div className="w-full flex-shrink-0">
            <PlaylistView
              playlist={playlist}
              currentMusicId={currentMusic.id}
              isPlaying={isPlaying}
              onSwitch={onSwitch}
            />
          </div>
        </div>
      </div>

      <PlayerControls
        currentView={currentView}
        playModeText={playModeText}
        PlayModeIcon={PlayModeIcon}
        onSetView={onSetView}
        onCycleMode={onCycleMode}
        onCollapse={onCollapse}
      />
    </div>
  );
}

export function GlobalMusicPlayer() {
  const {
    currentMusic,
    isPlaying,
    progress,
    duration,
    volume,
    playlist,
    isCollapsed,
    playMode,
    togglePlay,
    play,
    prev,
    next,
    seek,
    setVolume,
    setPlayMode,
    setCollapsed,
  } = useMusic();
  const t = useT();
  const playerRef = useRef<HTMLDivElement>(null);
  const [currentView, setCurrentView] = useState<'player' | 'playlist'>(
    'player'
  );

  // 点击面板外部 / 移动端遮罩：收起并回到播放器视图
  useClickOutside(playerRef, () => {
    setCollapsed(true);
    setCurrentView('player');
  });

  const handleSwitch = (index: number, song: Music) => {
    seek(0);
    play(index);
    setCurrentView('player');
    trackEvent('switch_song', { song });
  };

  const mapPlayMode: Record<
    PlayMode,
    {
      nextMode: PlayMode;
      playButtonText: string;
      PlayModeIcon: LucideIcon;
    }
  > = {
    sequential: {
      nextMode: 'random',
      playButtonText: t('global-music-player.sequential'),
      PlayModeIcon: RotateCw,
    },
    random: {
      nextMode: 'loop',
      playButtonText: t('global-music-player.random'),
      PlayModeIcon: Shuffle,
    },
    loop: {
      nextMode: 'sequential',
      playButtonText: t('global-music-player.loop'),
      PlayModeIcon: Repeat,
    },
  };

  if (!currentMusic) {
    return null;
  }

  const playModeText = mapPlayMode[playMode].playButtonText;
  const PlayModeIcon = mapPlayMode[playMode].PlayModeIcon;

  return (
    <AnimatePresence initial={false}>
      {isCollapsed ? (
        <m.div
          key="collapsed"
          className="fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] left-4 z-50 sm:bottom-6 sm:left-6"
        >
          <CollapsedPlayer
            song={currentMusic}
            isPlaying={isPlaying}
            onExpand={() => setCollapsed(false)}
          />
        </m.div>
      ) : (
        <m.div
          key="expanded"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 sm:inset-auto sm:bottom-6 sm:left-6 sm:w-[288px]"
        >
          {/* 移动端遮罩：点击由 useClickOutside 统一收起 */}
          <div
            className="absolute inset-0 bg-black/40 backdrop-blur-[2px] sm:hidden"
            aria-hidden
          />
          <m.div
            initial={{ y: 48, scale: 0.98, opacity: 0 }}
            animate={{ y: 0, scale: 1, opacity: 1 }}
            exit={{ y: 48, scale: 0.98, opacity: 0 }}
            transition={PANEL_SPRING}
            className="border-border/60 bg-card/95 absolute inset-x-0 bottom-0 max-h-[85dvh] overflow-y-auto rounded-t-3xl border px-4 pt-2.5 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-2xl backdrop-blur-xl sm:static sm:max-h-none sm:rounded-2xl sm:border sm:p-3"
          >
            <ExpandedPlayer
              playerRef={playerRef}
              currentMusic={currentMusic}
              isPlaying={isPlaying}
              progress={progress}
              duration={duration}
              volume={volume}
              playlist={playlist}
              currentView={currentView}
              playModeText={playModeText}
              PlayModeIcon={PlayModeIcon}
              onSetView={setCurrentView}
              onTogglePlay={togglePlay}
              onPrev={prev}
              onNext={next}
              onSeek={seek}
              onSetVolume={setVolume}
              onSwitch={handleSwitch}
              onCycleMode={() => setPlayMode(mapPlayMode[playMode].nextMode)}
              onCollapse={() => {
                setCollapsed(true);
                setCurrentView('player');
              }}
            />
          </m.div>
        </m.div>
      )}
    </AnimatePresence>
  );
}
