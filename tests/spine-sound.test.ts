import { afterEach, expect, it, vi } from 'vitest';
import { createSound } from '@/components/spine/sound';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function setup() {
  const channels: HTMLAudioElement[] = [];
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('Audio', function () {
    const audio = {
      src: '',
      volume: 1,
      loop: false,
      paused: true,
      ended: false,
      play: vi.fn(async () => {
        audio.paused = false;
      }),
      pause: () => {
        audio.paused = true;
      },
      load: vi.fn(),
      removeAttribute: () => {
        audio.src = '';
      },
    };
    channels.push(audio as unknown as HTMLAudioElement);
    return audio;
  });
  const controller = new AbortController();
  const sound = createSound(
    async (file) => '/角色/' + file,
    controller.signal,
    'audio/bgm.ogg'
  );
  const [music, voice] = channels;
  return { music, voice, sound, controller };
}

it('音乐循环，调整音乐音量不重播语音，调整语音音量不重播音乐', async () => {
  const { music, voice, sound } = setup();
  sound.sync(0.3, 0.5, false);
  sound.speak('audio/voices/talk.wav');
  await Promise.resolve();
  expect(music.src).toBe('/角色/audio/bgm.ogg');
  expect(music.loop).toBe(true);
  expect(voice.src).toBe('/角色/audio/voices/talk.wav');
  sound.sync(0.15, 0.5, false);
  expect([music.volume, voice.volume]).toEqual([0.15, 0.5]);
  sound.sync(0.15, 0.8, false);
  expect([music.volume, voice.volume]).toEqual([0.15, 0.8]);
  expect(music.play).toHaveBeenCalledOnce();
  expect(voice.play).toHaveBeenCalledOnce();
});

it('明显迟到的互动语音不会在动作中途补播', async () => {
  vi.useFakeTimers();
  const { sound, voice } = setup();
  sound.sync(0.3, 0.5, false);
  sound.speak('late');
  vi.advanceTimersByTime(300);
  await Promise.resolve();
  expect(voice.play).not.toHaveBeenCalled();
  sound.speak('next');
  await Promise.resolve();
  expect(voice.play).toHaveBeenCalledOnce();
});

it('暂停和恢复两个通道，切换角色时释放音频', async () => {
  const { music, voice, sound, controller } = setup();
  sound.sync(0.3, 0.5, false);
  sound.speak('audio/voices/talk.wav');
  await Promise.resolve();
  sound.sync(0.3, 0.5, true);
  expect(music.paused && voice.paused).toBe(true);
  sound.sync(0.3, 0.5, false);
  expect(music.paused || voice.paused).toBe(false);
  sound.sync(0, 0.5, false);
  expect(music.paused).toBe(true);
  expect(voice.paused).toBe(false);
  controller.abort();
  expect([music.src, voice.src]).toEqual(['', '']);
  expect(music.paused && voice.paused).toBe(true);
});

it('自动播放被拒绝后在首次交互解锁，暂停时不会被误唤醒', async () => {
  const { music, sound } = setup();
  vi.mocked(music.play).mockRejectedValueOnce(
    new DOMException('', 'NotAllowedError')
  );
  sound.sync(0.3, 0.5, false);
  await Promise.resolve();
  await Promise.resolve();
  sound.sync(0.3, 0.5, true);
  window.dispatchEvent(new Event('pointerup'));
  expect(music.paused).toBe(true);
  sound.sync(0.3, 0.5, false);
  window.dispatchEvent(new Event('pointerup'));
  expect(music.play).toHaveBeenCalledTimes(2);
});
