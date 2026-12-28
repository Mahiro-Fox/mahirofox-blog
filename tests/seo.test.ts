import { describe, expect, it } from 'vitest';
import LocaleLayout from '@/app/[lang]/layout';
import { publishedTags, sitemapEntries } from '@/lib/seo/sitemap';
import { pageAlternates } from '@/lib/seo/urls';

const base = 'https://example.com';

describe('语言路由', () => {
  const render = (lang: string) =>
    LocaleLayout({ params: Promise.resolve({ lang }), children: '首页' });

  it.each(['50x.html', 'test.php'])('未知文件 %s 返回 404', async (lang) => {
    await expect(render(lang)).rejects.toMatchObject({
      digest: 'NEXT_HTTP_ERROR_FALLBACK;404',
    });
  });

  it.each(['cn', 'en'])('允许已配置的语言 %s', async (lang) => {
    await expect(render(lang)).resolves.toBe('首页');
  });
});

describe('前台规范网址', () => {
  it.each(['/', '/about', '/page/blog/2', '/movies/42', '/experience/model'])(
    '%s 的中英文页面自指并与站点地图一致',
    (path) => {
      const cn = path === '/' ? '/cn' : '/cn' + path;
      const languages = {
        en: base + path,
        'zh-CN': base + cn,
        'x-default': base + path,
      };
      expect(pageAlternates(base, path + '?q=1', 'en')).toEqual({
        canonical: base + path,
        languages,
      });
      expect(pageAlternates(base, cn + '/', 'cn')).toEqual({
        canonical: base + cn,
        languages,
      });
      expect(
        sitemapEntries(base, path, 1).map(({ url, alternates }) => ({
          url,
          alternates,
        }))
      ).toEqual(
        [base + path, base + cn].map((url) => ({
          url,
          alternates: { languages },
        }))
      );
    }
  );

  it('私有会话不生成公开语言链接', () => {
    expect(pageAlternates(base, '/cn/chat/123', 'cn')).toEqual({});
  });
});

describe('站点地图筛选', () => {
  it('同类型下只保留已定义且被公开内容使用的标签', () => {
    expect(
      publishedTags([{ tags: ['a', 'a', 'unknown'] }, {}], { a: {}, b: {} })
    ).toEqual(['a']);
    expect(publishedTags([], { a: {} })).toEqual([]);
  });

  it.each([
    undefined,
    '',
    'bad',
    '2025-02-30',
    '0001-01-01T00:00:00Z',
    '2999-01-01',
  ])('省略无效或缺失的更新时间 %s', (value) => {
    for (const entry of sitemapEntries(base, '/blog/a', 1, value)) {
      expect(entry).not.toHaveProperty('lastModified');
    }
  });

  it.each(['2024-02-29', '2024-02-29T08:00:00+08:00'])(
    '保留有效更新时间 %s',
    (value) => {
      for (const entry of sitemapEntries(base, '/gallery/a', 1, value)) {
        expect(entry.lastModified).toBe(value);
      }
    }
  );
});
