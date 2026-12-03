import dns from 'node:dns/promises';
import { isIP } from 'node:net';

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export class UnsafeTargetError extends Error {
  constructor(url: string, reason = '目标地址不允许访问') {
    super(`${reason}：${url}`);
    this.name = 'UnsafeTargetError';
  }
}

function stripIpBracketsAndZone(addr: string): string {
  const withoutBrackets =
    addr.startsWith('[') && addr.endsWith(']') ? addr.slice(1, -1) : addr;
  const zoneIdx = withoutBrackets.indexOf('%');
  return zoneIdx >= 0 ? withoutBrackets.slice(0, zoneIdx) : withoutBrackets;
}

function isPrivateIPv4Octets(
  p: readonly [number, number, number, number]
): boolean {
  const [a, b, c] = p;
  return (
    a === 0 || // 0.0.0.0/8
    a === 10 || // 10.0.0.0/8
    (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 CGNAT
    a === 127 || // 127.0.0.0/8 loopback
    (a === 169 && b === 254) || // 169.254.0.0/16 link-local / cloud metadata
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12
    (a === 192 && b === 0 && c === 0) || // 192.0.0.0/24
    (a === 192 && b === 0 && c === 2) || // 192.0.2.0/24 TEST-NET-1
    (a === 192 && b === 168) || // 192.168.0.0/16
    (a === 198 && (b === 18 || b === 19)) || // 198.18.0.0/15 benchmarking
    (a === 198 && b === 51 && c === 100) || // 198.51.100.0/24 TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // 203.0.113.0/24 TEST-NET-3
    a >= 224 // 224.0.0.0/4 multicast & 240.0.0.0/4 reserved
  );
}

/** 将合法 IPv6 字符串解析为 8 个 16-bit 段，用于准确识别映射/保留网段 */
function parseIPv6Hextets(addr: string): number[] | null {
  let working = addr.toLowerCase();
  const lastColon = working.lastIndexOf(':');
  if (lastColon >= 0 && working.slice(lastColon + 1).includes('.')) {
    const ipv4Part = working.slice(lastColon + 1);
    if (isIP(ipv4Part) !== 4) return null;
    const octets = ipv4Part.split('.').map(Number);
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const parts = working.split('::');
  if (parts.length > 2) return null;

  const head = parts[0] ? parts[0].split(':') : [];
  const tail = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  const missing = 8 - (head.length + tail.length);
  if (parts.length === 1 && missing !== 0) return null;
  if (parts.length === 2 && missing < 0) return null;

  const hexStrings = [
    ...head,
    ...new Array<string>(Math.max(0, missing)).fill('0'),
    ...tail,
  ];
  if (hexStrings.length !== 8) return null;

  const values = hexStrings.map((s) => Number.parseInt(s, 16));
  if (values.some((v) => !Number.isFinite(v) || v < 0 || v > 0xffff)) {
    return null;
  }
  return values;
}

/** 判断 IP（支持 IPv4、IPv6 及 IPv4-mapped IPv6）是否属于内网或保留地址 */
export function isPrivateIpAddress(rawAddr: string): boolean {
  const addr = stripIpBracketsAndZone(rawAddr.trim());
  const version = isIP(addr);

  if (version === 4) {
    const p = addr.split('.').map(Number);
    return isPrivateIPv4Octets([p[0], p[1], p[2], p[3]]);
  }

  if (version === 6) {
    const h = parseIPv6Hextets(addr);
    if (!h) return true;

    const allFirstSixZero =
      h[0] === 0 &&
      h[1] === 0 &&
      h[2] === 0 &&
      h[3] === 0 &&
      h[4] === 0 &&
      h[5] === 0;
    const isLoopbackOrUnspecified =
      allFirstSixZero && h[6] === 0 && (h[7] === 0 || h[7] === 1);
    if (isLoopbackOrUnspecified) return true;

    // ::ffff:0:0/96 (IPv4-mapped) 或 ::/96 (IPv4-compatible)
    const isIPv4Mapped =
      h[0] === 0 &&
      h[1] === 0 &&
      h[2] === 0 &&
      h[3] === 0 &&
      h[4] === 0 &&
      (h[5] === 0xffff || h[5] === 0);
    if (isIPv4Mapped) {
      return isPrivateIPv4Octets([
        (h[6] >> 8) & 0xff,
        h[6] & 0xff,
        (h[7] >> 8) & 0xff,
        h[7] & 0xff,
      ]);
    }

    // 64:ff9b::/96 (NAT64 well-known) & 64:ff9b:1::/48
    if (h[0] === 0x0064 && h[1] === 0xff9b) {
      if (h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
        return isPrivateIPv4Octets([
          (h[6] >> 8) & 0xff,
          h[6] & 0xff,
          (h[7] >> 8) & 0xff,
          h[7] & 0xff,
        ]);
      }
      if (h[2] === 1) return true;
    }

    // fe80::/10 link-local
    if ((h[0] & 0xffc0) === 0xfe80) return true;
    // fc00::/7 unique local (fc.. / fd..)
    if ((h[0] & 0xfe00) === 0xfc00) return true;
    // ff00::/8 multicast
    if ((h[0] & 0xff00) === 0xff00) return true;
    // 100::/64 discard-only
    if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) {
      return true;
    }
    // 2001:db8::/32 documentation
    if (h[0] === 0x2001 && h[1] === 0x0db8) return true;

    return false;
  }

  return true;
}

/** 校验目标 URL 是否安全：仅允许 http/https，且所有解析 IP 均非内网/保留地址 */
export async function isSafeTarget(rawUrl: string): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  if (parsed.username || parsed.password) {
    return false;
  }

  const host = stripIpBracketsAndZone(parsed.hostname);
  if (!host) return false;

  if (isIP(host) > 0) {
    return !isPrivateIpAddress(host);
  }

  let addresses: { address: string; family: number }[];
  try {
    addresses = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    return false;
  }
  if (!addresses || addresses.length === 0) return false;
  return !addresses.some((a) => isPrivateIpAddress(a.address));
}

export interface SafeFetchOptions {
  headers?: HeadersInit;
  timeoutMs?: number;
  maxRedirects?: number;
  cache?: RequestCache;
}

/**
 * 具备 SSRF 防护的 fetch：
 * - 首跳和每次 3xx 重定向前都重新校验协议与解析 IP，防止重定向绕过；
 * - 强制超时控制，避免慢响应耗尽连接。
 */
export async function safeFetch(
  rawUrl: string,
  options: SafeFetchOptions = {}
): Promise<{ response: Response; finalUrl: string }> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let currentUrl = rawUrl.trim();
  try {
    for (let hop = 0; hop <= maxRedirects; hop++) {
      if (!(await isSafeTarget(currentUrl))) {
        throw new UnsafeTargetError(currentUrl);
      }

      const response = await fetch(currentUrl, {
        headers: options.headers,
        signal: controller.signal,
        redirect: 'manual',
        cache: options.cache ?? 'no-store',
      });

      if (REDIRECT_STATUSES.has(response.status)) {
        await response.body?.cancel().catch(() => {});
        const location = response.headers.get('location');
        if (!location) {
          throw new Error(`重定向响应缺少 Location（${response.status}）`);
        }
        if (hop === maxRedirects) {
          throw new Error(`重定向次数超过上限（${maxRedirects}）`);
        }
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }

      return { response, finalUrl: currentUrl };
    }

    throw new Error(`重定向次数超过上限（${maxRedirects}）`);
  } finally {
    clearTimeout(timer);
  }
}

/** 按字节上限流式读取响应体，超出后主动取消下游流 */
export async function readCappedText(
  response: Response,
  limitBytes: number
): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';

  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < limitBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  await reader.cancel().catch(() => {});

  const merged = new Uint8Array(Math.min(size, limitBytes));
  let offset = 0;
  for (const chunk of chunks) {
    const rest = Math.min(chunk.byteLength, merged.byteLength - offset);
    if (rest <= 0) break;
    merged.set(chunk.subarray(0, rest), offset);
    offset += rest;
  }
  return new TextDecoder('utf-8').decode(merged);
}
