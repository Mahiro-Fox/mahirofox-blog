import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import { GET } from '@/app/next-api/bilibili-parse/route';
import { normalizeBilibiliInput } from '@/lib/media/bilibili-input';

const video = 'https://www.bilibili.com/video/BV1nd4y1e7Ug/';
const short = 'https://b23.tv/jKbYoQr';

it.each([
  [
    '【【4K收藏画质】圣诞必听Last Christmas 1984威猛乐队 圣诞限定修复版】https://www.bilibili.com/video/BV1nd4y1e7Ug?vd_source=8e66083e4ecd808d6dd046caab7ed250',
    video,
  ],
  ['BV1nd4y1e7Ug?p=2', video + '?p=2'],
  ['【BV1GJ411x7h7】' + video + '?share_source=copy&p=3', video + '?p=3'],
  ['【分享】' + short + '?share_source=copy', short],
  ['https://live.bilibili.com/blanc/123', 'https://live.bilibili.com/123'],
  ['https://notb23.tv/jKbYoQr', null],
  ['BV123', null],
])('识别分享输入 %s', (text, expected) => {
  expect(normalizeBilibiliInput(text!)).toBe(expected);
});

function parseShort() {
  return GET(
    new NextRequest(
      'http://localhost/next-api/bilibili-parse?json=1&url=' +
        encodeURIComponent(short)
    )
  );
}

it('从短链跳转头读取 BV 号和分 P，不跟随跳转', async () => {
  const request = vi.fn(async (url: string) => {
    if (url === short) return Response.redirect(video + '?p=2', 302);
    if (url.includes('/view?'))
      return Response.json({
        code: 0,
        data: { pages: [{ cid: 11 }, { cid: 22 }] },
      });
    return Response.json({
      code: 0,
      data: { durl: [{ url: 'https://example.com/video' }] },
    });
  });
  vi.stubGlobal('fetch', request);
  const response = await parseShort();
  expect(request).toHaveBeenCalledWith(
    short,
    expect.objectContaining({ redirect: 'manual' })
  );
  expect(request).toHaveBeenCalledWith(
    expect.stringContaining('bvid=BV1nd4y1e7Ug&cid=22'),
    expect.anything()
  );
  expect(await response.json()).toMatchObject({
    success: true,
    data: { page: 2 },
  });
});

it('拒绝跳转至其他域名的短链', async () => {
  const request = vi.fn(async () =>
    Response.redirect('https://example.com/video/BV1nd4y1e7Ug', 302)
  );
  vi.stubGlobal('fetch', request);
  expect((await parseShort()).status).toBe(400);
  expect(request).toHaveBeenCalledTimes(1);
});

const parse = (query = 'json=1') =>
  GET(
    new NextRequest(
      'http://localhost/next-api/bilibili-parse?url=BV1nd4y1e7Ug&' + query
    )
  );

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  [-404, 404],
  [-403, 403],
  [-412, 429],
  [-500, 502],
])('视频信息业务码 %i 对应 HTTP %i', async (code, status) => {
  vi.stubGlobal('fetch', async () =>
    Response.json({ code, message: '上游错误' })
  );
  const response = await parse();
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({
    success: false,
    code,
    error: expect.any(String),
  });
});

it('播放地址受限时保留业务码，音频下载入口也返回同样的错误', async () => {
  vi.stubGlobal('fetch', async (url: string) =>
    url.includes('/view?')
      ? Response.json({ code: 0, data: { cid: 123 } })
      : Response.json({ code: -412 })
  );
  const response = await parse('download=audio');
  expect(response.status).toBe(429);
  expect(await response.json()).toMatchObject({ success: false, code: -412 });
});

it('上游 HTTP 412 无 JSON 时也能识别限流', async () => {
  vi.stubGlobal('fetch', async () => new Response('blocked', { status: 412 }));
  expect((await parse()).status).toBe(429);
});

it('上游连接失败时返回 502', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal(
    'fetch',
    vi.fn().mockRejectedValue(new TypeError('fetch failed'))
  );
  expect((await parse()).status).toBe(502);
});

const akamai = 'https://upos-hz-mirrorakam.akamaized.net/v.mp4?sig=a%2Bb&n=1';
const tencent = 'https://upos-sz-mirrorcosov.bilivideo.com/v.mp4?sig=backup';
const other = 'https://other.bilivideo.com/v.mp4?sig=main';

function mockVideo(segment: Record<string, unknown>) {
  const request = vi.fn(async (url: string) => {
    if (url.includes('/view?'))
      return Response.json({ code: 0, data: { cid: 123 } });
    if (url.includes('fnval=16'))
      return Response.json({
        code: 0,
        data: { dash: { audio: [{ baseUrl: 'https://example.com/audio' }] } },
      });
    return Response.json({
      code: 0,
      data: { durl: [segment, { url: akamai }] },
    });
  });
  vi.stubGlobal('fetch', request);
  return request;
}

it('302 按优先级选同段备用地址，保留签名且不请求独立音轨', async () => {
  const request = mockVideo({ url: tencent, backup_url: [other, akamai] });
  const response = await parse('');
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe(akamai);
  expect(request).toHaveBeenCalledTimes(2);
});

it('302 忽略无效或近似域名的地址，兼容驼峰备用字段', async () => {
  mockVideo({
    url: other,
    backupUrl: [
      'invalid',
      'https://upos-hz-mirrorakam.akamaized.net.example.com/video',
      'http://upos-hz-mirrorakam.akamaized.net/video',
      tencent,
    ],
  });
  expect((await parse('')).headers.get('location')).toBe(tencent);
});

it.each(['aliov', 'hwov', 'awsov'])(
  '302 可选择世界已允许的 mirror%s 备用节点',
  async (name) => {
    const backup = `https://upos-sz-mirror${name}.bilivideo.com/v.mp4?sig=ok`;
    mockVideo({ url: other, backup_url: [backup] });
    expect((await parse('')).headers.get('location')).toBe(backup);
  }
);

it('只有已允许的主地址时直接跳转', async () => {
  mockVideo({ url: tencent });
  expect((await parse('')).headers.get('location')).toBe(tencent);
});

it('没有优先节点时沿用主地址，不跳到下一段或记录签名', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  mockVideo({ url: other, backup_url: null });
  expect((await parse('')).headers.get('location')).toBe(other);
  expect(warn).toHaveBeenCalledWith(
    expect.stringContaining('other.bilivideo.com')
  );
  expect(JSON.stringify(warn.mock.calls)).not.toContain('sig=');
});

it('JSON 继续返回原主地址和独立音轨', async () => {
  mockVideo({ url: other, backup_url: [akamai] });
  const response = await parse();
  expect(await response.json()).toMatchObject({
    success: true,
    data: { mp4Url: other, audio: { url: 'https://example.com/audio' } },
  });
});
