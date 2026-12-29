'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { createAudioFader, watchTrackEnd } from '@/lib/media/audio-fader';
import { throttle } from '@/utils/utils';

export type PlayMode = 'sequential' | 'random' | 'loop';

interface MusicContextState {
  /** 当前播放的歌曲，null 表示没有歌曲 */
  currentMusic: Music | null;
  /** 是否正在播放 */
  isPlaying: boolean;
  /** 当前播放进度 */
  progress: number;
  /** 歌曲总时长 */
  duration: number;
  /** 音量 */
  volume: number;
  /** 是否展开播放器 */
  isCollapsed: boolean;
  /** 歌曲列表 */
  playlist: Music[];
  /** 播放模式 */
  playMode: PlayMode;
  /** 当前播放的歌曲索引 */
  currentIndex: number;
}

interface MusicContextActions {
  /** 播放指定索引的歌曲 */
  play: (index?: number) => void;
  /** 暂停播放 */
  pause: () => void;
  /** 切换播放状态 */
  togglePlay: () => void;
  /** 播放上一首歌曲 */
  prev: () => void;
  /** 播放下一首歌曲 */
  next: () => void;
  /** 跳转到指定时间点 */
  seek: (time: number) => void;
  /** 设置音量 */
  setVolume: (volume: number) => void;
  /** 设置播放模式 */
  setPlayMode: (mode: PlayMode) => void;
  /** 展开/收起播放器（幂等，便于点击外部与遮罩同时触发时不会反复切换） */
  setCollapsed: (collapsed: boolean) => void;
}

type MusicContextValue = MusicContextState & MusicContextActions;

const MusicContext = createContext<MusicContextValue | undefined>(undefined);

export function useMusic() {
  const context = useContext(MusicContext);
  if (!context) {
    throw new Error('useMusic must be used within MusicProvider');
  }
  return context;
}

interface MusicProviderProps {
  playlist: Music[];
  initialIndex?: number;
  children: React.ReactNode;
}

const STORAGE_KEY_VOLUME = 'music_player_volume';

export function MusicProvider({
  playlist,
  initialIndex = 0,
  children,
}: MusicProviderProps) {
  // 重选同一首也要重新加载，等旧歌淡出后再提交新曲目。
  const [track, setTrack] = useState({ index: initialIndex });
  const currentIndex = track.index;
  const [pendingIndex, setPendingIndex] = useState<number | null>(null);
  // null 表示首次加载，等待元数据就绪后尝试自动播放。
  const [isPlaying, setIsPlaying] = useState<boolean | null>(null);
  const [playMode, setPlayMode] = useState<PlayMode>('sequential');
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(0.7);
  const [isCollapsed, setIsCollapsed] = useState(true);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const faderRef = useRef<ReturnType<typeof createAudioFader> | null>(null);
  const nextRef = useRef<() => void>(() => {});

  // 2. 辅助函数：生成不重复的随机数
  const getRandomIndex = useCallback((current: number, total: number) => {
    if (total <= 1) return 0;
    let index = Math.floor(Math.random() * total);
    while (index === current) {
      index = Math.floor(Math.random() * total);
    }
    return index;
  }, []);
  // 初始化音频元素，从本地存储获取音量和展开状态
  useEffect(() => {
    const savedVolume = parseFloat(
      localStorage.getItem(STORAGE_KEY_VOLUME) || '0.7'
    );
    setVolume(savedVolume);

    const audio = new Audio();
    audio.preload = 'metadata';
    audio.autoplay = false;
    faderRef.current = createAudioFader(audio, savedVolume);
    audioRef.current = audio;

    return () => {
      faderRef.current?.cancel();
      faderRef.current = null;
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = '';
        audioRef.current = null;
      }
    };
  }, []);

  // 音量变化时，更新音频元素音量
  useEffect(() => {
    localStorage.setItem(STORAGE_KEY_VOLUME, volume.toString());
    faderRef.current?.setVolume(volume);
  }, [volume]);

  // 监听pause事件，处理其他程序导致的暂停播放, 并更新播放状态。
  useEffect(() => {
    const handlePause = () => {
      const audio = audioRef.current;
      if (audio?.paused && !audio.ended) setIsPlaying(false);
    };
    audioRef.current?.addEventListener('pause', handlePause);
    return () => {
      audioRef.current?.removeEventListener('pause', handlePause);
    };
  }, []);

  const currentMusic = playlist[currentIndex] || null;

  // 当前歌曲变化时，更新音频源
  useEffect(() => {
    if (!audioRef.current || !currentMusic) return;

    faderRef.current?.reset();
    audioRef.current.src = currentMusic.url;
    setDuration(0);
    setProgress(0);

    const handleLoadedMetadata = () => {
      if (audioRef.current) {
        setDuration(audioRef.current.duration || 0);
        setIsPlaying((prev) => prev ?? true);
      }
    };

    // 节流更新进度
    const handleTimeUpdate = throttle(() => {
      if (audioRef.current) {
        setProgress(audioRef.current.currentTime || 0);
      }
    }, 1000);

    const handleError = () => {
      console.warn(`Failed to load audio: ${currentMusic.url}`);
    };

    audioRef.current.addEventListener('loadedmetadata', handleLoadedMetadata);
    audioRef.current.addEventListener('timeupdate', handleTimeUpdate);
    audioRef.current.addEventListener('error', handleError);

    return () => {
      audioRef.current?.removeEventListener(
        'loadedmetadata',
        handleLoadedMetadata
      );
      audioRef.current?.removeEventListener('timeupdate', handleTimeUpdate);
      audioRef.current?.removeEventListener('error', handleError);
    };
  }, [currentMusic, track]);

  // 按钮立即响应，音频淡出到零后再暂停。淡出期间结束的歌曲不自动切歌。
  useEffect(() => {
    const audio = audioRef.current;
    const fader = faderRef.current;
    if (!audio || !fader || !currentMusic) return;

    if (pendingIndex !== null) {
      const switchTrack = () => {
        setTrack({ index: pendingIndex });
        setPendingIndex(null);
        setIsPlaying(true);
      };
      if (audio.paused || audio.ended) switchTrack();
      else fader.fadeTo(0, switchTrack);
      return fader.cancel;
    }
    if (isPlaying === null) return;

    if (!isPlaying) {
      if (audio.paused) fader.reset();
      else fader.fadeTo(0);
      return fader.cancel;
    }

    let active = true;
    let stopWatching: (() => void) | undefined;
    const handleEnded = () => nextRef.current();
    audio.addEventListener('ended', handleEnded);
    if (audio.paused) fader.reset();
    audio.play().then(
      () => {
        if (!active) return;
        fader.fadeTo(1);
        stopWatching = watchTrackEnd(audio, fader);
      },
      (error) => {
        if (!active || error.name === 'AbortError') return;
        console.warn('Autoplay prevented:', error);
        setIsPlaying(false);
      }
    );
    return () => {
      active = false;
      stopWatching?.();
      fader.cancel();
      audio.removeEventListener('ended', handleEnded);
    };
  }, [currentMusic, track, isPlaying, pendingIndex]);

  // 播放index索引的歌曲
  const play = useCallback(
    (index?: number) => {
      if (index !== undefined && index >= 0 && index < playlist.length) {
        setPendingIndex(index);
      }
      setIsPlaying(true);
    },
    [playlist.length]
  );

  // 暂停播放
  const pause = useCallback(() => {
    setPendingIndex(null);
    setIsPlaying(false);
  }, []);

  // 切换播放状态
  const togglePlay = useCallback(() => {
    setPendingIndex(null);
    setIsPlaying((prev) => !prev);
  }, []);

  // 播放上一首歌曲
  const prev = useCallback(() => {
    setPendingIndex(
      (pending) =>
        ((pending ?? currentIndex) + playlist.length - 1) % playlist.length
    );
    setIsPlaying(true);
  }, [currentIndex, playlist.length]);

  // 播放下一首歌曲
  const next = useCallback(() => {
    setPendingIndex((pending) => {
      const index = pending ?? currentIndex;
      if (playMode === 'random') return getRandomIndex(index, playlist.length);
      if (playMode === 'loop') return index;
      return (index + 1) % playlist.length;
    });
    setIsPlaying(true);
  }, [currentIndex, getRandomIndex, playlist.length, playMode]);

  useEffect(() => {
    nextRef.current = next;
  }, [next]);

  // 跳转到指定时间点
  const seek = useCallback((time: number) => {
    if (audioRef.current) {
      audioRef.current.currentTime = time;
      setProgress(time);
    }
  }, []);

  // 设置展开状态（幂等）
  const setCollapsed = useCallback((collapsed: boolean) => {
    setIsCollapsed(collapsed);
  }, []);

  return (
    <MusicContext.Provider
      value={{
        currentMusic,
        isPlaying: isPlaying ?? false,
        progress,
        duration,
        volume,
        isCollapsed,
        playlist,
        currentIndex,
        playMode,
        play,
        pause,
        togglePlay,
        prev,
        next,
        seek,
        setVolume,
        setPlayMode,
        setCollapsed,
      }}
    >
      {children}
    </MusicContext.Provider>
  );
}
