'use client';

import { useVirtualizer } from '@tanstack/react-virtual';
import {
  AlertCircle,
  CircleCheck,
  Download,
  LocateFixed,
  Music,
  Pause,
  Play,
  Search,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/shadcn-ui/button';
import { Input } from '@/components/shadcn-ui/input';
import { useMidiPlayer } from '@/hooks/use-midi-player';
import { useT } from '@/i18n/dictionary-provider';
import { trackEvent } from '@/utils/tracker';

/** 每页条数，与 /next-api/midi 的默认值保持一致 */
const PAGE_SIZE = 20;
/** 搜索输入防抖时长 */
const SEARCH_DEBOUNCE = 300;

interface MidiPagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasMore: boolean;
}

interface MidiListResponse {
  success: boolean;
  data?: { files: MidiFile[]; pagination: MidiPagination };
  error?: string;
}

// Format duration in seconds to mm:ss
function formatDuration(seconds: number): string {
  if (seconds <= 0) return '--:--';
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

export function MidiPlayerClient() {
  const t = useT();
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [files, setFiles] = useState<MidiFile[]>([]);
  const [pagination, setPagination] = useState<MidiPagination | null>(null);
  const [isFetching, setIsFetching] = useState(true);
  const [fetchFailed, setFetchFailed] = useState(false);
  const parentRef = useRef<HTMLDivElement>(null);

  // 输入防抖：停止输入 300ms 后才请求，并回到第一页
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, SEARCH_DEBOUNCE);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // 列表数据完全由 API 提供，翻页/搜索都重新请求
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    const run = async () => {
      setIsFetching(true);
      setFetchFailed(false);

      const params = new URLSearchParams({
        page: String(page),
        limit: String(PAGE_SIZE),
      });
      if (search) params.set('search', search);

      try {
        const response = await fetch(`/next-api/midi?${params.toString()}`, {
          signal: controller.signal,
        });
        const json: MidiListResponse = await response.json();
        if (cancelled) return;
        if (!json.success || !json.data) {
          setFetchFailed(true);
          return;
        }
        setFiles(json.data.files);
        setPagination(json.data.pagination);
      } catch (error) {
        if (cancelled) return;
        if (error instanceof DOMException && error.name === 'AbortError')
          return;
        setFetchFailed(true);
      } finally {
        if (!cancelled) setIsFetching(false);
      }
    };

    void run();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [page, search]);

  const {
    currentPlayingId,
    isPlaying,
    isLoading,
    progress,
    duration,
    permissionStatus,
    midiOutputs,
    togglePlay,
  } = useMidiPlayer();

  // Virtual list setup
  const virtualizer = useVirtualizer({
    count: files.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 56, // Base row height
    measureElement: (element) => element.getBoundingClientRect().height,
  });

  // Find current playing index
  const currentPlayingIndex = useMemo(() => {
    if (!currentPlayingId) return -1;
    return files.findIndex((file) => file.path === currentPlayingId);
  }, [files, currentPlayingId]);

  // Scroll to currently playing row
  const scrollToCurrent = () => {
    if (currentPlayingIndex >= 0 && virtualizer) {
      virtualizer.scrollToIndex(currentPlayingIndex, {
        align: 'center',
        behavior: 'smooth',
      });
    }
  };

  return (
    <div className="space-y-4">
      {permissionStatus === 'denied' && (
        <div className="border-destructive/50 bg-destructive/10 mb-4 flex items-center gap-3 rounded-lg border p-4">
          <AlertCircle className="text-destructive h-5 w-5 shrink-0" />
          <div>
            <p className="text-destructive font-medium">
              {t('midi.access_denied')}
            </p>
            <p className="text-destructive/80 text-sm">
              {t('midi.access_denied_desc')}
            </p>
          </div>
        </div>
      )}

      {permissionStatus === 'granted' && midiOutputs.length <= 0 && (
        <div className="border-destructive/50 bg-destructive/10 mb-4 flex items-center gap-3 rounded-lg border p-4">
          <AlertCircle className="text-destructive h-5 w-5 shrink-0" />
          <div>
            <p className="text-destructive font-medium">
              {t('midi.no_output_found')}
            </p>
          </div>
        </div>
      )}

      {permissionStatus === 'granted' && midiOutputs.length > 0 && (
        <div className="border-brand-line/50 bg-brand-line/10 mb-4 flex flex-col gap-3 rounded-lg border p-4">
          <div className="flex items-center gap-3">
            <CircleCheck className="text-brand-line h-5 w-5 shrink-0" />
            <p className="text-muted-foreground text-sm">
              <span className="font-medium">{t('midi.outputs')}</span>{' '}
              {midiOutputs.join(', ') || 'None'}
            </p>
          </div>
          <p className="text-xs text-green-400">
            {t('midi.outputs_connected')}
          </p>
        </div>
      )}

      {/* Search bar */}
      <div className="relative">
        <Search className="text-muted-foreground absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2" />
        <Input
          placeholder={t('midi.search_placeholder')}
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          className="pl-10"
        />
        {currentPlayingId && (
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={scrollToCurrent}
            title={t('midi.locate_current')}
            className="absolute top-1/2 right-2 h-7 w-7 -translate-y-1/2"
          >
            <LocateFixed className="h-4 w-4" />
          </Button>
        )}
      </div>

      <div className="overflow-hidden rounded-lg border">
        <div className="grid grid-cols-[1fr_auto_auto] gap-4 border-b px-4 py-3 text-sm font-medium">
          <div>{t('midi.name')}</div>
          <div className="text-right">{t('midi.duration')}</div>
          <div className="w-32 text-right">{t('midi.action')}</div>
        </div>

        {isFetching && files.length === 0 ? (
          <div className="space-y-3 p-4">
            {Array.from({ length: 5 }).map((_, index) => (
              <div key={index} className="bg-muted h-8 animate-pulse rounded" />
            ))}
          </div>
        ) : fetchFailed ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <AlertCircle className="text-muted-foreground mb-4 h-12 w-12" />
            <p className="text-muted-foreground text-lg">
              {t('midi.load_failed')}
            </p>
          </div>
        ) : files.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <Music className="text-muted-foreground mb-4 h-12 w-12" />
            <p className="text-muted-foreground text-lg">
              {t('midi.no_files')}
            </p>
          </div>
        ) : (
          <div ref={parentRef} className="max-h-[60vh] overflow-auto">
            <div
              style={{
                height: `${virtualizer.getTotalSize()}px`,
                width: '100%',
                position: 'relative',
              }}
            >
              {virtualizer.getVirtualItems().map((virtualItem) => {
                const file = files[virtualItem.index];
                const isCurrentFile = currentPlayingId === file.path;
                const isCurrentlyPlaying = isCurrentFile && isPlaying;

                return (
                  <div
                    key={file.path}
                    ref={virtualizer.measureElement}
                    data-index={virtualItem.index}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${virtualItem.start}px)`,
                    }}
                    className={`hover:bg-muted/50 px-4 py-3 transition-colors ${
                      isCurrentFile ? 'bg-primary/5' : ''
                    }`}
                  >
                    <div className="grid grid-cols-[1fr_auto_auto] items-center gap-4">
                      <div className="flex min-w-0 items-center gap-3">
                        <Music className="text-muted-foreground h-4 w-4 shrink-0" />
                        <span
                          className="max-w-[200px] truncate text-sm sm:max-w-[300px] md:max-w-[400px] lg:max-w-[500px]"
                          title={file.name}
                        >
                          {file.name}
                        </span>
                      </div>
                      <div className="text-muted-foreground w-16 text-right text-sm whitespace-nowrap">
                        {formatDuration(file.duration)}
                      </div>
                      <div className="flex w-32 items-center justify-end gap-2">
                        <Button
                          variant="default"
                          size="icon-sm"
                          title={t('midi.download')}
                          className="h-8 w-8"
                        >
                          <a
                            href={file.path}
                            download
                            aria-label={t('midi.download')}
                            onClick={() =>
                              trackEvent('download_midi_file', {
                                fileName: file.name,
                              })
                            }
                          >
                            <Download className="h-4 w-4" />
                          </a>
                        </Button>
                        <Button
                          variant={isCurrentlyPlaying ? 'secondary' : 'default'}
                          size="sm"
                          onClick={() => {
                            togglePlay(file);
                            trackEvent('play_midi_file', {
                              fileName: file.name,
                            });
                          }}
                          disabled={isLoading && !isCurrentFile}
                          className="w-20"
                        >
                          {isLoading && isCurrentFile ? (
                            <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
                          ) : isCurrentlyPlaying ? (
                            <>
                              <Pause className="mr-1 h-4 w-4" />
                              {t('midi.pause')}
                            </>
                          ) : (
                            <>
                              <Play className="mr-1 h-4 w-4" />
                              {t('midi.play')}
                            </>
                          )}
                        </Button>
                      </div>
                    </div>
                    {/* Progress bar - only show for currently playing file */}
                    {isCurrentFile && isPlaying && duration > 0 && (
                      <div className="mt-2">
                        <div className="bg-muted h-1.5 w-full overflow-hidden rounded-full">
                          <div
                            className="bg-primary h-full transition-[width] duration-100 ease-linear"
                            style={{ width: `${Math.min(progress, 100)}%` }}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {pagination && pagination.totalPages > 1 && (
        <div className="flex items-center justify-between gap-4">
          <p className="text-muted-foreground text-sm">
            {t('midi.page_info', {
              page: pagination.page,
              total: pagination.totalPages,
            })}
          </p>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={pagination.page <= 1 || isFetching}
              onClick={() => setPage((current) => Math.max(1, current - 1))}
            >
              {t('midi.prev_page')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!pagination.hasMore || isFetching}
              onClick={() => setPage((current) => current + 1)}
            >
              {t('midi.next_page')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
