import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSpineReader } from '@/components/spine/cache';
import { createLoadProgress } from '@/components/spine/loading';

const entries = vi.hoisted(() => new Map<string, unknown>());
vi.mock('@/lib/storage/idb', () => ({
  createIdbStore: () => entries,
}));

const base = 'https://cdn.example.org/uploads/wallpapers/1-玛丽/';
const file = 'models/2k/home.png';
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

it('流式下载与缓存读取统计同一份字节数，排除其他分辨率和背景音乐', async () => {
  const versions = {
    [file]: '100-3',
    'models/4k/home.png': '100-10',
    'audio/bgm.wav': '100-20',
    'audio/voices/1.ogg': '100-2',
  };
  const signal = new AbortController().signal;
  const report = vi.fn();
  const progress = createLoadProgress(versions, '2k', signal, report);
  const read = createSpineReader({ base, versions }, signal, false, progress);
  await read(file);
  expect(report).toHaveBeenLastCalledWith({
    stage: 'download',
    received: 3,
    total: 5,
  });
  await read(file);
  expect(download).toHaveBeenCalledOnce();
  progress.waitForVoice();
  expect(report).toHaveBeenLastCalledWith({
    stage: 'voice',
    received: 3,
    total: 5,
  });
  const voice = progress.track('audio/voices/1.ogg')!;
  voice(2);
  expect(report).toHaveBeenLastCalledWith({
    stage: 'voice',
    received: 5,
    total: 5,
  });
  progress.finish();
  report.mockClear();
  const cached = createLoadProgress(versions, '2k', signal, report);
  await createSpineReader({ base, versions }, signal, false, cached)(file);
  expect(report).toHaveBeenLastCalledWith({
    stage: 'read',
    received: 3,
    total: 5,
  });
  cached.track('audio/voices/1.ogg')!(2, true);
  expect(report).toHaveBeenLastCalledWith({
    stage: 'parse',
    received: 5,
    total: 5,
  });
});

it('并发资源仅累计增量，超时或切换角色后不再更新', () => {
  const controller = new AbortController();
  const report = vi.fn();
  const versions = { [file]: '100-10', 'audio/voices/line.wav': '100-2' };
  const progress = createLoadProgress(
    versions,
    '2k',
    controller.signal,
    report
  );
  const update = progress.track(file)!;
  update(3);
  progress.track('audio/voices/line.wav')!(2, true);
  update(6);
  update(5);
  expect(report).toHaveBeenLastCalledWith({
    stage: 'download',
    received: 8,
    total: 12,
  });
  progress.finish();
  report.mockClear();
  update(10);
  const next = createLoadProgress(versions, '2k', controller.signal, report);
  controller.abort();
  next.track(file)!(10);
  expect(report).not.toHaveBeenCalled();
});

it('统一格式只统计选中的模型和语音，不统计背景音乐', () => {
  const versions = {
    'wallpaper.json': '100-8',
    'models/2k/test.png': '100-10',
    'models/4k/test.png': '100-20',
    'audio/voices/1.mp3': '100-4',
    'audio/bgm.ogg': '100-30',
  };
  const report = vi.fn();
  const progress = createLoadProgress(
    versions,
    '2k',
    new AbortController().signal,
    report
  );
  progress.track('models/2k/test.png')!(10);
  progress.track('audio/voices/1.mp3')!(4);
  expect(report).toHaveBeenLastCalledWith({
    stage: 'parse',
    received: 14,
    total: 14,
  });
});
