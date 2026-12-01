'use client';

import { ChevronLeft, ChevronRight, Play, Search } from 'lucide-react';
import Image from 'next/image';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { getPublicMovies } from '@/actions/admin/movie-actions';
import { Badge } from '@/components/shadcn-ui/badge';
import { Button } from '@/components/shadcn-ui/button';
import { Input } from '@/components/shadcn-ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/shadcn-ui/select';
import { Link } from '@/components/shared/link';
import { DEFAULT_MOVIE_LIST_LIMIT } from '@/config';
import { useT } from '@/i18n/dictionary-provider';
import { cn } from '@/utils/utils';
import { MoviesGridSkeleton, MoviesSkeleton } from './movies-skeleton';

const SEARCH_DEBOUNCE_MS = 350;

const EMPTY_PAGE: MoviePage = {
  items: [],
  currentPage: 1,
  totalPages: 1,
  totalItems: 0,
  tags: [],
};

/** 解析 URL 里的页码：非法 / 负数一律当作第 1 页 */
function parsePage(raw: string | null): number {
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) && n > 0 ? n : 1;
}

/** 分页页码序列，超过 7 页时折叠成 1 … 4 5 6 … 12 */
function pageNumbers(current: number, total: number): (number | 'gap')[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);

  const set = new Set<number>([1, total, current]);
  for (const offset of [-1, 1]) {
    const n = current + offset;
    if (n > 1 && n < total) set.add(n);
  }
  if (current <= 3) [2, 3, 4].forEach((n) => set.add(n));
  if (current >= total - 2)
    [total - 1, total - 2, total - 3].forEach((n) => set.add(n));

  const sorted = [...set].sort((a, b) => a - b);
  const out: (number | 'gap')[] = [];
  sorted.forEach((n, i) => {
    if (i > 0 && n - sorted[i - 1] > 1) out.push('gap');
    out.push(n);
  });
  return out;
}

/**
 * 影视列表。
 *
 * URL 只作为「进入页面时的初始筛选」：支持 /movies?tag=科幻&page=2 这类外链，
 * 但之后搜索、翻页、换标签都只改组件内部状态，地址栏保持不变——
 * 既保留了可分享的入口，又不会让每次点击都往历史记录里塞一条。
 */
export function MoviesClient() {
  const t = useT();
  const searchParams = useSearchParams();

  // ready 之前不请求：静态预渲染阶段 searchParams 是空对象，
  // 必须等挂载拿到真实 URL 再决定初始筛选，否则外链的 tag/page 会被丢掉。
  const [ready, setReady] = useState(false);
  const [page, setPage] = useState(1);
  const [tag, setTag] = useState('');
  const [query, setQuery] = useState('');
  const [keyword, setKeyword] = useState('');

  const [data, setData] = useState<MoviePage | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  // 失败重试：自增即重新触发请求 effect
  const [retryToken, setRetryToken] = useState(0);

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // effect 里不能直接依赖 searchParams（每次渲染都是新对象），用 ref 取挂载时的快照
  const searchParamsRef = useRef(searchParams);
  searchParamsRef.current = searchParams;

  useEffect(() => {
    const params = searchParamsRef.current;
    const initialQuery = (params.get('q') ?? '').trim();
    setPage(parsePage(params.get('page')));
    setTag((params.get('tag') ?? '').trim());
    setQuery(initialQuery);
    setKeyword(initialQuery);
    setReady(true);
  }, []);

  // 筛选条件一变就重新取数（走 server action，浏览器不直连后端）
  useEffect(() => {
    if (!ready) return;

    let cancelled = false;
    setLoading(true);
    setFailed(false);

    void (async () => {
      try {
        const result = await getPublicMovies({
          page,
          pageSize: DEFAULT_MOVIE_LIST_LIMIT,
          search: query,
          tag,
        });
        if (cancelled) return;

        if (!result.success) {
          setFailed(true);
          return;
        }
        setData(result.data);
      } catch {
        // server action 网络异常不会走 ActionResponse 的失败分支，这里兜底
        if (!cancelled) setFailed(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [ready, page, tag, query, retryToken]);

  // 卸载时清掉未触发的防抖
  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  const clearDebounce = () => {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
  };

  const onSearchChange = (value: string) => {
    setKeyword(value);
    clearDebounce();
    debounceRef.current = setTimeout(() => {
      const next = value.trim();
      // 词没变且已经在第 1 页：没必要再查一次
      if (next === query && page === 1) return;
      setQuery(next);
      // 改搜索词回到第 1 页，否则可能停在一个不存在的页码上
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
  };

  const onTagChange = (value: string) => {
    clearDebounce();
    setTag(value === 'all' ? '' : value);
    // 输入框里还没防抖落地的词一并生效，避免切标签丢掉刚输入的内容
    setQuery(keyword.trim());
    setPage(1);
  };

  const view = data ?? EMPTY_PAGE;
  const totalPages = Math.max(1, view.totalPages);
  const firstLoad = data === null && !failed;
  // 已有数据但正在翻页：保留内容并淡出，不用骨架顶掉（观感更稳）
  const dimmed = loading && data !== null;

  const goPage = (next: number) => {
    if (next === view.currentPage) return;
    setPage(next);
    // 翻页后回到顶部，与之前用 Link 导航时的行为一致
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // 挂载前（含静态预渲染）渲染整块骨架，与 loading.tsx / Suspense fallback 同一份
  if (!ready) return <MoviesSkeleton />;

  return (
    <div>
      <div className="mb-8 flex flex-col gap-4 sm:flex-row">
        <div className="relative flex-1">
          <Search className="text-muted-foreground absolute top-1/2 left-3 h-5 w-5 -translate-y-1/2" />
          <Input
            type="text"
            placeholder={t('movies.search_placeholder')}
            value={keyword}
            onChange={(e) => onSearchChange(e.target.value)}
            className="pl-10"
          />
        </div>

        <Select value={tag || 'all'} onValueChange={onTagChange}>
          <SelectTrigger className="w-full sm:w-48">
            <SelectValue placeholder={t('movies.all')} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t('movies.all')}</SelectItem>
            {view.tags.map((item) => (
              <SelectItem key={item} value={item}>
                {item}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {firstLoad ? (
        <MoviesGridSkeleton />
      ) : failed && data === null ? (
        <div className="flex flex-col items-center gap-4 py-20">
          <p className="text-muted-foreground text-lg">
            {t('movies.load_failed')}
          </p>
          <Button
            variant="outline"
            onClick={() => setRetryToken((token) => token + 1)}
          >
            {t('movies.retry')}
          </Button>
        </div>
      ) : view.items.length === 0 ? (
        <div className="py-20 text-center">
          <p className="text-muted-foreground text-lg">
            {loading ? t('movies.loading') : t('movies.no_results')}
          </p>
        </div>
      ) : (
        <div
          className={cn(
            'grid grid-cols-2 gap-6 transition-opacity sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6',
            dimmed && 'pointer-events-none opacity-50'
          )}
        >
          {view.items.map((movie) => (
            <Link
              key={movie.id}
              href={`/movies/${movie.id}`}
              className="group relative min-w-0"
            >
              <div className="relative aspect-[2/3] overflow-hidden rounded-xl shadow-lg transition-transform duration-300 group-hover:scale-105">
                <Image
                  src={movie.poster}
                  alt={movie.title}
                  fill
                  unoptimized
                  className="h-full w-full object-cover"
                />

                {/* 海报上方悬浮的暗色遮罩 — 保留以衬托白色文字 */}
                <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/20 to-transparent opacity-0 transition-opacity duration-300 group-hover:opacity-100" />

                <div className="absolute inset-0 flex items-center justify-center opacity-0 transition-opacity duration-300 group-hover:opacity-100">
                  <div className="flex h-16 w-16 scale-0 transform items-center justify-center rounded-full bg-[var(--primary)]/90 shadow-lg transition-transform duration-300 group-hover:scale-100">
                    <Play
                      className="ml-1 h-8 w-8 text-white"
                      fill="currentColor"
                    />
                  </div>
                </div>

                <div className="absolute right-0 bottom-0 left-0 translate-y-full p-4 transition-transform duration-300 group-hover:translate-y-0">
                  <div className="mb-2 flex items-center gap-2">
                    <Badge
                      variant="outline"
                      className="border-white/20 bg-white/10 text-white"
                    >
                      {movie.year}
                    </Badge>
                    <Badge
                      variant="outline"
                      className="border-white/20 bg-white/10 text-white"
                    >
                      {t('movies.channel_count', {
                        count: movie.sources.length,
                      })}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {movie.tags.slice(0, 3).map((item) => (
                      <span
                        key={item}
                        className="rounded bg-black/30 px-2 py-0.5 text-xs text-gray-200"
                      >
                        {item}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="absolute top-3 right-3">
                  <Badge className="bg-[var(--primary)] text-[var(--primary-foreground)]">
                    {movie.year}
                  </Badge>
                </div>
              </div>

              <h3
                title={movie.title}
                className="mt-2 w-full truncate text-sm font-medium"
              >
                {movie.title}
              </h3>
            </Link>
          ))}
        </div>
      )}

      {data !== null && (
        <div
          className={cn(
            'mt-12 flex flex-col items-center gap-4 transition-opacity',
            dimmed && 'opacity-50'
          )}
        >
          <p className="text-muted-foreground text-sm">
            {t('movies.page_indicator', {
              page: view.currentPage,
              total: totalPages,
              count: view.totalItems,
            })}
          </p>

          {totalPages > 1 && (
            <div className="flex flex-wrap items-center justify-center gap-1">
              <Button
                variant="outline"
                size="icon"
                className="h-9 w-9"
                disabled={view.currentPage <= 1}
                onClick={() => goPage(view.currentPage - 1)}
                aria-label={t('movies.page_prev')}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>

              {pageNumbers(view.currentPage, totalPages).map((n, index) =>
                n === 'gap' ? (
                  <span
                    key={`gap-${index}`}
                    className="text-muted-foreground px-1 text-sm"
                  >
                    …
                  </span>
                ) : (
                  <Button
                    key={n}
                    variant={n === view.currentPage ? 'default' : 'outline'}
                    size="icon"
                    className="h-9 w-9 text-sm"
                    onClick={() => goPage(n)}
                  >
                    {n}
                  </Button>
                )
              )}

              <Button
                variant="outline"
                size="icon"
                className="h-9 w-9"
                disabled={view.currentPage >= totalPages}
                onClick={() => goPage(view.currentPage + 1)}
                aria-label={t('movies.page_next')}
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
