import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSpineReader } from '@/components/spine/cache';

const entries = vi.hoisted(() => new Map<string, unknown>());
vi.mock('@/lib/storage/idb', () => ({
  createIdbStore: () => entries,
}));

const base = 'https://cdn.example.org/uploads/wallpapers/1-玛丽/';
const file = '2k/home.png';
const download = vi.fn(async () => new Response('png'));

function reader(version = '100-3', refresh = false) {
  return createSpineReader(
    { base, versions: { [file]: version } },
    new AbortController().signal,
    refresh
  );
}

beforeEach(() => {
  entries.clear();
  download.mockClear();
  vi.stubGlobal('window', { location: { hostname: 'localhost' } });
  vi.stubGlobal('fetch', download);
});
afterEach(() => vi.unstubAllGlobals());

it('重开角色复用贴图，版本变化时原位更新，手动重试跳过缓存', async () => {
  await reader()(file);
  expect(await (await reader()(file)).text()).toBe('png');
  expect(download).toHaveBeenCalledOnce();
  await reader('200-3')(file);
  expect(download).toHaveBeenCalledTimes(2);
  expect(entries.size).toBe(1);
  await reader('200-3', true)(file);
  expect(download).toHaveBeenCalledTimes(3);
});

it('同源代理复用直连的缓存，大小不符时重新下载', async () => {
  await reader()(file);
  window.location.hostname = '127.0.0.1';
  await reader()(file);
  expect(download).toHaveBeenCalledOnce();
  entries.set(new URL(file, base).href, {
    version: '100-3',
    blob: new Blob(['x']),
  });
  await reader()(file);
  expect(download).toHaveBeenLastCalledWith(
    expect.stringContaining('/next-api/spine?'),
    expect.anything()
  );
  expect(download).toHaveBeenCalledTimes(2);
});

it('错误页不能污染缓存，未提供版本的资源仅走网络', async () => {
  download.mockResolvedValueOnce(
    new Response('404', { headers: { 'Content-Type': 'text/html' } })
  );
  await expect(reader()(file)).rejects.toThrow();
  await reader()('unknown.png');
  expect(entries.size).toBe(0);
});
