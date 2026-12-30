export function isAudioFile(file: string) {
  return /^audio\/(?:bgm|voices\/[\w-]+)\.(?:wav|ogg|mp3)$/.test(file);
}
export function isVoiceFile(file: string) {
  return file.startsWith('audio/voices/') && isAudioFile(file);
}

// 仅预取当前角色的语音，背景音乐单独加载，避免大文件阻塞开场。
export async function preloadVoices(
  files: string[],
  load: (file: string) => Promise<string>,
  signal: AbortSignal
) {
  const voices = files.filter(isVoiceFile);
  if (!voices.length || signal.aborted) return;
  let next = 0;
  async function worker() {
    while (!signal.aborted && next < voices.length) {
      const file = voices[next++];
      try {
        await load(file);
      } catch (error) {
        if (!signal.aborted) console.warn('语音预加载失败', file, error);
      }
    }
  }
  // 超时仅结束前台等待，后台继续填充缓存，切换角色由场景信号取消。
  await new Promise<void>((resolve) => {
    const timer = setTimeout(done, 5000);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
    void Promise.all(
      Array.from({ length: Math.min(4, voices.length) }, worker)
    ).then(done);
  });
}
