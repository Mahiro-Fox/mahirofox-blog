import { MoviesSkeleton } from './movies-skeleton';

/**
 * 电影列表骨架。
 *
 * 标题与容器由 `movies/layout.tsx` 提供，这里只负责内容区占位。
 * 骨架本体在 `movies-skeleton.tsx`，与 page.tsx 的 Suspense fallback、
 * movies-client 的挂载前状态共用同一份，不再各写一套。
 */
export default function MoviesLoading() {
  return <MoviesSkeleton />;
}
