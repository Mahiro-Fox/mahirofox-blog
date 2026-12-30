import type { Quality } from './assets';
import type { SpineSource } from './cache';
import { isVoiceFile } from './voice-preload';

export type SpineLoadState =
  | { stage: 'prepare' }
  | {
      stage: 'read' | 'download' | 'voice' | 'parse';
      received: number;
      total: number | null;
    };

export type ReportSpineLoad = (state: SpineLoadState) => void;

// R2 的版本键为「修改时间-字节数」。只累计当前分辨率和预加载的语音。
export function createLoadProgress(
  versions: SpineSource['versions'],
  quality: Quality,
  signal: AbortSignal,
  report: ReportSpineLoad
) {
  const files = new Map<string, { size: number; received: number }>();
  let total = 0;
  let received = 0;
  let stage: 'read' | 'download' | 'voice' | 'parse' = 'read';
  let finished = false;
  const directory = `models/${quality}/`;
  for (const [file, version] of Object.entries(versions)) {
    const model =
      file.startsWith(directory) && /\.(skel|atlas|png)$/i.test(file);
    if (!model && !isVoiceFile(file)) continue;
    const size = Number(version.split('-').at(-1));
    if (!Number.isSafeInteger(size) || size <= 0) continue;
    files.set(file, { size, received: 0 });
    total += size;
  }
  function emit() {
    if (finished || signal.aborted) return;
    report({ stage, received, total: total || null });
  }
  return {
    track(file: string) {
      const entry = files.get(file);
      if (!entry || finished) return;
      return (bytes: number, cached = false) => {
        if (finished || signal.aborted) return;
        const next = Math.min(entry.size, Math.max(entry.received, bytes));
        const downloading = !cached && stage === 'read';
        if (next === entry.received && !downloading) return;
        if (downloading) stage = 'download';
        received += next - entry.received;
        entry.received = next;
        if (received === total && stage !== 'voice') stage = 'parse';
        emit();
      };
    },
    read: emit,
    waitForVoice() {
      if (received === total) return;
      stage = 'voice';
      emit();
    },
    finish() {
      finished = true;
    },
  };
}

export type LoadProgress = ReturnType<typeof createLoadProgress>;
