'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import useSWRInfinite from 'swr/infinite';
import { getPhotosAction, type PhotosResponse } from '@/actions/app/photos';
import type { PhotoItem } from '@/lib/content/photos';

/** 分页加载图片的函数，默认读取相册目录 */
type PhotosFetcher = (page: number, limit: number) => Promise<PhotosResponse>;

interface UsePhotosOptions {
  initialPage?: number;
  limit?: number;
  /** 自定义数据源，用于读取其他图片目录 */
  fetcher?: PhotosFetcher;
  /**
   * 缓存 key。使用自定义 fetcher（不同作者/目录）时必须区分，
   * 否则会命中其它数据源的缓存。
   */
  cacheKey?: string;
}

/**
 * 图片瀑布流分页：基于 SWR 的无限加载，负责缓存、去重与滚动触底。
 * 返回值保持与旧实现一致，调用方无需改动渲染逻辑。
 */
export function usePhotos(options: UsePhotosOptions = {}) {
  const {
    initialPage = 1,
    limit = 12,
    fetcher,
    cacheKey = 'photos',
  } = options;

  const loadPhotos = fetcher ?? getPhotosAction;
  // 哨兵节点用 state 承载，等节点真正渲染后再建立观察器
  const [sentinel, setSentinel] = useState<HTMLDivElement | null>(null);

  const { data, error, size, setSize, isValidating } = useSWRInfinite(
    (index) => [cacheKey, index + initialPage, limit] as const,
    ([, page, pageLimit]) => loadPhotos(page, pageLimit),
    {
      revalidateIfStale: false,
      revalidateOnFocus: false,
      revalidateFirstPage: false,
      dedupingInterval: 60_000,
    }
  );

  const images = useMemo<PhotoItem[]>(
    () => data?.flatMap((page) => page.images) ?? [],
    [data]
  );
  const lastPage = data?.[data.length - 1];
  const isLoading = !data && !error;
  const isLoadingMore = isValidating;
  const hasMore = !error && (lastPage?.pagination.hasMore ?? true);
  const errorMessage = error
    ? error instanceof Error
      ? error.message
      : 'Unknown error'
    : null;

  const loadMore = useCallback(() => {
    if (!hasMore || isLoading || isValidating) return;
    void setSize(size + 1);
  }, [hasMore, isLoading, isValidating, setSize, size]);

  // Intersection Observer for infinite scroll
  useEffect(() => {
    if (!sentinel) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) loadMore();
      },
      { rootMargin: '200px', threshold: 0.1 }
    );

    // 观察器只在「相交状态变化」时回调，每次依赖变化都重建：
    // 重建时若哨兵仍在视口内会立刻回调，从而继续加载直到填满视口。
    observer.observe(sentinel);

    return () => observer.disconnect();
  }, [sentinel, loadMore]);

  const loadMoreRef = useCallback((node: HTMLDivElement | null) => {
    setSentinel(node);
  }, []);

  return {
    images,
    isLoading,
    isLoadingMore,
    error: errorMessage,
    hasMore,
    loadMore,
    loadMoreRef,
  };
}
