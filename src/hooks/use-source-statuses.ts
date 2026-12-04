'use client';

import { useEffect, useState } from 'react';
import {
  cachedSourceStatus,
  probeHlsSources,
  type SourceProbeResult,
} from '@/lib/media/hls/probe';

/** url -> 探活状态 */
export type SourceStatusMap = Record<string, MovieSourceStatus>;

/**
 * 对一组播放线路做浏览器端探活。
 *
 * 流程：先用 localStorage 里的缓存同步出一版状态（秒开），再并发实测补齐。
 * 探活结果只用于「能不能点」的提示，拿不到结论（unknown）时不拦用户。
 */
export function useSourceStatuses(sources: MovieSource[]) {
  const [statuses, setStatuses] = useState<SourceStatusMap>({});
  const [probing, setProbing] = useState(false);

  useEffect(() => {
    if (sources.length === 0) return;

    let cancelled = false;

    // 缓存先出一版，避免首屏全显示「检测中」
    const seeded: SourceStatusMap = {};
    for (const source of sources) {
      const cached = cachedSourceStatus(source.url);
      if (cached) seeded[source.url] = cached;
    }
    setStatuses(seeded);
    setProbing(true);

    void (async () => {
      const probed: Record<string, SourceProbeResult> = await probeHlsSources(
        sources.map((source) => source.url)
      );
      if (cancelled) return;

      const next: SourceStatusMap = { ...seeded };
      for (const [url, item] of Object.entries(probed)) {
        next[url] = item.status;
      }
      setStatuses(next);
      setProbing(false);
    })();

    return () => {
      cancelled = true;
    };
  }, [sources]);

  return { statuses, probing };
}
