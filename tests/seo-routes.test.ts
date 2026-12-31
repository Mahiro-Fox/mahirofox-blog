import { getTagContent } from '@/app/[lang]/(app)/tag/tag-content';
import proxy from '@/proxy';
import { unstable_getResponseFromNextConfig } from 'next/experimental/testing/server';
import { NextRequest } from 'next/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const { getTag, blogs, galleries } = vi.hoisted(() => ({
  getTag: vi.fn(),
  blogs: vi.fn(),
  galleries: vi.fn(),
}));

vi.mock('@/config', () => ({
  CONTENT_SECURITY_POLICY: '',
  pageRoutesConfig: [],
  UPLOADS_ORIGIN: '',
}));
vi.mock('@/store/tag-store', () => ({ tagStore: { getById: getTag } }));
vi.mock('@/actions/admin/blog-actions', () => ({ getPublicBlogs: blogs }));
vi.mock('@/actions/admin/gallery-actions', () => ({
  getPublicGalleries: galleries,
}));

const base = 'https://example.com';

describe('生产环境 SEO 配置', () => {
  let nextConfig: typeof import('../next.config.mjs').default;

  beforeAll(async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', base);
    try {
      nextConfig = (await import('../next.config.mjs')).default;
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/144.0.0.0 Safari/537.36',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0',
  ])('浏览器保留流式元数据：%s', (ua) => {
    expect(nextConfig.htmlLimitedBots?.test(ua)).toBe(false);
  });

  it.each([
    'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    'Mozilla/5.0 (Linux; Android 6.0.1) Chrome/144.0 Mobile Safari/537.36 (compatible; googlebot/2.1)',
    'Googlebot-Image/1.0',
    'Google-InspectionTool/1.0',
    'bingbot/2.0',
    'Baiduspider/2.0',
    'Twitterbot/1.0',
    'Slackbot-LinkExpanding 1.0',
  ])('搜索爬虫和原有链接预览等待完整 head：%s', (ua) => {
    expect(nextConfig.htmlLimitedBots?.test(ua)).toBe(true);
  });

  it('历史入口直达最终路径', async () => {
    for (const [from, to] of [
      ['/image-obfuscator', '/image/obfuscator'],
      ['/image-compressor', '/image/compressor'],
      ['/sonic', '/experience/sonic'],
      ['/blog', '/page/blog/1'],
    ]) {
      for (const prefix of ['', '/en', '/cn']) {
        const response = await unstable_getResponseFromNextConfig({
          url: base + prefix + from + '?from=old',
          nextConfig,
        });
        expect(response.status).toBe(308);
        expect(response.headers.get('location')).toBe(
          base + (prefix === '/cn' ? prefix : '') + to + '?from=old'
        );
      }
    }
  });
});

describe('语言重定向', () => {
  it.each(['/en', '/en/audio/ncm', '/en/image/compressor?from=home'])(
    '%s 永久去掉默认语言前缀并保留查询参数',
    async (path) => {
      const response = await proxy(new NextRequest(base + path));
      expect(response.status).toBe(308);
      expect(response.headers.get('location')).toBe(
        base + (path.slice(3) || '/')
      );
    }
  );

  it('语言偏好只触发临时跳转，不缓存为永久规则', async () => {
    const response = await proxy(
      new NextRequest(base + '/audio/ncm?x=1', {
        headers: { cookie: 'NEXT_LOCALE=cn' },
      })
    );
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe(base + '/cn/audio/ncm?x=1');
  });
});

describe('标签内容与索引', () => {
  it.each(['blog', 'gallery'] as const)(
    '%s 仅在列表确认为空时禁止索引',
    async (type) => {
      const list = type === 'blog' ? blogs : galleries;
      getTag.mockResolvedValue({ name: '示例' });
      list.mockResolvedValueOnce({ success: true, data: { items: [] } });
      expect((await getTagContent(type, 'empty')).robots).toEqual({
        index: false,
        follow: true,
      });
      expect(list).toHaveBeenCalledWith({ tagSlug: 'empty', all: true });
      list.mockResolvedValueOnce({
        success: true,
        data: { items: [{ slug: 'post' }] },
      });
      expect((await getTagContent(type, 'used')).robots).toBeUndefined();
      list.mockResolvedValueOnce({ success: false, error: '读取失败' });
      await expect(getTagContent(type, 'failed')).rejects.toThrow('读取失败');
    }
  );

  it('不存在的标签走 Next.js 的 notFound 分支', async () => {
    getTag.mockResolvedValueOnce(null);
    await expect(getTagContent('gallery', 'missing')).rejects.toMatchObject({
      digest: 'NEXT_HTTP_ERROR_FALLBACK;404',
    });
  });
});
