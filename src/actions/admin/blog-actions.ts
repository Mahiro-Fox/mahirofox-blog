'use server';

import { DEFAULT_BLOG_LIST_LIMIT } from '@/config';
import matter from 'gray-matter';
import { cache } from 'react';
import { paginateItems, PaginationResult } from '@/lib/shared/pagination';
import {
  createBlogFile,
  deleteBlogFile,
  listBlogFiles,
  readBlogFile,
  renameBlogFile,
  updateBlogFile,
} from '@/lib/storage/content-files';
import { createUploadAction } from '@/lib/storage/create-upload-action';
import {
  withActionPermission,
  type ActionResponse,
} from '@/utils/action-response';
import { validateSlug } from '@/utils/file-utils';
import { createLogger } from '@/utils/logger';
import { getErrorMessage } from '@/utils/utils';

const logger = createLogger('BlogActions');

export interface GetPublicBlogsOptions {
  page?: number;
  pageSize?: number;
  tagSlug?: string;
  all?: boolean;
}

export async function getPublicBlogs(
  options: GetPublicBlogsOptions = {
    page: 1,
    pageSize: DEFAULT_BLOG_LIST_LIMIT,
  }
): Promise<ActionResponse<PaginationResult<Blog>>> {
  try {
    const { page, pageSize = DEFAULT_BLOG_LIST_LIMIT, tagSlug } = options;

    const all = await listBlogFiles();

    // 转换为 Blog 类型（去除 size/fileName 字段）
    const blogs: Blog[] = all.map((item) => ({
      slug: item.slug,
      title: item.title,
      description: item.description,
      thumbnail: item.thumbnail,
      isPortrait: item.isPortrait,
      lastUpdated: item.lastUpdated,
      tags: item.tags,
      rawContent: '',
      renderContent: '',
    }));

    const filtered = tagSlug
      ? blogs.filter((item) => item.tags?.includes(tagSlug))
      : blogs;

    if (options.all)
      return {
        success: true,
        data: {
          items: filtered,
          currentPage: 1,
          totalPages: 1,
          totalItems: filtered.length,
        },
      };

    return {
      success: true,
      data: paginateItems<Blog>(filtered, page, pageSize),
    };
  } catch (error) {
    logger.error('获取公开博客列表失败', error);
    return {
      success: false,
      error: getErrorMessage(error, '获取博客列表失败'),
    };
  }
}

// generateMetadata 与页面组件会在同一请求里各调一次，用 React.cache 复用文件读取
const getPublicBlogCached = cache(
  async (slug: string): Promise<ActionResponse<Blog>> => {
    try {
      const content = await readBlogFile(slug);
      const parsed = matter(content);

      const blog: Blog = {
        slug,
        rawContent: content,
        title: parsed.data.title || '',
        description: parsed.data.description || '',
        thumbnail: parsed.data.thumbnail,
        isPortrait: parsed.data.isPortrait || false,
        lastUpdated: parsed.data.lastUpdated || '',
        tags: parsed.data.tags || [],
        renderContent: parsed.content,
      };

      return { success: true, data: blog };
    } catch (error) {
      logger.error('获取博客详情失败', error, { slug });
      return {
        success: false,
        error: getErrorMessage(error, '获取博客详情失败'),
      };
    }
  }
);

export async function getPublicBlog(
  slug: string
): Promise<ActionResponse<Blog>> {
  return getPublicBlogCached(slug);
}

export async function adminGetBlogs(): Promise<ActionResponse<AdminBlog[]>> {
  return withActionPermission('blog:read', async () => {
    try {
      return { success: true, data: await listBlogFiles() };
    } catch (error) {
      logger.error('获取 MDX 文件列表失败', error);
      return {
        success: false,
        error: getErrorMessage(error, '获取文件列表失败'),
      };
    }
  });
}

export async function adminGetBlog(
  slug: string
): Promise<ActionResponse<string>> {
  return withActionPermission('blog:read', async () => {
    try {
      return { success: true, data: await readBlogFile(slug) };
    } catch (error) {
      logger.error('获取 MDX 文件失败', error, { slug });
      return {
        success: false,
        error: getErrorMessage(error, '文件不存在或读取失败'),
      };
    }
  });
}

export async function adminCreateBlog({
  slug,
  content,
}: {
  slug: string;
  content: string;
}): Promise<ActionResponse<void>> {
  return withActionPermission(
    'blog:create',
    async (user) => {
      try {
        if (!slug || !content) {
          return { success: false, error: '缺少必需字段 (slug, content)' };
        }
        const cleanSlug = slug.trim().toLowerCase();
        const nameCheck = validateSlug(cleanSlug);
        if (nameCheck) {
          return { success: false, error: nameCheck.error };
        }

        // 验证 frontmatter 中 title 字段
        const parsed = matter(content);
        if (!parsed.data.title) {
          return {
            success: false,
            error: 'mdx 内容缺少必需的字段 (title, thumbnail)',
          };
        }

        await createBlogFile(cleanSlug, content);

        logger.info('创建 MDX 文件成功', { slug: cleanSlug, userId: user.id });
        return { success: true, data: undefined };
      } catch (error) {
        logger.error('创建 MDX 文件失败', error, { slug });
        return { success: false, error: getErrorMessage(error, '创建失败') };
      }
    },
    { rateLimitKey: 'blog' }
  );
}

export async function adminUpdateBlog(
  slug: string,
  content: string
): Promise<ActionResponse<void>> {
  return withActionPermission(
    'blog:update',
    async (user) => {
      try {
        const nameCheck = validateSlug(slug);
        if (nameCheck) {
          return { success: false, error: nameCheck.error };
        }

        await updateBlogFile(slug, content);

        logger.info('更新 MDX 文件成功', { slug, userId: user.id });
        return { success: true, data: undefined };
      } catch (error) {
        logger.error('更新 MDX 文件失败', error, { slug });
        return { success: false, error: getErrorMessage(error, '更新失败') };
      }
    },
    { rateLimitKey: 'blog' }
  );
}

export async function adminRenameBlogFile(
  slug: string,
  newSlug: string
): Promise<ActionResponse<void>> {
  return withActionPermission(
    'blog:update',
    async (user) => {
      try {
        const cleanNewSlug = newSlug.trim().toLowerCase();
        const nameCheck = validateSlug(cleanNewSlug);
        if (nameCheck) {
          return { success: false, error: nameCheck.error };
        }

        await renameBlogFile(slug, cleanNewSlug);

        logger.info('重命名博客文件成功', {
          oldSlug: slug,
          newSlug: cleanNewSlug,
          userId: user.id,
        });

        return { success: true, data: undefined };
      } catch (error) {
        logger.error('重命名博客文件失败', error, { oldSlug: slug, newSlug });
        return { success: false, error: getErrorMessage(error, '重命名失败') };
      }
    },
    { rateLimitKey: 'blog' }
  );
}

export async function adminDeleteBlogFile(
  slug: string
): Promise<ActionResponse<void>> {
  return withActionPermission(
    'blog:delete',
    async (user) => {
      try {
        const nameCheck = validateSlug(slug);
        if (nameCheck) {
          return { success: false, error: nameCheck.error };
        }

        await deleteBlogFile(slug);

        logger.info('删除 MDX 文件成功', { slug, userId: user.id });
        return { success: true, data: undefined };
      } catch (error) {
        logger.error('删除 MDX 文件失败', error, { slug });
        return { success: false, error: getErrorMessage(error, '删除失败') };
      }
    },
    { rateLimitKey: 'blog' }
  );
}

// 上传 MDX 文件（multipart）- 由 blog-client.tsx 的上传按钮调用
// 直接写入 R2，dir=content/blog
export const adminUploadBlogFile = createUploadAction({
  name: '博客MDX文件',
  permission: 'blog:create',
  rateLimitKey: 'blog:{userId}',
  formField: 'file',
  label: 'MDX文件',
  dir: 'content/blog',
  target: 'raw',
  result: { kind: 'raw-url', message: 'MDX文件上传成功' },
});

export const adminUploadBlogThumbnail = createUploadAction({
  name: '博客缩略图',
  permission: 'blog:create',
  rateLimitKey: 'blog:{userId}',
  formField: 'image',
  label: '图片',
  dir: 'images/blog',
  target: 'image',
  quality: 85,
  result: { kind: 'raw-url', message: '图片上传成功' },
});
