import type { MetadataRoute } from 'next';
import { z } from 'zod';
import { pageAlternates } from './urls';

const timestamp = z.union([z.iso.date(), z.iso.datetime({ offset: true })]);

function validLastModified(value?: string) {
  if (!value || !timestamp.safeParse(value).success) return;
  const time = Date.parse(value);
  if (time > 0 && time <= Date.now()) return value;
}

export function sitemapEntries(
  base: string,
  path: string,
  priority: number,
  updated?: string
): MetadataRoute.Sitemap {
  // 在前端 SEO 中，canonical（通常写成 <link rel="canonical" href="...">）的意思是“规范网址 / 首选网址”。
  // 它用来向搜索引擎表达：当多个 URL 指向相同或高度相似的内容时，哪一个是你最希望被收录、展示和集中权重的版本。
  const { canonical, languages } = pageAlternates(base, path);
  if (!canonical) return [];
  const urls = languages ? [languages.en, languages['zh-CN']] : [canonical];
  const lastModified = validLastModified(updated);
  return urls.map((url) => ({
    url,
    ...(languages && { alternates: { languages } }),
    ...(lastModified && { lastModified }),
    priority,
    changeFrequency: 'weekly',
  }));
}

export function publishedTags(
  items: { tags?: string[] }[],
  tags: Record<string, unknown>
) {
  const used = new Set(items.flatMap((item) => item.tags ?? []));
  return Object.keys(tags).filter((id) => id.trim() && used.has(id));
}
