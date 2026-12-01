import { Skeleton } from '@/components/shared/skeleton';
import { cn } from '@/utils/utils';

/** 与 movies-client 里真实网格完全一致的列数，避免取数回来时布局抖动 */
const GRID_CLASS =
  'grid grid-cols-2 gap-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6';

interface MoviesSkeletonProps {
  /** 骨架卡片数量，默认 12（手机 6 行 / 桌面 2 行） */
  count?: number;
  className?: string;
}

/** 只覆盖卡片区，工具条保持真实可交互 */
export function MoviesGridSkeleton({
  count = 12,
  className,
}: MoviesSkeletonProps) {
  return (
    <div className={cn(GRID_CLASS, 'animate-pulse', className)}>
      {Array.from({ length: count }).map((_, index) => (
        <div key={index} className="space-y-2">
          <Skeleton className="aspect-[2/3] w-full rounded-xl" />
          <Skeleton className="h-4 w-4/5" />
        </div>
      ))}
    </div>
  );
}

/**
 * 影视列表整块骨架（工具条 + 网格）。
 *
 * 三处共用同一份，避免出现两套不一致的占位：
 * - `loading.tsx`：路由段切换时的 loading UI
 * - `page.tsx` 的 Suspense fallback：`useSearchParams` 要求有边界
 * - `movies-client` 挂载前：URL 里的初始筛选还没读出来
 */
export function MoviesSkeleton({ count = 12 }: { count?: number }) {
  return (
    <div>
      <div className="mb-8 flex animate-pulse flex-col gap-4 sm:flex-row">
        <Skeleton className="h-9 flex-1 rounded-md" />
        <Skeleton className="h-9 w-full rounded-md sm:w-48" />
      </div>
      <MoviesGridSkeleton count={count} />
    </div>
  );
}
