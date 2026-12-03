import { NextRequest } from 'next/server';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { POST } from '@/app/next-api/image/process/route';

function makeFormRequest(
  files: File[],
  options?: unknown,
  ip = '198.51.100.10'
): NextRequest {
  const form = new FormData();
  for (const file of files) {
    form.append('files', file);
  }
  if (options !== undefined) {
    form.append(
      'options',
      typeof options === 'string' ? options : JSON.stringify(options)
    );
  }
  return new NextRequest('http://localhost:3000/next-api/image/process', {
    method: 'POST',
    headers: { 'x-forwarded-for': ip },
    body: form,
  });
}

async function createSamplePngFile(name = 'sample.png'): Promise<File> {
  const png = await sharp({
    create: {
      width: 8,
      height: 8,
      channels: 3,
      background: { r: 255, g: 0, b: 0 },
    },
  })
    .png()
    .toBuffer();
  return new File([new Uint8Array(png)], name, { type: 'image/png' });
}

describe('POST /next-api/image/process', () => {
  it('拒绝非法质量参数与超大 resize 尺寸', async () => {
    const file = await createSamplePngFile();

    const badQualityRes = await POST(
      makeFormRequest(
        [file],
        { targetFormat: 'webp', quality: null },
        '198.51.100.11'
      )
    );
    expect(badQualityRes.status).toBe(400);

    const stringQualityRes = await POST(
      makeFormRequest(
        [file],
        { targetFormat: 'webp', quality: '80' },
        '198.51.100.17'
      )
    );
    expect(stringQualityRes.status).toBe(400);

    const badResizeRes = await POST(
      makeFormRequest(
        [file],
        { targetFormat: 'webp', quality: 80, resize: { width: 99999 } },
        '198.51.100.12'
      )
    );
    expect(badResizeRes.status).toBe(400);

    const badFitRes = await POST(
      makeFormRequest(
        [file],
        {
          targetFormat: 'webp',
          quality: 80,
          resize: { width: 4, fit: 'fill' },
        },
        '198.51.100.13'
      )
    );
    expect(badFitRes.status).toBe(400);
  });

  it('拒绝超过 20 张图片与空文件', async () => {
    const file = await createSamplePngFile();
    const tooMany = Array.from({ length: 21 }, () => file);
    const resTooMany = await POST(
      makeFormRequest(tooMany, undefined, '198.51.100.14')
    );
    expect(resTooMany.status).toBe(400);

    const emptyFile = new File([], 'empty.png', { type: 'image/png' });
    const resEmpty = await POST(
      makeFormRequest([emptyFile], undefined, '198.51.100.15')
    );
    expect(resEmpty.status).toBe(400);
  });

  it('正常流式压缩图片并返回 NDJSON 结果', async () => {
    const file = await createSamplePngFile();
    const res = await POST(
      makeFormRequest(
        [file],
        { targetFormat: 'webp', quality: 80 },
        '198.51.100.16'
      )
    );
    expect(res.status).toBe(200);

    const text = await res.text();
    const events = text
      .trim()
      .split('\n')
      .map(
        (line) =>
          JSON.parse(line) as { type: string; result?: { success: boolean } }
      );

    expect(events.map((e) => e.type)).toEqual(['start', 'result', 'done']);
    expect(events[1].result?.success).toBe(true);
  });

  it('同一 IP 超过速率限制时返回 429', async () => {
    const ip = '198.51.100.99';
    for (let i = 0; i < 20; i++) {
      const res = await POST(makeFormRequest([], undefined, ip));
      expect(res.status).toBe(400);
    }
    const limited = await POST(makeFormRequest([], undefined, ip));
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).toBeTruthy();
  });
});
