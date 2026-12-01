import { Suspense } from 'react';
import { MoviesClient } from './movies-client';
import { MoviesSkeleton } from './movies-skeleton';

/**
 * 影视列表页。
 *
 * 服务端只负责一层不变的壳（标题与 i18n 在 layout 里）：
 * 页码 / 标签 / 搜索词由 movies-client 在浏览器端从 URL 读一次作为初始筛选，
 * 之后的操作全部在组件内部完成，不再回写地址栏。
 *
 * `useSearchParams` 要求被 Suspense 包住，否则静态预渲染阶段会报错；
 * fallback 与 loading.tsx、客户端首屏共用同一个骨架组件。
 */
export default function MoviesPage() {
  return (
    <Suspense fallback={<MoviesSkeleton />}>
      <MoviesClient />
    </Suspense>
  );
}
