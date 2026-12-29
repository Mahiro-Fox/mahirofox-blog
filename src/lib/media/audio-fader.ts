const FADE_MS = 1000;

function fadeDuration(start: number, target: number) {
  return Math.abs(target - start) * FADE_MS;
}

// 自然播放到结尾时提前淡出，仍由原生 ended 事件驱动切歌。
export function watchTrackEnd(
  audio: HTMLAudioElement,
  fader: Pick<ReturnType<typeof createAudioFader>, 'fadeTo'>
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let fading = false;
  const update = () => {
    clearTimeout(timer);
    if (audio.paused || audio.ended) return;
    const remaining =
      ((audio.duration - audio.currentTime) * 1000) / audio.playbackRate;
    if (audio.loop || remaining > FADE_MS) {
      if (fading) fader.fadeTo(1);
      fading = false;
    }
    if (audio.loop || fading || !(remaining > 0 && remaining <= 2 * FADE_MS))
      return;
    timer = setTimeout(
      () => {
        if (audio.paused || audio.loop || audio.seeking) return;
        fading = true;
        fader.fadeTo(0, () => {});
      },
      Math.max(0, remaining - FADE_MS)
    );
  };
  audio.addEventListener('timeupdate', update);
  update();
  return () => {
    clearTimeout(timer);
    audio.removeEventListener('timeupdate', update);
  };
}

// Web Audio 由音频线程执行渐变，用户音量仍由下游独立节点控制。
export function createGainFader(
  { gain, context }: Pick<GainNode, 'gain' | 'context'>,
  pause: () => void
) {
  let timer: ReturnType<typeof setTimeout> | undefined;

  function hold(value = gain.value) {
    clearTimeout(timer);
    timer = undefined;
    const now = context.currentTime;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(value, now);
    return now;
  }

  return {
    reset: () => hold(0),
    cancel: () => hold(),
    fadeTo(target: 0 | 1, onSilent = pause) {
      const start = gain.value;
      const now = hold(start);
      const duration = fadeDuration(start, target);
      gain.linearRampToValueAtTime(target, now + duration / 1000);
      if (target === 0) {
        if (duration === 0) onSilent();
        else timer = setTimeout(onSilent, duration);
      }
    },
  };
}

export function createAudioFader(
  audio: Pick<HTMLAudioElement, 'volume' | 'pause'>,
  volume: number
) {
  // 单独维护淡入淡出系数，保留用户设置的音量。
  let gain = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  audio.volume = 0;

  function applyGain(value: number) {
    gain = value;
    audio.volume = volume * gain;
  }

  function cancel() {
    clearInterval(timer);
    timer = undefined;
  }

  function fadeTo(target: 0 | 1, onSilent = () => audio.pause()) {
    cancel();
    const start = gain;
    const startedAt = performance.now();
    const tick = () => {
      const elapsed = performance.now() - startedAt;
      // 中途反向时保持相同的变化速度。
      if (elapsed >= fadeDuration(start, target)) {
        cancel();
        applyGain(target);
        if (target === 0) onSilent();
        return;
      }
      applyGain(start + (target === 1 ? elapsed : -elapsed) / FADE_MS);
    };
    timer = setInterval(tick, 20);
    tick();
  }

  return {
    cancel,
    fadeTo,
    reset: () => {
      cancel();
      applyGain(0);
    },
    setVolume: (value: number) => {
      volume = value;
      applyGain(gain);
    },
  };
}
