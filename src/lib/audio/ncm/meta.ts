import { aesEcbDecryptMeta, META_XOR, stripPkcs7, xorBytes } from './crypto';

const META_PREFIX = "163 key(Don't modify):";

export interface NcmMeta {
  musicId?: number | string;
  musicName?: string;
  artist?: Array<[string, number]>;
  album?: string;
  albumPic?: string;
  format?: string;
  bitrate?: number;
  duration?: number;
  alias?: string[];
  relativePath?: string;
}

/** 逐字节转 ASCII 字符串，避免大数组展开导致栈溢出 */
function bytesToAscii(bytes: Uint8Array): string {
  let output = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    output += String.fromCharCode(
      ...bytes.subarray(i, Math.min(i + chunkSize, bytes.length))
    );
  }
  return output;
}

/** 在字节数组中查找 ASCII 前缀 */
function indexOfAscii(haystack: Uint8Array, needle: string): number {
  const length = needle.length;
  outer: for (let i = 0; i <= haystack.length - length; i += 1) {
    for (let j = 0; j < length; j += 1) {
      if (haystack[i + j] !== needle.charCodeAt(j)) continue outer;
    }
    return i;
  }
  return -1;
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * 解析 NCM 元数据：
 * 异或 0x63 → 去掉 22 字节前缀 → base64 → AES-ECB → 去 PKCS#7 → 去 "music:" → JSON
 */
export function parseNcmMeta(raw: Uint8Array): NcmMeta | null {
  const xored = xorBytes(raw, META_XOR);
  const index = indexOfAscii(xored, META_PREFIX);
  if (index < 0) return null;

  let payload: Uint8Array;
  try {
    payload = base64ToBytes(
      bytesToAscii(xored.subarray(index + META_PREFIX.length)).trim()
    );
  } catch {
    return null;
  }

  const plain = stripPkcs7(aesEcbDecryptMeta(payload));
  const text = new TextDecoder().decode(plain);
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;

  try {
    return JSON.parse(text.slice(start, end + 1)) as NcmMeta;
  } catch {
    return null;
  }
}
