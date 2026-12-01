'use server';

import { revalidatePath } from 'next/cache';
import { cache } from 'react';
import { DEFAULT_MOVIE_LIST_LIMIT } from '@/config';
import {
  buildQuery,
  goFetch,
  GoApiError,
  withGoAuth,
} from '@/lib/integrations/go-api';
import {
  withActionPermission,
  type ActionResponse,
} from '@/utils/action-response';
import { createLogger } from '@/utils/logger';

const logger = createLogger('MovieActions');

export interface GetPublicMoviesOptions {
  page?: number;
  pageSize?: number;
  search?: string;
  tag?: string;
  /** 不分页，返回全部（后台列表 / sitemap / agent 用） */
  all?: boolean;
}

// GET - 获取公开电影列表（前台列表 / sitemap）
// 分页、筛选都在 Go 侧完成（DB 层 OFFSET/LIMIT），这里只透传参数。
// 返回形状对齐 PaginationResult，与博客 / 相册两个模块保持一致；
// tags 是库内标签全集，供筛选下拉使用（随列表一起返回，省一次请求）。
//
// 调用方：
// - movies-client 在浏览器里直接调（server action）——前台翻页/搜索不再经过 next-api 路由；
// - sitemap 用 all: true 取全量。
//
// 用 React.cache 做「同一请求内去重」（server-cache-react），只对服务端调用有意义：
// server action 每次都是独立请求，不会命中这里的缓存。
const getPublicMoviesCached = cache(
  async (
    page: number,
    pageSize: number,
    search: string,
    tag: string
  ): Promise<ActionResponse<MoviePage>> => {
    try {
      const query = buildQuery({
        page: page > 1 ? String(page) : undefined,
        pageSize: pageSize > 0 ? String(pageSize) : undefined,
        search: search || undefined,
        tag: tag || undefined,
      });
      const data = await goFetch<MoviePage>(`/api/movies${query}`);
      return { success: true, data };
    } catch (error) {
      logger.error('获取电影列表失败', error);
      return { success: false, error: '获取电影列表失败' };
    }
  }
);

export async function getPublicMovies(
  options: GetPublicMoviesOptions = {}
): Promise<ActionResponse<MoviePage>> {
  const {
    page = 1,
    pageSize = DEFAULT_MOVIE_LIST_LIMIT,
    search = '',
    tag = '',
    all = false,
  } = options;
  // pageSize = 0 在 Go 侧表示不分页
  return getPublicMoviesCached(page, all ? 0 : pageSize, search, tag);
}

// GET - 获取单部电影（详情页）
// 走 Go 的 /api/movies/:id（实测 1.8KB，列表全量 117KB），不要再拉全量列表再 find。
// 404 视为「不存在」返回 data: null，由页面决定 notFound()，不当成失败。
const getPublicMovieCached = cache(
  async (id: string): Promise<ActionResponse<Movie | null>> => {
    try {
      const movie = await goFetch<Movie>(
        `/api/movies/${encodeURIComponent(id)}`
      );
      return { success: true, data: movie };
    } catch (error) {
      if (error instanceof GoApiError && error.status === 404) {
        return { success: true, data: null };
      }
      logger.error('获取电影详情失败', error, { movieId: id });
      return { success: false, error: '获取电影详情失败' };
    }
  }
);

export async function getPublicMovie(
  id: string
): Promise<ActionResponse<Movie | null>> {
  return getPublicMovieCached(id);
}

// GET - 获取所有电影（管理后台，不分页）
export async function adminGetMovies(): Promise<ActionResponse<Movie[]>> {
  return withActionPermission('movies:read', async (_user, ctx) => {
    try {
      const data = await goFetch<MoviePage>('/api/movies', withGoAuth(ctx));
      return { success: true, data: data.items };
    } catch (error) {
      logger.error('获取电影列表失败', error);
      return { success: false, error: '获取电影列表失败' };
    }
  });
}

// POST - 创建电影
export async function adminCreateMovie(
  input: Omit<Movie, 'created_at' | 'updated_at'>
): Promise<ActionResponse<void>> {
  return withActionPermission(
    'movies:create',
    async (user, ctx) => {
      try {
        await goFetch(
          '/api/movies',
          withGoAuth(ctx, {
            method: 'POST',
            body: JSON.stringify(input),
          })
        );

        logger.info('创建电影成功', { movieId: input.id, userId: user.id });
        revalidatePath('/', 'layout');
        return { success: true, data: undefined };
      } catch (error) {
        logger.error('创建电影失败', error);
        return { success: false, error: '创建失败，请稍后重试' };
      }
    },
    { rateLimitKey: 'movies' }
  );
}

// PUT - 更新电影
export async function adminUpdateMovie(
  input: Partial<Omit<Movie, 'created_at' | 'updated_at'>> & { id: string }
): Promise<ActionResponse<void>> {
  return withActionPermission(
    'movies:update',
    async (user, ctx) => {
      try {
        const { id, ...updates } = input;
        await goFetch(
          `/api/movies/${id}`,
          withGoAuth(ctx, {
            method: 'PUT',
            body: JSON.stringify(updates),
          })
        );

        logger.info('更新电影成功', { movieId: id, userId: user.id });
        revalidatePath('/', 'layout');
        return { success: true, data: undefined };
      } catch (error) {
        logger.error('更新电影失败', error, { movieId: input.id });
        return { success: false, error: '更新失败' };
      }
    },
    { rateLimitKey: 'movies' }
  );
}

// DELETE - 删除电影
export async function adminDeleteMovie(
  id: string
): Promise<ActionResponse<void>> {
  return withActionPermission(
    'movies:delete',
    async (user, ctx) => {
      try {
        await goFetch(
          `/api/movies/${id}`,
          withGoAuth(ctx, { method: 'DELETE', parseJson: false })
        );

        logger.info('删除电影成功', { movieId: id, userId: user.id });
        revalidatePath('/', 'layout');
        return { success: true, data: undefined };
      } catch (error) {
        logger.error('删除电影失败', error, { movieId: id });
        return { success: false, error: '删除失败' };
      }
    },
    { rateLimitKey: 'movies' }
  );
}
