import { afterEach, expect, it, vi } from 'vitest';
import { preloadVoices } from '@/components/spine/voice-preload';

afterEach(() => vi.useRealTimers());

it('只预取新目录中的语音，跳过旧目录和背景音乐', async () => {
  const load = vi.fn(async (file: string) => file);
  await preloadVoices(
    [
      'sound/Theme.wav',
      'audio/bgm.ogg',
      'sound/line.wav',
      'audio/voices/line_1.wav',
      'BGM.wav',
      'audio/voices/1-1.ogg',
      'audio/voices/CH01.mp3',
      '2k/a.png',
      '../bad.wav',
    ],
    load,
    new AbortController().signal
  );
  expect(load.mock.calls.flat()).toEqual([
    'audio/voices/line_1.wav',
    'audio/voices/1-1.ogg',
    'audio/voices/CH01.mp3',
  ]);
});

it('限制并发，五秒后放行，仍在进行的请求可继续填充缓存', async () => {
  vi.useFakeTimers();
  const load = vi.fn(
    () =>
      new Promise<string>((resolve) => setTimeout(() => resolve('ok'), 6000))
  );
  const ready = vi.fn();
  const wait = preloadVoices(
    [
      'audio/voices/1.wav',
      'audio/voices/2.wav',
      'audio/voices/3.wav',
      'audio/voices/4.wav',
      'audio/voices/5.wav',
    ],
    load,
    new AbortController().signal
  ).then(ready);
  expect(load).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(4999);
  expect(ready).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await wait;
  await vi.advanceTimersByTimeAsync(1000);
  expect(load).toHaveBeenCalledTimes(5);
  await vi.runAllTimersAsync();
});

it('切换角色立即停止等待，不再调度后续文件', async () => {
  const controller = new AbortController();
  const load = vi.fn(async () => 'ok');
  const wait = preloadVoices(
    [
      'audio/voices/1.wav',
      'audio/voices/2.wav',
      'audio/voices/3.wav',
      'audio/voices/4.wav',
      'audio/voices/5.wav',
    ],
    load,
    controller.signal
  );
  controller.abort();
  await wait;
  expect(load).toHaveBeenCalledTimes(4);
});
