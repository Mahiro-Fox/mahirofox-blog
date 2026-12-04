/**
 * 服务端 HLS 探活（后台采集 / agent 工具用）。
 *
 * 注意定位：这里的结果只用于「后台粗筛候选线路」，不能当成用户侧结论。
 * 实测同一批线路从境外服务器请求约 25% 会返回 404，本机浏览器却是 206，
 * 所以前台详情页仍必须在浏览器里自己探测（src/lib/media/hls/probe.ts）。
 *
 * 规则与前台完全一致（共用 hls-status.ts）：
 * - 必须 GET 读首块，禁止 HEAD（HEAD 会把 35% 可用线路判死）
 * - 首块必须能以 #EXTM3U 开头，才算真是播放列表
 */

import { classifyHlsStatus, isHlsPlaylistHead } from '@/lib/media/hls/status';
import { mapLimit } from '@/lib/shared/async';

const PROBE_TIMEOUT_MS = 6000;
const PROBE_CONCURRENCY = 6;
/** 播放列表只有几百字节，读够这个量就够判断，读完立刻断开 */
const HEAD_BYTES = 512;
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface HlsProbeResult {
  status: MovieSourceStatus;
  /** HTTP 状态码；网络失败 / 超时没有 */
  code?: number;
  ms: number;
}

export async function probeHlsUrl(url: string): Promise<HlsProbeResult> {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { 'User-Agent': UA },
      signal: controller.signal,
      cache: 'no-store',
    });

    if (!response.ok || !response.body) {
      return {
        status: classifyHlsStatus(response.status, false),
        code: response.status,
        ms: Date.now() - startedAt,
      };
    }

    const reader = response.body.getReader();
    const { value } = await reader.read();
    await reader.cancel().catch(() => {});

    const head = value
      ? new TextDecoder().decode(value.subarray(0, HEAD_BYTES))
      : '';

    return {
      status: classifyHlsStatus(response.status, isHlsPlaylistHead(head)),
      code: response.status,
      ms: Date.now() - startedAt,
    };
  } catch {
    // 超时 / DNS / 对端拒绝握手：无法区分源站挂了和网络抖动，不判死
    return { status: 'unknown', ms: Date.now() - startedAt };
  } finally {
    clearTimeout(timer);
  }
}

/** 批量探测，返回 url → 结果 的映射（未去重，由调用方保证输入唯一） */
export async function probeHlsUrls(
  urls: readonly string[],
  concurrency = PROBE_CONCURRENCY
): Promise<Record<string, HlsProbeResult>> {
  const settled = await mapLimit(urls, concurrency, (url) => probeHlsUrl(url));
  const result: Record<string, HlsProbeResult> = {};
  urls.forEach((url, index) => {
    result[url] = settled[index];
  });
  return result;
}
