'use client';

import {
  ClipboardPlus,
  Clock,
  Copy,
  Download,
  ExternalLink,
  History,
  Trash2,
  Video,
  XIcon,
} from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { toast } from 'sonner';
import useSWR, { useSWRConfig } from 'swr';
import { useEffect, useRef, useState } from 'react';
import { VideoParseResult } from '@/app/next-api/bilibili-parse/route';
import { Button } from '@/components/shadcn-ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/shadcn-ui/card';
import { Input } from '@/components/shadcn-ui/input';
import { Textarea } from '@/components/shadcn-ui/textarea';
import { useT } from '@/i18n/dictionary-provider';
import { normalizeBilibiliInput } from '@/lib/media/bilibili-input';
import { trackEvent } from '@/utils/tracker';
import { formatSize } from '@/utils/utils';

type HistoryItem = VideoParseResult & {
  id: string;
  url: string;
  timestamp: number;
};

/** 缓存 key：BV 号 + 分P；直播用房间号；无法识别时退回原始链接 */
function getBilibiliCacheKey(raw: string): string {
  const bv = raw.match(/(BV[0-9A-Za-z]{10})/)?.[1];
  if (bv) {
    const page = raw.match(/[?&]p=(\d+)/)?.[1] ?? '1';
    return `${bv}-p${page}`;
  }
  const room = raw.match(/live\.bilibili\.com\/(?:blanc\/)?(\d+)/)?.[1];
  if (room) return `live-${room}`;
  return raw.trim();
}

const formatDuration = (ms: number) => {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  const remainingSeconds = seconds % 60;
  if (hours > 0) {
    return `${hours}:${remainingMinutes.toString().padStart(2, '0')}:${remainingSeconds.toString().padStart(2, '0')}`;
  }
  return `${remainingMinutes}:${remainingSeconds.toString().padStart(2, '0')}`;
};

interface ParseFormProps {
  url: string;
  loading: boolean;
  historyCount: number;
  onUrlChange: (value: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  onPaste: () => void;
  onToggleHistory: () => void;
}

function ParseForm({
  url,
  loading,
  historyCount,
  onUrlChange,
  onSubmit,
  onPaste,
  onToggleHistory,
}: ParseFormProps) {
  const t = useT();
  return (
    <m.div
      initial={{ opacity: 0, y: -20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5 }}
    >
      <form onSubmit={onSubmit} className="flex gap-2">
        <div className="relative min-w-0 flex-1">
          <Textarea
            rows={5}
            value={url}
            onChange={(e) => onUrlChange(e.target.value)}
            placeholder={t('bilibili-parse.enter_url_placeholder')}
            disabled={loading}
            className="field-sizing-fixed resize-y pr-8"
          />
          {url ? (
            <XIcon
              className="absolute top-3 right-2 size-4 cursor-pointer"
              onClick={() => onUrlChange('')}
            />
          ) : (
            <ClipboardPlus
              onClick={onPaste}
              className="absolute top-3 right-2 size-4 cursor-pointer"
            />
          )}
        </div>
        <Button type="submit" disabled={loading || !url} size="default">
          {loading ? (
            <>
              <m.div className="mr-2 h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
              {t('bilibili-parse.parsing')}
            </>
          ) : (
            t('bilibili-parse.parse')
          )}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="icon"
          onClick={onToggleHistory}
          className="relative w-24"
        >
          <History className="h-4 w-4" />
          <span>{t('bilibili-parse.history')}</span>
          {historyCount > 0 && (
            <span className="bg-primary text-primary-foreground absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full text-[10px]">
              {historyCount}
            </span>
          )}
        </Button>
      </form>
    </m.div>
  );
}

function ErrorBanner({
  error,
  sourceUrl,
}: {
  error: string;
  sourceUrl: string;
}) {
  const t = useT();
  const watchUrl = normalizeBilibiliInput(sourceUrl);
  return (
    <AnimatePresence>
      {error && (
        <m.div
          initial={{ opacity: 0, y: -10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -10 }}
          transition={{ duration: 0.3 }}
        >
          <Card className="border-destructive/50 bg-destructive/10">
            <CardContent className="flex flex-col items-start gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
              <p role="alert" className="text-destructive text-sm">
                {error}
              </p>
              {watchUrl && !watchUrl.startsWith('https://live.') && (
                <Button asChild variant="outline" size="sm">
                  <a href={watchUrl} target="_blank" rel="noopener noreferrer">
                    {t('bilibili-parse.watch_original')}
                    <ExternalLink aria-hidden="true" />
                  </a>
                </Button>
              )}
            </CardContent>
          </Card>
        </m.div>
      )}
    </AnimatePresence>
  );
}

interface HistoryPanelProps {
  showHistory: boolean;
  history: HistoryItem[];
  onLoad: (item: HistoryItem) => void;
  onDelete: (id: string) => void;
  onClear: () => void;
}

function HistoryPanel({
  showHistory,
  history,
  onLoad,
  onDelete,
  onClear,
}: HistoryPanelProps) {
  const t = useT();
  return (
    <AnimatePresence>
      {showHistory && (
        <m.div
          initial={{ opacity: 0, gridTemplateRows: '0fr' }}
          animate={{ opacity: 1, gridTemplateRows: '1fr' }}
          exit={{ opacity: 0, gridTemplateRows: '0fr' }}
          transition={{ duration: 0.3 }}
          style={{ display: 'grid' }}
        >
          <Card className="min-h-0 overflow-hidden">
            <CardHeader>
              <div className="flex items-center justify-between">
                <CardTitle className="flex items-center gap-2">
                  <Clock className="h-5 w-5" />
                  {t('bilibili-parse.history')}
                </CardTitle>
                {history.length > 0 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={onClear}
                    className="text-destructive hover:text-destructive"
                  >
                    {t('bilibili-parse.clear')}
                  </Button>
                )}
              </div>
              <CardDescription>
                {history.length === 0
                  ? t('bilibili-parse.no_history')
                  : t('bilibili-parse.history_count', {
                      count: history.length,
                    })}
              </CardDescription>
            </CardHeader>
            {history.length > 0 && (
              <CardContent className="space-y-2">
                {history.map((item, index) => (
                  <m.div
                    key={item.id}
                    initial={{ opacity: 0, x: -20 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ delay: index * 0.05 }}
                    onClick={() => onLoad(item)}
                  >
                    <div className="hover:bg-accent flex items-center gap-3 rounded-lg border p-3">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={item.cover}
                        alt={item.title}
                        width={48}
                        height={48}
                        referrerPolicy="no-referrer"
                        className="h-12 w-12 rounded-md object-cover"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">
                          {item.title}
                        </p>
                        <p className="text-muted-foreground text-xs">
                          {formatDuration(item.duration)} · {item.format}
                        </p>
                      </div>
                      <div className="flex gap-2">
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          onClick={() => onLoad(item)}
                        >
                          <Video className="h-3 w-3" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          onClick={() => onDelete(item.id)}
                          className="text-destructive"
                        >
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </div>
                    </div>
                  </m.div>
                ))}
              </CardContent>
            )}
          </Card>
        </m.div>
      )}
    </AnimatePresence>
  );
}

function ResultCard({
  result,
  sourceUrl,
}: {
  result: VideoParseResult | null;
  /** 解析时的原始 B 站链接，用于音频中转下载 */
  sourceUrl: string;
}) {
  const t = useT();
  // 提前取出，便于在回调里保持类型收窄（历史记录里的旧数据可能没有 audio 字段）
  const audio = result?.audio ?? null;
  // DASH 音轨校验 Referer，浏览器直连会 403，必须走服务端中转
  const audioDownloadHref = result
    ? `/next-api/bilibili-parse?download=audio&url=${encodeURIComponent(sourceUrl)}&p=${result.page}`
    : '';
  return (
    <AnimatePresence>
      {result && (
        <m.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 20 }}
          transition={{ duration: 0.5 }}
        >
          <Card className="overflow-hidden">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Video className="h-5 w-5" />
                {t('bilibili-parse.parse_result')}
              </CardTitle>
              <CardDescription>
                {t('bilibili-parse.parse_success')}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              {/* Video Title */}
              <div>
                <span className="text-muted-foreground mb-2 block text-sm font-medium">
                  {t('bilibili-parse.video_title')}
                </span>
                <p className="text-base font-medium">{result.title}</p>
              </div>

              {/* Stats Grid */}
              <div className="grid grid-cols-2 gap-4">
                <m.div
                  whileHover={{ scale: 1.02 }}
                  className="bg-card rounded-lg border p-4"
                >
                  <div className="text-muted-foreground flex items-center gap-2 text-sm">
                    <Clock className="h-4 w-4" />
                    {t('bilibili-parse.video_duration')}
                  </div>
                  <p className="mt-1 text-lg font-semibold">
                    {formatDuration(result.duration)}
                  </p>
                </m.div>

                <m.div
                  whileHover={{ scale: 1.02 }}
                  className="bg-card rounded-lg border p-4"
                >
                  <div className="text-muted-foreground flex items-center gap-2 text-sm">
                    <Download className="h-4 w-4" />
                    {t('bilibili-parse.file_size')}
                  </div>
                  <p className="mt-1 text-lg font-semibold">
                    {formatSize(result.fileSize)}
                  </p>
                </m.div>

                <m.div
                  whileHover={{ scale: 1.02 }}
                  className="bg-card rounded-lg border p-4"
                >
                  <div className="text-muted-foreground text-sm">
                    {t('bilibili-parse.current_quality')}
                  </div>
                  <p className="mt-1 text-lg font-semibold">{result.format}</p>
                </m.div>

                <m.div
                  whileHover={{ scale: 1.02 }}
                  className="bg-card rounded-lg border p-4"
                >
                  <div className="text-muted-foreground text-sm">
                    {t('bilibili-parse.quality_level')}
                  </div>
                  <p className="mt-1 text-lg font-semibold">{result.quality}</p>
                </m.div>
              </div>

              {/* Supported Formats */}
              <div>
                <span className="text-muted-foreground mb-2 block text-sm font-medium">
                  {t('bilibili-parse.supported_formats')}
                </span>
                <div className="flex flex-wrap gap-2">
                  {result.supportFormats.map((fmt) => (
                    <m.span
                      key={fmt.quality}
                      whileHover={{ scale: 1.05 }}
                      whileTap={{ scale: 0.95 }}
                      className="bg-secondary hover:bg-secondary/80 rounded-full border px-3 py-1 text-sm transition-colors"
                    >
                      {fmt.displayDesc}
                    </m.span>
                  ))}
                </div>
              </div>

              {/* MP4 URL */}
              <div>
                <label
                  htmlFor="mp4-link"
                  className="text-muted-foreground mb-2 block text-sm font-medium"
                >
                  {t('bilibili-parse.mp4_link')}
                </label>
                <div className="flex gap-2">
                  <Input
                    type="text"
                    id="mp4-link"
                    value={result.mp4Url}
                    readOnly
                    className="flex-1"
                  />
                  <Button
                    variant="outline"
                    size="icon"
                    onClick={() => {
                      navigator.clipboard.writeText(result.mp4Url);
                      toast.success(t('bilibili-parse.copy_to_clipboard'));
                    }}
                  >
                    <Copy className="h-4 w-4" />
                  </Button>
                  <Button variant="outline" size="icon" asChild>
                    <a
                      href={result.mp4Url}
                      download
                      aria-label={t('bilibili-parse.download')}
                    >
                      <Download className="h-4 w-4" />
                    </a>
                  </Button>
                </div>
              </div>

              {/* Audio URL */}
              <div>
                <label
                  htmlFor="audio-link"
                  className="text-muted-foreground mb-2 block text-sm font-medium"
                >
                  {t('bilibili-parse.audio_link')}
                </label>
                {audio ? (
                  <div className="space-y-1.5">
                    <div className="flex gap-2">
                      <Input
                        type="text"
                        id="audio-link"
                        value={audioDownloadHref}
                        readOnly
                        className="flex-1"
                      />
                      <Button
                        variant="outline"
                        size="icon"
                        onClick={() => {
                          // 页面上展示的是相对路径，复制时补全成可直接粘贴的绝对地址
                          const absolute = new URL(
                            audioDownloadHref,
                            window.location.origin
                          ).href;
                          navigator.clipboard.writeText(absolute);
                          toast.success(t('bilibili-parse.copy_to_clipboard'));
                        }}
                      >
                        <Copy className="h-4 w-4" />
                      </Button>
                      <Button variant="outline" size="icon" asChild>
                        <a
                          href={audioDownloadHref}
                          download
                          aria-label={t('bilibili-parse.download_audio')}
                        >
                          <Download className="h-4 w-4" />
                        </a>
                      </Button>
                    </div>
                    <p className="text-muted-foreground text-xs">
                      {audio.qualityLabel}
                      {audio.codecs ? ` · ${audio.codecs}` : ''}
                      {/* DASH 不返回体积，按码率×时长估算，故用 ≈ */}
                      {audio.fileSize > 0
                        ? ` · ≈${formatSize(audio.fileSize)}`
                        : ''}
                    </p>
                  </div>
                ) : (
                  <p className="text-muted-foreground text-sm">
                    {t('bilibili-parse.audio_unavailable')}
                  </p>
                )}
              </div>

              {/* Video Preview */}
              <div id="video-preview">
                <span className="text-muted-foreground mb-2 block text-sm font-medium">
                  {t('bilibili-parse.video_preview')}
                </span>
                <m.div
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ duration: 0.3 }}
                  className="group relative"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={result.cover}
                    alt={result.title}
                    referrerPolicy="no-referrer"
                    className="absolute w-full rounded-lg border shadow-md transition-all duration-100 group-hover:pointer-events-none group-hover:opacity-0"
                  />
                  <video
                    src={result.mp4Url}
                    controls
                    autoPlay
                    muted
                    className="w-full rounded-lg border shadow-md"
                  />
                </m.div>
              </div>
            </CardContent>
          </Card>
        </m.div>
      )}
    </AnimatePresence>
  );
}

export default function BilibiliParsePage() {
  const t = useT();
  const [url, setUrl] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [requestKey, setRequestKey] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  // key → 原始链接，避免同一 BV 的不同写法互相覆盖
  const requestUrlsRef = useRef<Record<string, string>>({});
  const { mutate: globalMutate } = useSWRConfig();

  // Load history from localStorage on mount
  useEffect(() => {
    const savedHistory = localStorage.getItem('bilibili-parse-history');
    if (savedHistory) {
      try {
        setHistory(JSON.parse(savedHistory));
      } catch (e) {
        console.error('Failed to parse history:', e);
      }
    }
  }, []);

  // Save history to localStorage whenever it changes
  useEffect(() => {
    localStorage.setItem('bilibili-parse-history', JSON.stringify(history));
  }, [history]);

  // 同一 BV（含分P）只解析一次：SWR 按 key 缓存，重复解析直接读缓存
  const {
    data: result,
    error: fetchError,
    isLoading,
    isValidating,
    mutate,
  } = useSWR(
    requestKey ? `bilibili:${requestKey}` : null,
    async (key: string) => {
      const targetUrl = requestUrlsRef.current[key.replace('bilibili:', '')];
      const res = await fetch(
        `/next-api/bilibili-parse?url=${encodeURIComponent(targetUrl)}&json=1`
      );
      if (!res.ok) {
        const messages: Record<number, string> = {
          400: targetUrl.includes('live.bilibili.com/')
            ? 'live_error'
            : /BV[0-9A-Za-z]{10}/.test(targetUrl)
              ? 'invalid_page'
              : 'invalid_url',
          403: 'forbidden',
          404: 'unavailable',
          429: 'limited',
          502: 'upstream_error',
        };
        throw new Error(messages[res.status] ?? 'network_error');
      }
      const data = await res.json();
      if (!data.success) throw new Error('parse_failed');
      return data.data as VideoParseResult;
    },
    {
      shouldRetryOnError: false,
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      dedupingInterval: 5 * 60_000,
      onSuccess: (data, key) => {
        const parsedUrl =
          requestUrlsRef.current[key.replace('bilibili:', '')] ?? url;
        setSourceUrl(parsedUrl);

        const parsedKey = getBilibiliCacheKey(parsedUrl);
        if (
          !history.some((item) => getBilibiliCacheKey(item.url) === parsedKey)
        ) {
          const historyItem: HistoryItem = {
            ...data,
            id: Date.now().toString(),
            url: parsedUrl,
            timestamp: Date.now(),
          };
          setHistory((prev) => [historyItem, ...prev].slice(0, 50));
          toast.success(t('bilibili-parse.parse_success'));
        }

        setTimeout(() => {
          document.getElementById('video-preview')?.scrollIntoView({
            behavior: 'smooth',
          });
        });
      },
    }
  );

  const errorMessage = fetchError
    ? fetchError instanceof Error
      ? t('bilibili-parse.' + fetchError.message) ||
        t('bilibili-parse.network_error')
      : t('bilibili-parse.network_error')
    : '';

  const handleParse = (e: React.FormEvent) => {
    e.preventDefault();
    const nextUrl = normalizeBilibiliInput(url);
    if (!nextUrl) {
      toast.error(t('bilibili-parse.invalid_url'));
      return;
    }

    trackEvent('bilibili-parse', { url: nextUrl });
    const nextKey = getBilibiliCacheKey(nextUrl);
    requestUrlsRef.current[nextKey] = nextUrl;
    // 命中缓存时不会再走 onSuccess，这里先把下载用的链接对齐
    setSourceUrl(nextUrl);

    // 同一个 key 再次解析视为刷新（直链会过期），否则切换到新的缓存项
    if (nextKey === requestKey) {
      void mutate();
      return;
    }
    setRequestKey(nextKey);
  };

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      trackEvent('bilibili-parse-paste', {
        url: normalizeBilibiliInput(text) ?? '',
      });
      setUrl(text);
    } catch (e) {
      console.error('Failed to paste text:', e);
      toast.error(t('bilibili-parse.paste_failed'));
    }
  };

  const handleDeleteHistory = (id: string) => {
    setHistory((prev) => prev.filter((item) => item.id !== id));
  };

  const handleClearHistory = () => {
    setHistory([]);
  };

  const handleLoadFromHistory = (item: HistoryItem) => {
    const nextKey = getBilibiliCacheKey(item.url);
    requestUrlsRef.current[nextKey] = item.url;
    setUrl(item.url);
    setSourceUrl(item.url);

    // 先用历史记录填充缓存，避免重新请求
    void globalMutate(`bilibili:${nextKey}`, item as VideoParseResult, {
      revalidate: false,
    }).then(() => setRequestKey(nextKey));
  };

  return (
    <div className="space-y-6">
      <ParseForm
        url={url}
        loading={isLoading || isValidating}
        historyCount={history.length}
        onUrlChange={setUrl}
        onSubmit={handleParse}
        onPaste={handlePaste}
        onToggleHistory={() => setShowHistory(!showHistory)}
      />
      <ErrorBanner error={errorMessage} sourceUrl={sourceUrl} />
      <HistoryPanel
        showHistory={showHistory}
        history={history}
        onLoad={handleLoadFromHistory}
        onDelete={handleDeleteHistory}
        onClear={handleClearHistory}
      />
      <ResultCard result={result ?? null} sourceUrl={sourceUrl} />
    </div>
  );
}
