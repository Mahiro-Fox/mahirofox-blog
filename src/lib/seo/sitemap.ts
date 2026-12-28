import type { MetadataRoute } from 'next';
import { z } from 'zod';
import { pageUrls } from './urls';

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
  const languages = pageUrls(base, path);
  const lastModified = validLastModified(updated);
  return [languages.en, languages['zh-CN']].map((url) => ({
    url,
    alternates: { languages },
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
