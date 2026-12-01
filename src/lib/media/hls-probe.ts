/**
 * 影视线路探活（浏览器端）。
 *
 * 为什么必须在浏览器里探测，而不是后端跑巡检：
 * 这些 CDN 有地域差异。实测同一批线路从境外服务器请求有 25% 返回 404，
 * 而用户本机请求是 206 正常播放——服务端探测会把好线路判成失效。
 *
 * 为什么不能用 HEAD：
 * 实测 60 条线路里 21 条（35%）HEAD 返回 502/404，而 GET 全部 200。
 * 所以只能 GET 读首块内容，并用 #EXTM3U 确认拿到的真是 HLS 播放列表
 * （部分源站 200 返回的是 HTML 错误页）。播放列表只有几百字节，读完立刻 cancel。
 *
 * 状态语义：
 * - ok       可播
 * - blocked  服务端拒绝（401/403/451/429），通常是防盗链 / 限流 / 区域限制，
 *            不代表内容没了，所以不算「失效」
 * - dead     明确不存在（404/410）或 200 但返回的不是 HLS
 * - unknown  网络失败、超时、5xx。源站抖动也会这样，不拦用户
 */

const PROBE_TIMEOUT_MS = 8000;
const PROBE_CONCURRENCY = 4;
const CACHE_KEY = 'movie_sources_probe_v1';
const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX_ENTRIES = 400;

export interface SourceProbeResult {
  status: MovieSourceStatus;
  /** HTTP 状态码；网络失败 / 超时没有 */
  code?: number;
  ms: number;
}

type CacheEntry = { s: MovieSourceStatus; t: number };
type ProbeCache = Record<string, CacheEntry>;

function readCache(): ProbeCache {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as ProbeCache;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeCache(cache: ProbeCache) {
  try {
    const entries = Object.entries(cache)
      .sort((a, b) => b[1].t - a[1].t)
      .slice(0, CACHE_MAX_ENTRIES);
    localStorage.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // localStorage 写满或被禁用时静默放弃缓存，探测结果本身仍然可用
  }
}

/** 读取未过期的缓存结果，没有则返回 null */
export function cachedSourceStatus(url: string): MovieSourceStatus | null {
  if (typeof window === 'undefined') return null;
  const hit = readCache()[url];
  if (!hit) return null;
  if (Date.now() - hit.t > CACHE_TTL_MS) return null;
  return hit.s;
}

function classify(code: number, isHls: boolean): MovieSourceStatus {
  if (code >= 200 && code < 300) return isHls ? 'ok' : 'dead';
  if (code === 401 || code === 403 || code === 429 || code === 451) {
    return 'blocked';
  }
  if (code === 404 || code === 410) return 'dead';
  // 5xx / 其他少见状态码：源站抖动或反爬，先不判死
  return 'unknown';
}

/** 探测单条线路 */
export async function probeHlsSource(url: string): Promise<SourceProbeResult> {
  const startedAt = performance.now();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      cache: 'no-store',
    });

    if (!response.ok) {
      return {
        status: classify(response.status, false),
        code: response.status,
        ms: Math.round(performance.now() - startedAt),
      };
    }

    const reader = response.body?.getReader();
    if (!reader) {
      return { status: 'unknown', code: response.status, ms: 0 };
    }

    const { value } = await reader.read();
    await reader.cancel().catch(() => {});

    const head = value
      ? new TextDecoder().decode(value.subarray(0, 512))
      : '';
    const isHls = head.replace(/^\uFEFF/, '').trimStart().startsWith('#EXTM3U');

    return {
      status: classify(response.status, isHls),
      code: response.status,
      ms: Math.round(performance.now() - startedAt),
    };
  } catch {
    // 超时 / DNS / 断网：无法区分「源站挂了」和「用户网络抖动」，不拦
    return { status: 'unknown', ms: Math.round(performance.now() - startedAt) };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * 批量探测：先吃缓存，未命中的按并发上限补测。
 * 只缓存确定结论（ok / blocked / dead），unknown 下次访问会重新试。
 */
export async function probeHlsSources(
  urls: string[]
): Promise<Record<string, SourceProbeResult>> {
  const result: Record<string, SourceProbeResult> = {};
  const cache = readCache();
  const pending: string[] = [];

  for (const url of urls) {
    const hit = cache[url];
    if (hit && Date.now() - hit.t <= CACHE_TTL_MS) {
      result[url] = { status: hit.s, ms: 0 };
    } else {
      pending.push(url);
    }
  }

  for (let i = 0; i < pending.length; i += PROBE_CONCURRENCY) {
    const batch = pending.slice(i, i + PROBE_CONCURRENCY);
    const settled = await Promise.all(batch.map(probeHlsSource));
    settled.forEach((item, index) => {
      const url = batch[index];
      result[url] = item;
      if (item.status !== 'unknown') {
        cache[url] = { s: item.status, t: Date.now() };
      } else {
        delete cache[url];
      }
    });
  }

  if (pending.length > 0) writeCache(cache);
  return result;
}

/** 该状态是否值得让用户点（unknown 不拦） */
export function isSourcePlayable(status?: MovieSourceStatus): boolean {
  return status !== 'dead' && status !== 'blocked';
}
