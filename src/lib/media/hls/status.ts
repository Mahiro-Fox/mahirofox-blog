/**
 * HLS 线路状态判定规则（纯函数，浏览器端与后台采集共用）。
 *
 * 为什么单独抽一个模块：后台采集要先粗筛候选线路，前台详情页要实时判定。
 * 两边必须用同一套语义，否则会出现「后台说有 6 条可用、点开全是死的」的割裂。
 *
 * 语义（与 src/lib/media/hls/probe.ts 顶部说明一致）：
 * - ok       可播
 * - blocked  401/403/429/451：防盗链 / 限流 / 区域限制，内容还在，不算失效
 * - dead     404/410，或 200 但返回的不是 HLS 播放列表（错误页）
 * - unknown  5xx、超时、网络失败：源站抖动，不能判死
 */
export function isHlsPlaylistHead(text: string): boolean {
  return text
    .replace(/^\uFEFF/, '')
    .trimStart()
    .startsWith('#EXTM3U');
}

export function classifyHlsStatus(
  code: number,
  isHls: boolean
): MovieSourceStatus {
  if (code >= 200 && code < 300) return isHls ? 'ok' : 'dead';
  if (code === 401 || code === 403 || code === 429 || code === 451) {
    return 'blocked';
  }
  if (code === 404 || code === 410) return 'dead';
  // 5xx / 其他少见状态码：源站抖动或反爬，先不判死
  return 'unknown';
}
