'use server';

import { DEFAULT_MOVIE_LIST_LIMIT } from '@/config';
import { revalidatePath } from 'next/cache';
import { cache } from 'react';
import { applyEnglishMovieIds } from '@/lib/ai/movie-id';
import {
  buildQuery,
  GoApiError,
  goFetch,
  withGoAuth,
} from '@/lib/integrations/go-api';
import { collectMovieDrafts, type CollectResult } from '@/lib/movies/collect';
import { canonicalizeTags, splitTagText } from '@/lib/movies/tags';
import {
  withActionPermission,
  type ActionResponse,
} from '@/utils/action-response';
import { createLogger } from '@/utils/logger';
import { getErrorMessage } from '@/utils/utils';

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
      return {
        success: false,
        error: getErrorMessage(error, '获取电影列表失败'),
      };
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
      return {
        success: false,
        error: getErrorMessage(error, '获取电影详情失败'),
      };
    }
  }
);

export async function getPublicMovie(
  id: string
): Promise<ActionResponse<Movie | null>> {
  return getPublicMovieCached(id);
}

// GET - 获取所有电影（管理后台，不分页）
export type MovieListParams = {
  page?: number;
  pageSize?: number;
  search?: string;
};

export async function adminGetMovies(
  params: MovieListParams = {}
): Promise<ActionResponse<MoviePage>> {
  return withActionPermission('movies:read', async (_user, ctx) => {
    try {
      const query = buildQuery({
        page: params.page ? String(params.page) : undefined,
        pageSize: params.pageSize ? String(params.pageSize) : undefined,
        search: params.search?.trim() || undefined,
      });
      // buildQuery 自带前导 ?，不要再拼一个
      const data = await goFetch<MoviePage>(
        `/api/movies${query}`,
        withGoAuth(ctx)
      );
      return { success: true, data };
    } catch (error) {
      logger.error('获取电影列表失败', error);
      return {
        success: false,
        error: getErrorMessage(error, '获取电影列表失败'),
      };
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
        const payload = {
          ...input,
          // 后台表单也是写库路径，同样要过归一化：
          // 手填「动作片」和 agent 采回来「动作片」都会长成第二个筛选项
          tags: (await normalizeMovieTags(input.tags ?? [])).tags,
        };
        await goFetch(
          '/api/admin/movies',
          withGoAuth(ctx, {
            method: 'POST',
            body: JSON.stringify(payload),
          })
        );

        invalidateTagVocabulary();
        logger.info('创建电影成功', { movieId: input.id, userId: user.id });
        revalidatePath('/', 'layout');
        return { success: true, data: undefined };
      } catch (error) {
        logger.error('创建电影失败', error);
        return {
          success: false,
          error: getErrorMessage(error, '创建失败，请稍后重试'),
        };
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
        // 只有显式带了 tags 才归一化，避免「改个简介」也去拉一次词表
        const payload = updates.tags
          ? { ...updates, tags: (await normalizeMovieTags(updates.tags)).tags }
          : updates;
        await goFetch(
          `/api/admin/movies/${id}`,
          withGoAuth(ctx, {
            method: 'PUT',
            body: JSON.stringify(payload),
          })
        );

        invalidateTagVocabulary();
        logger.info('更新电影成功', { movieId: id, userId: user.id });
        revalidatePath('/', 'layout');
        return { success: true, data: undefined };
      } catch (error) {
        logger.error('更新电影失败', error, { movieId: input.id });
        return { success: false, error: getErrorMessage(error, '更新失败') };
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
          `/api/admin/movies/${id}`,
          withGoAuth(ctx, { method: 'DELETE', parseJson: false })
        );

        logger.info('删除电影成功', { movieId: id, userId: user.id });
        revalidatePath('/', 'layout');
        return { success: true, data: undefined };
      } catch (error) {
        logger.error('删除电影失败', error, { movieId: id });
        return { success: false, error: getErrorMessage(error, '删除失败') };
      }
    },
    { rateLimitKey: 'movies' }
  );
}

// === 采集（后台 agent / 采集面板） ===

// 库内标签词表。列表接口的 tags 字段本来就是全库 DISTINCT，
// 这里 pageSize=1 只为把传输体积压到最小（1 部片 vs 全部 117KB）。
// 标签归一化必须对着它比：否则「动作片」和「动作」会各占一个筛选项。
//
// 跨请求缓存 60s：采集 / 导入 / 新建每次都要用，Server Action 每次都是独立请求，
// React.cache 帮不上；写库后再显式失效，避免新标签在缓存期内一直被标成「新」。
const TAG_VOCABULARY_TTL_MS = 60_000;
let tagVocabularyCache: { tags: string[]; at: number } | null = null;

function invalidateTagVocabulary() {
  tagVocabularyCache = null;
}

async function getTagVocabulary(): Promise<string[]> {
  if (
    tagVocabularyCache &&
    Date.now() - tagVocabularyCache.at < TAG_VOCABULARY_TTL_MS
  ) {
    return tagVocabularyCache.tags;
  }
  try {
    const data = await goFetch<MoviePage>('/api/movies?pageSize=1');
    const tags = data.tags ?? [];
    tagVocabularyCache = { tags, at: Date.now() };
    return tags;
  } catch (error) {
    // 词表拿不到不该阻断采集/导入，退化成「不做归一词表」，比让人干等强
    logger.warn('获取标签词表失败，按无词表处理', {
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

/** 写库前的标签归一化：别名映射 + 对齐库内词表（词表拿不到时仍做别名映射） */
async function normalizeMovieTags(tags: string[]) {
  return canonicalizeTags(tags, await getTagVocabulary());
}

export interface CollectMovieInput {
  title: string;
  year?: string;
  /** 备用片名，逗号分隔（台译 / 港译 / 原名） */
  alt?: string;
}

// GET - 按片名采集候选片源（只搜不写）
// 返回的 draft 由后台确认后再交给 adminImportMovieDraft 落库。
// 采集只读外部 CMS 接口，权限按 movies:read 放行；真正写库仍需 movies:create。
export async function adminCollectMovieDraft(
  input: CollectMovieInput
): Promise<ActionResponse<CollectResult>> {
  return withActionPermission(
    'movies:read',
    async () => {
      const title = input.title.trim();
      if (!title) return { success: false, error: '请填写片名' };

      try {
        const alt = (input.alt ?? '')
          .split(/[,，]/)
          .map((name) => name.trim())
          .filter(Boolean);
        // 先取词表再搜：draft 里的标签在返回时就已经是库里的写法
        const tagVocabulary = await getTagVocabulary();
        const result = await collectMovieDrafts({
          title,
          year: input.year?.trim(),
          alt,
          tagVocabulary,
        });
        // 中文标题的 id 是 movie-年份-hash，这里翻成英文片名后重写成可读 slug
        const drafts = await applyEnglishMovieIds(result.drafts);
        logger.info('采集完成', {
          title,
          drafts: drafts.length,
          okSources: result.okSources,
        });
        return { success: true, data: { ...result, drafts } };
      } catch (error) {
        logger.error('采集失败', error, { title });
        return {
          success: false,
          error: getErrorMessage(error, '采集失败，请稍后重试'),
        };
      }
    },
    { rateLimitKey: 'movies-collect' }
  );
}

export interface ImportMovieDraftInput {
  draft: MovieDraft;
  /** 后台可改 id；缺省用 draft.id */
  id?: string;
  title?: string;
  year?: string;
  poster?: string;
  summary?: string;
  /** 逗号分隔，沿用后台表单习惯；缺省用 draft.tags */
  tags?: string;
  /** 默认跳过判死线路 */
  includeDead?: boolean;
}

export interface ImportMovieDraftResult {
  /** true = 新建；false = 已存在，只把新线路并进去 */
  created: boolean;
  added: number;
  total: number;
  /** 本次写库带来的新标签（库里原本没有），后台据此提醒人工复核 */
  newTags: string[];
}

// 线路名形如「线路 3 · 非凡资源」，合并后要重排编号，所以先把源站名抽出来
function sourceLabel(name: string): string {
  const parts = name.split('·');
  return (parts.length > 1 ? parts[parts.length - 1] : name).trim();
}

function renumberSources(sources: MovieSource[]): MovieSource[] {
  return sources.map((source, index) => ({
    name: `线路 ${index + 1} · ${sourceLabel(source.name)}`,
    url: source.url,
  }));
}

async function getMovieOrNull(
  id: string,
  ctx: ActionContext
): Promise<Movie | null> {
  try {
    return await goFetch<Movie>(
      `/api/movies/${encodeURIComponent(id)}`,
      withGoAuth(ctx)
    );
  } catch (error) {
    if (error instanceof GoApiError && error.status === 404) return null;
    throw error;
  }
}

// POST - 导入采集合成的 draft
// 语义是「补齐线路」而不是「覆盖」：id 已存在时只追加没有的 url，
// 避免 agent 采到一条片子就把人工整理过的线路/简介冲掉。
export async function adminImportMovieDraft(
  input: ImportMovieDraftInput
): Promise<ActionResponse<ImportMovieDraftResult>> {
  return withActionPermission<ImportMovieDraftResult>(
    'movies:create',
    async (user, ctx) => {
      const { draft } = input;
      const id = (input.id ?? draft.id).trim();
      if (!id) return { success: false, error: '缺少影片 ID' };

      const lines = draft.sources.filter(
        (line) => input.includeDead || line.status !== 'dead'
      );
      if (lines.length === 0) {
        return {
          success: false,
          error: '没有可用线路，可勾选「包含失效线路」后重试',
        };
      }

      const incoming: MovieSource[] = lines.map((line) => ({
        name: line.name,
        url: line.url,
      }));

      try {
        const existing = await getMovieOrNull(id, ctx);

        if (existing) {
          const seen = new Set(existing.sources.map((source) => source.url));
          const appended = incoming.filter((line) => !seen.has(line.url));
          if (appended.length === 0) {
            return {
              success: true,
              data: {
                created: false,
                added: 0,
                total: existing.sources.length,
                newTags: [],
              },
            };
          }

          const merged = renumberSources([...existing.sources, ...appended]);
          await goFetch(
            `/api/admin/movies/${encodeURIComponent(id)}`,
            withGoAuth(ctx, {
              method: 'PUT',
              body: JSON.stringify({ sources: merged }),
            })
          );

          logger.info('合并线路成功', {
            movieId: id,
            added: appended.length,
            userId: user.id,
          });
          revalidatePath('/', 'layout');
          return {
            success: true,
            data: {
              created: false,
              added: appended.length,
              total: merged.length,
              newTags: [],
            },
          };
        }

        const sources = renumberSources(incoming);
        // Go 的 MovieInput 对 poster / year 是 required，空值会在写库前先被拦下；
        // 这里提前给出可操作的提示，别让用户只看到「导入失败」。
        const poster = (input.poster ?? draft.poster).trim();
        const year = (input.year ?? draft.year).trim();
        if (!poster) {
          return {
            success: false,
            error: '该候选没有海报地址，请补齐后再导入',
          };
        }
        if (!year) {
          return { success: false, error: '该候选没有年份，请填写后再导入' };
        }

        // 写库前再归一化一次：draft 可能来自历史记录 / agent / 手改的 id，
        // 不能指望它一定生成于当前词表之下（词表可能已经变了）。
        const { tags, fresh } = canonicalizeTags(
          input.tags !== undefined ? splitTagText(input.tags) : draft.tags,
          await getTagVocabulary()
        );

        await goFetch(
          '/api/admin/movies',
          withGoAuth(ctx, {
            method: 'POST',
            body: JSON.stringify({
              id,
              title: (input.title ?? draft.title).trim(),
              poster,
              year,
              tags,
              summary: input.summary ?? draft.summary,
              sources,
            }),
          })
        );

        invalidateTagVocabulary();
        logger.info('采集导入成功', {
          movieId: id,
          lines: sources.length,
          tags,
          newTags: fresh,
          userId: user.id,
        });
        revalidatePath('/', 'layout');
        return {
          success: true,
          data: {
            created: true,
            added: sources.length,
            total: sources.length,
            newTags: fresh,
          },
        };
      } catch (error) {
        logger.error('导入采集结果失败', error, { movieId: id });
        return {
          success: false,
          error: getErrorMessage(error, '导入失败，请稍后重试'),
        };
      }
    },
    { rateLimitKey: 'movies' }
  );
}
