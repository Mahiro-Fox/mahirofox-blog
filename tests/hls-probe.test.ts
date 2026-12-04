import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isSourcePlayable,
  probeHlsSource,
  probeHlsSources,
} from '@/lib/media/hls/probe';

/** 用真实 Response 提供 body.getReader()，只替换 fetch 本身 */
function mockFetch(handler: (url: string) => Response | Promise<Response>) {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      calls.push(String(input));
      return handler(String(input));
    })
  );
  return calls;
}

function m3u8(body = '#EXTM3U\n#EXT-X-VERSION:3\n'): Response {
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'application/vnd.apple.mpegurl' },
  });
}

describe('probeHlsSource', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it('200 且内容是 HLS 播放列表 → ok', async () => {
    mockFetch(() => m3u8());
    const result = await probeHlsSource('https://cdn.test/a/index.m3u8');
    expect(result.status).toBe('ok');
    expect(result.code).toBe(200);
  });

  it('200 但返回 HTML 错误页 → dead', async () => {
    mockFetch(
      () =>
        new Response('<html>not found</html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        })
    );
    expect((await probeHlsSource('https://cdn.test/b.m3u8')).status).toBe(
      'dead'
    );
  });

  it('403 视为受限而不是失效', async () => {
    mockFetch(() => new Response('', { status: 403 }));
    expect((await probeHlsSource('https://cdn.test/c.m3u8')).status).toBe(
      'blocked'
    );
  });

  it('404 视为失效', async () => {
    mockFetch(() => new Response('', { status: 404 }));
    expect((await probeHlsSource('https://cdn.test/d.m3u8')).status).toBe(
      'dead'
    );
  });

  it('5xx 与网络异常都判为 unknown（不拦用户）', async () => {
    mockFetch(() => new Response('', { status: 502 }));
    expect((await probeHlsSource('https://cdn.test/e.m3u8')).status).toBe(
      'unknown'
    );

    mockFetch(() => {
      throw new TypeError('Failed to fetch');
    });
    expect((await probeHlsSource('https://cdn.test/f.m3u8')).status).toBe(
      'unknown'
    );
  });

  it('用 GET 而不是 HEAD —— CDN 的 HEAD 分支不可靠', async () => {
    const calls = mockFetch(() => m3u8());
    await probeHlsSource('https://cdn.test/g.m3u8');
    expect(calls).toHaveLength(1);
    const init = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0][1] as RequestInit;
    expect(init.method).toBe('GET');
  });
});

describe('probeHlsSources', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    vi.stubGlobal('localStorage', {
      store: {} as Record<string, string>,
      getItem(key: string) {
        return (
          (this as unknown as { store: Record<string, string> }).store[key] ??
          null
        );
      },
      setItem(key: string, value: string) {
        (this as unknown as { store: Record<string, string> }).store[key] =
          value;
      },
    });
  });

  it('结论写入缓存，二次探测不再发请求', async () => {
    const calls = mockFetch(() => m3u8());
    const first = await probeHlsSources([
      'https://cdn.test/h1.m3u8',
      'https://cdn.test/h2.m3u8',
    ]);
    expect(Object.keys(first)).toHaveLength(2);
    expect(calls).toHaveLength(2);

    const second = await probeHlsSources([
      'https://cdn.test/h1.m3u8',
      'https://cdn.test/h2.m3u8',
    ]);
    expect(second['https://cdn.test/h1.m3u8'].status).toBe('ok');
    expect(calls).toHaveLength(2);
  });

  it('unknown 不缓存，下次会重新试', async () => {
    const calls = mockFetch(() => new Response('', { status: 503 }));
    await probeHlsSources(['https://cdn.test/i.m3u8']);
    await probeHlsSources(['https://cdn.test/i.m3u8']);
    expect(calls).toHaveLength(2);
  });
});

describe('isSourcePlayable', () => {
  it('只有 dead / blocked 才禁用点击', () => {
    expect(isSourcePlayable('ok')).toBe(true);
    expect(isSourcePlayable('unknown')).toBe(true);
    expect(isSourcePlayable(undefined)).toBe(true);
    expect(isSourcePlayable('dead')).toBe(false);
    expect(isSourcePlayable('blocked')).toBe(false);
  });
});
