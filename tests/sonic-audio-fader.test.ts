import { afterEach, expect, it, vi } from 'vitest';
import { AudioEngine } from '@/components/sonic/lib/audio/AudioEngine';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function setup() {
  vi.useFakeTimers();
  const audio = Object.assign(new EventTarget(), {
    src: '',
    ended: false,
    load: vi.fn(),
    play: vi.fn(async () => {}),
    pause: vi.fn(),
  });
  const gain = {
    value: 0,
    cancelScheduledValues: vi.fn(),
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
  };
  const node = { connect: vi.fn(), disconnect: vi.fn() };
  vi.stubGlobal('Audio', function () {
    return audio;
  });
  vi.stubGlobal('window', {
    AudioContext: class {
      currentTime = 2;
      createAnalyser = () => ({ frequencyBinCount: 512 });
      createMediaElementSource = () => node;
      createGain = vi
        .fn(() => ({ ...node, context: this, gain: { ...gain } }))
        .mockImplementationOnce(() => ({ ...node, context: this, gain }));
    },
  });
  const engine = new AudioEngine();
  engine.init();
  engine.loadUrl('first');
  audio.pause.mockClear();
  engine.play();
  await Promise.resolve();
  return { engine, audio, gain };
}

it('Sonic 等旧歌淡出后才换源，新歌开始播放后淡入', async () => {
  const { audio, engine, gain } = await setup();
  gain.value = 1;
  const change = engine.prepareTrackChange('second');
  const switched = change.ready.then(() => {
    if (!change.isCurrent()) return;
    gain.value = 0;
    engine.loadUrl('second');
    engine.play();
  });
  await vi.advanceTimersByTimeAsync(999);
  expect(audio.src).toBe('first');
  expect(audio.pause).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await switched;
  expect(audio.src).toBe('second');
  expect(gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(1, 3);
});

it('Sonic 连续选歌只保留最后一次，暂停会取消切歌', async () => {
  const { engine, gain } = await setup();
  gain.value = 1;
  const first = engine.prepareTrackChange('second');
  const last = engine.prepareTrackChange('third');
  await first.ready;
  expect(first.isCurrent()).toBe(false);
  expect(engine.pendingSongId).toBe('third');
  engine.togglePlay();
  await last.ready;
  expect(last.isCurrent()).toBe(false);
  expect(engine.isPlaying).toBe(false);
});

it('Sonic 从静音淡入，点击暂停后延迟一秒停止音频', async () => {
  const { audio, engine, gain } = await setup();
  expect(gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(1, 3);
  gain.value = 1;
  engine.togglePlay();
  expect(engine.isPlaying).toBe(false);
  expect(gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(0, 3);
  vi.advanceTimersByTime(999);
  expect(audio.pause).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(audio.pause).toHaveBeenCalledOnce();
});

it('Sonic 反向渐变、切歌和退出都会取消旧暂停任务', async () => {
  const { audio, engine, gain } = await setup();
  gain.value = 1;
  engine.pause();
  vi.advanceTimersByTime(500);
  gain.value = 0.5;
  engine.togglePlay();
  await Promise.resolve();
  expect(gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(1, 2.5);
  vi.advanceTimersByTime(1000);
  expect(audio.pause).not.toHaveBeenCalled();
  engine.pause();
  engine.loadUrl('second');
  expect(vi.getTimerCount()).toBe(0);
  engine.play();
  await Promise.resolve();
  engine.pause();
  engine.stopPlayback();
  expect(vi.getTimerCount()).toBe(0);
});

it('Sonic 仅在正常播完时自动切歌', async () => {
  const { audio, engine, gain } = await setup();
  engine.onTrackEnded = vi.fn();
  gain.value = 1;
  engine.pause();
  audio.ended = true;
  audio.dispatchEvent(new Event('ended'));
  expect(engine.onTrackEnded).not.toHaveBeenCalled();
  engine.play();
  await Promise.resolve();
  audio.dispatchEvent(new Event('ended'));
  expect(engine.onTrackEnded).toHaveBeenCalledOnce();
});
