import type {
  AudioFormat,
  DecodedAudio,
  EmbeddedPicture,
  MusicTags,
} from '../types';
import {
  aesEcbDecrypt,
  buildKeyBox,
  buildKeyStream,
  decryptAudioInPlace,
  extractAudioKey,
  KEYBOX_XOR,
  stripPkcs7,
  xorBytes,
} from './crypto';
import { parseNcmMeta, type NcmMeta } from './meta';

const NCM_MAGIC = 'CTENFDAM';

export interface NcmDecodedAudio extends DecodedAudio {
  meta: NcmMeta | null;
}

export interface NcmDecryptError extends Error {
  code: string;
}

function createNcmError(code: string, message: string): NcmDecryptError {
  const error = new Error(message) as NcmDecryptError;
  error.code = code;
  return error;
}

function ensureRange(offset: number, length: number, total: number): void {
  if (offset < 0 || length < 0 || offset + length > total) {
    throw createNcmError('TRUNCATED', 'NCM 文件结构不完整，可能已损坏');
  }
}

function matchesAscii(data: Uint8Array, offset: number, text: string): boolean {
  if (offset + text.length > data.length) return false;
  for (let i = 0; i < text.length; i += 1) {
    if (data[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

export function isNcmFile(data: Uint8Array): boolean {
  return matchesAscii(data, 0, NCM_MAGIC);
}

/** 用文件头魔数判断真实音频格式，不依赖元数据声明 */
export function sniffAudioFormat(data: Uint8Array): {
  format: AudioFormat;
  mime: string;
} {
  if (matchesAscii(data, 0, 'fLaC')) {
    return { format: 'flac', mime: 'audio/flac' };
  }
  if (matchesAscii(data, 0, 'ID3')) {
    return { format: 'mp3', mime: 'audio/mpeg' };
  }
  // MPEG 音频帧同步字 0xFFE0 - 0xFFFF
  if (data.length >= 2 && data[0] === 0xff && (data[1] & 0xe0) === 0xe0) {
    return { format: 'mp3', mime: 'audio/mpeg' };
  }
  if (matchesAscii(data, 0, 'OggS')) {
    return { format: 'ogg', mime: 'audio/ogg' };
  }
  if (matchesAscii(data, 0, 'RIFF')) {
    return { format: 'wav', mime: 'audio/wav' };
  }
  if (matchesAscii(data, 4, 'ftyp')) {
    return { format: 'm4a', mime: 'audio/mp4' };
  }
  return { format: 'unknown', mime: 'application/octet-stream' };
}

function sniffImageMime(data: Uint8Array): string {
  if (
    data.length >= 3 &&
    data[0] === 0xff &&
    data[1] === 0xd8 &&
    data[2] === 0xff
  ) {
    return 'image/jpeg';
  }
  if (
    data.length >= 8 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47
  ) {
    return 'image/png';
  }
  if (matchesAscii(data, 0, 'GIF8')) return 'image/gif';
  if (matchesAscii(data, 0, 'RIFF') && matchesAscii(data, 8, 'WEBP')) {
    return 'image/webp';
  }
  if (data.length >= 2 && data[0] === 0x42 && data[1] === 0x4d) {
    return 'image/bmp';
  }
  return 'image/jpeg';
}

function normalizeFormat(value: string | undefined): AudioFormat {
  switch ((value ?? '').toLowerCase()) {
    case 'mp3':
      return 'mp3';
    case 'flac':
      return 'flac';
    case 'm4a':
    case 'mp4':
      return 'm4a';
    case 'ogg':
      return 'ogg';
    case 'wav':
      return 'wav';
    default:
      return 'unknown';
  }
}

function cleanText(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function mapTags(meta: NcmMeta | null): MusicTags {
  const artists = (meta?.artist ?? [])
    .map((entry) => entry[0])
    .filter((name): name is string => typeof name === 'string')
    .map((name) => name.trim())
    .filter(Boolean);

  return {
    title: cleanText(meta?.musicName),
    artists: artists.length > 0 ? artists : undefined,
    album: cleanText(meta?.album),
  };
}

/**
 * 解密 NCM 文件。
 *
 * 结构：magic(8) + 2 字节占位 + keyLen(4) + keybox + metaLen(4) + meta
 *      + crc32(4) + 5 字节占位 + imageSize(4) + image + audio
 */
export function decryptNcm(input: Uint8Array): NcmDecodedAudio {
  if (!isNcmFile(input)) {
    throw createNcmError('INVALID_NCM', '不是有效的 NCM 文件');
  }

  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const readUint32 = (offset: number) => view.getUint32(offset, true);

  let offset = 8;
  offset += 2; // 2 字节版本占位

  ensureRange(offset, 4, input.length);
  const keyLength = readUint32(offset);
  offset += 4;

  ensureRange(offset, keyLength, input.length);
  const encryptedKey = input.subarray(offset, offset + keyLength);
  offset += keyLength;

  let keyPlain: Uint8Array;
  try {
    keyPlain = stripPkcs7(aesEcbDecrypt(xorBytes(encryptedKey, KEYBOX_XOR)));
  } catch {
    throw createNcmError(
      'KEY_DECRYPT_FAILED',
      'NCM 密钥解密失败，文件可能已损坏'
    );
  }

  const audioKey = extractAudioKey(keyPlain);
  if (!audioKey) {
    throw createNcmError(
      'INVALID_KEY',
      'NCM 密钥校验失败，文件可能不是标准 NCM'
    );
  }

  ensureRange(offset, 4, input.length);
  const metaLength = readUint32(offset);
  offset += 4;

  ensureRange(offset, metaLength, input.length);
  const meta =
    metaLength > 0
      ? parseNcmMeta(input.subarray(offset, offset + metaLength))
      : null;
  offset += metaLength;

  // CRC32 字段：实测并非解密后音频的校验值，主流实现也都不校验，直接跳过
  ensureRange(offset, 4, input.length);
  offset += 4;
  offset += 5; // 5 字节占位

  ensureRange(offset, 4, input.length);
  const imageSize = readUint32(offset);
  offset += 4;

  ensureRange(offset, imageSize, input.length);
  const imageData =
    imageSize > 0 ? input.slice(offset, offset + imageSize) : undefined;
  offset += imageSize;

  if (offset >= input.length) {
    throw createNcmError('NO_AUDIO', 'NCM 文件不包含音频数据');
  }
  const audio = input.slice(offset);
  const stream = buildKeyStream(buildKeyBox(audioKey));
  decryptAudioInPlace(audio, stream);

  const warnings: string[] = [];
  const sniffed = sniffAudioFormat(audio);
  const metaFormat = normalizeFormat(meta?.format);
  const format = sniffed.format !== 'unknown' ? sniffed.format : metaFormat;
  const mime =
    sniffed.format !== 'unknown'
      ? sniffed.mime
      : format === 'mp3'
        ? 'audio/mpeg'
        : format === 'flac'
          ? 'audio/flac'
          : 'application/octet-stream';

  if (sniffed.format === 'unknown' && metaFormat === 'unknown') {
    warnings.push('无法识别解密后的音频格式');
  }
  if (
    sniffed.format !== 'unknown' &&
    metaFormat !== 'unknown' &&
    sniffed.format !== metaFormat
  ) {
    warnings.push(`元数据声明为 ${metaFormat}，文件头实际为 ${sniffed.format}`);
  }
  if (!meta) {
    warnings.push('未解析到 NCM 元数据');
  }

  let picture: EmbeddedPicture | undefined;
  if (imageData && imageData.length > 0) {
    picture = {
      data: imageData,
      mime: sniffImageMime(imageData),
    };
  }

  return {
    audio,
    format,
    mime,
    tags: mapTags(meta),
    picture,
    warnings,
    meta,
  };
}
