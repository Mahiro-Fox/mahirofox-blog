import { afterEach, expect, it, vi } from 'vitest';
import { createAudioFader, watchTrackEnd } from '@/lib/media/audio-fader';

afterEach(() => {
  vi.useRealTimers();
});

function setup() {
  vi.useFakeTimers();
  const audio = { volume: 1, pause: vi.fn() };
  const fader = createAudioFader(audio, 0.8);
  return { audio, fader };
}

it('切歌先淡出，静音后才执行换源并淡入', () => {
  const { audio, fader } = setup();
  fader.fadeTo(1);
  vi.advanceTimersByTime(1000);
  const switchTrack = vi.fn(() => {
    expect(audio.volume).toBe(0);
    fader.fadeTo(1);
  });
  fader.fadeTo(0, switchTrack);
  vi.advanceTimersByTime(999);
  expect(switchTrack).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(switchTrack).toHaveBeenCalledOnce();
  expect(audio.pause).not.toHaveBeenCalled();
  vi.advanceTimersByTime(500);
  expect(audio.volume).toBeCloseTo(0.4);
  vi.advanceTimersByTime(500);
  expect(audio.volume).toBe(0.8);
});

it('自然播完前一秒淡出，拖回中段恢复音量', () => {
  const { audio, fader } = setup();
  fader.fadeTo(1);
  vi.advanceTimersByTime(1000);
  const media = Object.assign(new EventTarget(), {
    duration: 90,
    currentTime: 88.5,
    playbackRate: 1,
  });
  const dispose = watchTrackEnd(media as HTMLAudioElement, fader);
  vi.advanceTimersByTime(1000);
  expect(audio.volume).toBeCloseTo(0.4);
  media.currentTime = 30;
  media.dispatchEvent(new Event('timeupdate'));
  vi.advanceTimersByTime(500);
  expect(audio.volume).toBe(0.8);
  dispose();
});

it('播放时淡入到设定音量，暂停时淡出一秒再停止', () => {
  const { audio, fader } = setup();
  fader.fadeTo(1);
  expect(audio.volume).toBe(0);
  vi.advanceTimersByTime(500);
  expect(audio.volume).toBeCloseTo(0.4);
  vi.advanceTimersByTime(500);
  expect(audio.volume).toBe(0.8);

  fader.fadeTo(0);
  vi.advanceTimersByTime(500);
  expect(audio.volume).toBeCloseTo(0.4);
  vi.advanceTimersByTime(499);
  expect(audio.pause).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(audio.volume).toBe(0);
  expect(audio.pause).toHaveBeenCalledOnce();
});

it('淡出时可调音量并从当前音量恢复，旧暂停任务失效', () => {
  const { audio, fader } = setup();
  fader.fadeTo(1);
  vi.advanceTimersByTime(1000);
  fader.fadeTo(0);
  vi.advanceTimersByTime(500);
  fader.setVolume(0.6);
  expect(audio.volume).toBeCloseTo(0.3);
  fader.fadeTo(1);
  expect(audio.volume).toBeCloseTo(0.3);
  vi.advanceTimersByTime(1000);
  expect(audio.volume).toBe(0.6);
  expect(audio.pause).not.toHaveBeenCalled();
});
