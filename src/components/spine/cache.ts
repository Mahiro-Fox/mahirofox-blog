import { trackModelDownload } from '@/lib/model/loading';
import { createIdbStore } from '@/lib/storage/idb';
import type { LoadProgress } from './loading';

const cache = createIdbStore('mahiro-spine', 1);

interface CachedFile {
  version: string;
  blob: Blob;
}

export interface SpineSource {
  base: string;
  versions: Record<string, string>;
}

// 用原始 R2 URL 做键，直连和同源代理共用缓存，文件更新时覆盖旧记录。
export function createSpineReader(
  { base, versions }: SpineSource,
  signal: AbortSignal,
  refresh = false,
  progress?: LoadProgress
) {
  let proxy = window.location.hostname === '127.0.0.1';
  async function readBlob(file: string) {
    signal.throwIfAborted();
    const url = new URL(file, base);
    const key = url.href;
    const version = versions[file];
    const update = progress?.track(file);
    if (version && !refresh) {
      const entry = await cache.get<CachedFile>(key);
      signal.throwIfAborted();
      if (
        entry?.version === version &&
        entry.blob instanceof Blob &&
        entry.blob.size > 0 &&
        version.endsWith('-' + entry.blob.size)
      ) {
        update?.(entry.blob.size, true);
        return entry.blob;
      }
    }

    const params = new URLSearchParams({
      key: decodeURIComponent(url.pathname.slice(1)),
    });
    if (version) {
      url.searchParams.set('v', version);
      params.set('v', version);
    }
    const options: RequestInit = {
      signal,
      cache: refresh ? 'reload' : 'default',
    };
    const fallback = () => fetch('/next-api/spine?' + params, options);
    const response = proxy
      ? await fallback()
      : await fetch(url, options).catch(() => {
          signal.throwIfAborted();
          proxy = true;
          return fallback();
        });
    if (!response.ok) throw new Error(file + ' HTTP ' + response.status);
    const tracked = update
      ? trackModelDownload(response, signal, ({ received }) => update(received))
      : response;
    const blob = await tracked.blob();
    signal.throwIfAborted();
    if (!blob.size || blob.type.includes('text/html'))
      throw new Error('壁纸资源无效 ' + file);
    update?.(blob.size);
    if (version && version.endsWith('-' + blob.size)) {
      await cache.set(key, { version, blob } satisfies CachedFile);
      signal.throwIfAborted();
    }
    return blob;
  }
  return readBlob;
}
