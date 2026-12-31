import type { TagType } from '@/constant';
import { tagStore } from '@/store/tag-store';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { getPublicBlogs } from '@/actions/admin/blog-actions';
import { getPublicGalleries } from '@/actions/admin/gallery-actions';

// metadata 和页面共用本次请求的列表，只有确认没有公开内容时才禁止索引。
export const getTagContent = cache(async (type: TagType, slug: string) => {
  const tag = await tagStore.getById(slug, type);
  if (!tag) notFound();

  const list = type === 'blog' ? getPublicBlogs : getPublicGalleries;
  const result = await list({ tagSlug: slug, all: true });
  if (!result.success) throw new Error(result.error);

  const { items } = result.data;
  return {
    tag,
    items,
    robots: items.length === 0 ? { index: false, follow: true } : undefined,
  };
});
