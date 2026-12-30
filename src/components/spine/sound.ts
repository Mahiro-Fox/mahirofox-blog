// 两个独立的媒体元素，使用角色目录中已有的背景音乐和语音。
export function createSound(
  loadAudio: (file: string) => Promise<string>,
  signal: AbortSignal,
  bgm?: string
) {
  const music = new Audio();
  const voice = new Audio();
  music.loop = true;
  let paused = true;
  let resumeVoice = false;
  let voiceRequest = 0;

  function warn(error: unknown) {
    if (!signal.aborted) console.warn('壁纸音频加载失败', error);
  }
  if (bgm)
    void loadAudio(bgm)
      .then((url) => {
        if (signal.aborted) return;
        music.src = url;
        playMusic();
      })
      .catch(warn);

  function playMusic() {
    if (
      !music.src ||
      paused ||
      !music.paused ||
      !music.volume ||
      signal.aborted
    )
      return;
    void music.play().catch((error) => {
      if (error.name === 'NotAllowedError' && !signal.aborted) {
        // 自动播放被浏览器阻止，等待下一次用户操作。
        window.addEventListener('pointerup', unlock, {
          signal,
          capture: true,
        });
        window.addEventListener('keydown', unlock, { signal, capture: true });
      }
    });
  }
  function unlock() {
    if (paused || !music.volume) return;
    window.removeEventListener('pointerup', unlock, true);
    window.removeEventListener('keydown', unlock, true);
    playMusic();
  }
  function stopVoice() {
    voiceRequest++;
    resumeVoice = false;
    voice.pause();
    voice.removeAttribute('src');
    voice.load();
  }
  function speak(file: string) {
    const request = ++voiceRequest;
    if (paused || !voice.volume) return;
    const started = performance.now();
    void loadAudio(file)
      .then((url) => {
        if (signal.aborted || request !== voiceRequest) return;
        // 弱网超时后保留缓存，跳过已经明显落后于口型的语音。
        if (performance.now() - started > 200) return;
        voice.src = url;
        if (paused) resumeVoice = true;
        else void voice.play().catch(() => {});
      })
      .catch(warn);
  }
  function sync(
    musicVolume: number,
    voiceVolume: number,
    shouldPause: boolean
  ) {
    const start = paused || music.volume === 0;
    music.volume = musicVolume;
    voice.volume = voiceVolume;
    if (shouldPause && !paused) resumeVoice = !voice.paused && !voice.ended;
    paused = shouldPause;
    if (paused || !musicVolume) music.pause();
    else if (start) playMusic();
    if (paused) voice.pause();
    else if (resumeVoice) {
      resumeVoice = false;
      void voice.play().catch(() => {});
    }
  }
  signal.addEventListener(
    'abort',
    () => {
      music.pause();
      music.removeAttribute('src');
      music.load();
      stopVoice();
    },
    { once: true }
  );
  return { sync, speak, stopVoice };
}
