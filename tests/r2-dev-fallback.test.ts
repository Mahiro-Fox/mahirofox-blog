import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const send = vi.fn();

vi.mock('@aws-sdk/client-s3', () => {
  class Command {
    constructor(public input: unknown) {}
  }
  class S3Client {
    send(...args: unknown[]) {
      return send(...args);
    }
  }
  return {
    S3Client,
    CopyObjectCommand: Command,
    DeleteObjectCommand: Command,
    GetObjectCommand: Command,
    HeadObjectCommand: Command,
    ListObjectsV2Command: Command,
    PutObjectCommand: Command,
  };
});

import {
  copyR2Object,
  getR2ObjectBuffer,
  listR2Objects,
  putR2Object,
} from '@/lib/cloudflare/r2';

const R2_ENV: Record<string, string> = {
  R2_ACCOUNT_ID: 'account',
  R2_ACCESS_KEY_ID: 'key-id',
  R2_ACCESS_KEY: 'secret',
  R2_BUCKET: 'bucket',
};

describe('R2 开发环境容错', () => {
  beforeEach(() => {
    for (const [key, value] of Object.entries(R2_ENV)) vi.stubEnv(key, value);
    send.mockReset();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('复制时按路径段编码源对象，目标键保持原文', async () => {
    const target = 'uploads/新目录/a +#%?.jpg';
    await copyR2Object('uploads/相册/a +#%?.jpg', target);
    expect(send.mock.calls[0][0].input).toEqual({
      Bucket: 'bucket',
      CopySource: 'bucket/uploads/%E7%9B%B8%E5%86%8C/a%20%2B%23%25%3F.jpg',
      Key: target,
    });
  });

  it('开发环境也要抛出复制错误，阻止重命名继续删除源对象', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    send.mockRejectedValue(new Error('copy failed'));
    await expect(copyR2Object('uploads/a', 'uploads/b')).rejects.toThrow(
      'copy failed'
    );
  });

  it('开发环境：R2 失败按操作告警一次并返回空结果，不抛错', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    send.mockRejectedValue(new Error('network down'));

    await expect(listR2Objects('uploads/')).resolves.toEqual([]);
    await expect(getR2ObjectBuffer('uploads/a.webp')).resolves.toEqual(
      Buffer.alloc(0)
    );
    await expect(putR2Object('uploads/a.webp', 'body')).resolves.toBeUndefined();
    // 同一操作再次失败不重复刷屏
    await expect(listR2Objects('uploads/')).resolves.toEqual([]);

    const warns = (console.warn as unknown as { mock: { calls: unknown[][] } })
      .mock.calls;
    // 列举 / 读取 / 写入三种操作各告警一次
    expect(warns).toHaveLength(3);
    for (const call of warns) {
      expect(String(call[0])).toContain('开发环境已忽略 R2');
    }
  });

  it('生产环境：R2 失败照常抛出', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    send.mockRejectedValue(new Error('network down'));

    await expect(listR2Objects('uploads/')).rejects.toThrow('network down');
  });
});
