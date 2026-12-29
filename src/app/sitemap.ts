import { APP_URL } from '@/config';
import { tagStore } from '@/store/tag-store';
import type { MetadataRoute } from 'next';
import { unstable_cache } from 'next/cache';
import { getPublicBlogs } from '@/actions/admin/blog-actions';
import { getPublicGalleries } from '@/actions/admin/gallery-actions';
import { getPublicMovies } from '@/actions/admin/movie-actions';
import { publishedTags, sitemapEntries } from '@/lib/seo/sitemap';

// 路由本身声明为动态,保证构建时绝不执行
export const dynamic = 'force-dynamic';

// 把实际的数据获取逻辑包一层缓存,1小时内多次请求复用同一份结果
const getCachedSitemapData = unstable_cache(
  async () => {
    const [blogResult, galleryResult, movieResult, tagsResult] =
      await Promise.allSettled([
        getPublicBlogs({ all: true }),
        getPublicGalleries({ all: true }),
        getPublicMovies({ all: true }),
        tagStore.getAll(),
      ]);

    return {
      blogPosts:
        blogResult.status === 'fulfilled' && blogResult.value.success
          ? blogResult.value.data.items
          : [],
      galleryItems:
        galleryResult.status === 'fulfilled' && galleryResult.value.success
          ? galleryResult.value.data.items
          : [],
      movieItems:
        movieResult.status === 'fulfilled' && movieResult.value.success
          ? movieResult.value.data.items
          : [],
      allTags: tagsResult.status === 'fulfilled' ? tagsResult.value : null,
    };
  },
  ['sitemap-data'], // 缓存 key
  { revalidate: 3600 } // 1小时重新拉取一次
);

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const baseUrl = APP_URL;

  const { blogPosts, galleryItems, movieItems, allTags } =
    await getCachedSitemapData();

  const blogPages = blogPosts.flatMap((post) =>
    sitemapEntries(
      baseUrl,
      `/blog/${encodeURIComponent(post.slug)}`,
      0.9,
      post.lastUpdated
    )
  );
  const galleryPages = galleryItems.flatMap((gallery) =>
    sitemapEntries(
      baseUrl,
      `/gallery/${encodeURIComponent(gallery.slug)}`,
      0.9,
      gallery.lastUpdated
    )
  );
  const moviePages = movieItems.flatMap((movie) =>
    sitemapEntries(
      baseUrl,
      `/movies/${encodeURIComponent(movie.id)}`,
      0.7,
      movie.updated_at
    )
  );

  // 标签定义的更新时间不代表列表内容的更新时间，聚合页省略 lastmod。
  const tagPages = (['blog', 'gallery'] as const).flatMap((type) => {
    const items = type === 'blog' ? blogPosts : galleryItems;
    return publishedTags(items, allTags?.[type] ?? {}).flatMap((id) =>
      sitemapEntries(baseUrl, `/tag/${type}/${encodeURIComponent(id)}`, 0.8)
    );
  });
  // 静态页
  const staticRoutes = [
    '/',
    '/about',
    '/audio',
    '/audio/ncm',
    '/bilibili-parse',
    '/chat',
    '/experience',
    '/experience/passage',
    '/experience/sonic',
    '/experience/aurora',
    '/experience/model',
    '/experience/wallpaper',
    '/guestbook',
    '/image',
    '/image/compressor',
    '/image/obfuscator',
    '/midi',
    '/moments',
    '/movies',
    '/photos',
    '/videos',
  ];
  const staticPages = staticRoutes.flatMap((route) =>
    sitemapEntries(baseUrl, route, 1)
  );

  return [
    ...staticPages,
    ...blogPages,
    ...galleryPages,
    ...tagPages,
    ...moviePages,
  ];
}
