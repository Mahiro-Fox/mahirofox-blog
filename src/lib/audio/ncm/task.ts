import { writeAudioTags } from '../tag-writer';
import type { AudioFormat, MusicTags } from '../types';
import { decryptNcm } from './decrypt';

export type NcmTaskStage = 'read' | 'decrypt' | 'tags' | 'done';

export interface NcmFileResult {
  blob: Blob;
  fileName: string;
  format: AudioFormat;
  tags: MusicTags;
  warnings: string[];
}

/** 过滤 Windows / macOS 非法字符，并限制长度 */
export function sanitizeFileName(name: string): string {
  return name
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^\.+|\.+$/g, '')
    .trim()
    .slice(0, 120);
}

/** 优先“歌手 - 歌名”，没有标签时退回原文件名 */
export function buildOutputBaseName(
  tags: MusicTags,
  fallbackBase: string
): string {
  const artist = tags.artists?.join(', ');
  const preferred =
    artist && tags.title
      ? `${artist} - ${tags.title}`
      : (tags.title ?? fallbackBase);
  return (
    sanitizeFileName(preferred) || sanitizeFileName(fallbackBase) || 'output'
  );
}

/** 重名时追加 (2)、(3)…，用于同一批次的输出文件 */
export function uniqueFileName(fileName: string, used: Set<string>): string {
  if (!used.has(fileName)) {
    used.add(fileName);
    return fileName;
  }

  const dot = fileName.lastIndexOf('.');
  const base = dot > 0 ? fileName.slice(0, dot) : fileName;
  const ext = dot > 0 ? fileName.slice(dot) : '';

  let index = 2;
  let candidate = `${base} (${index})${ext}`;
  while (used.has(candidate)) {
    index += 1;
    candidate = `${base} (${index})${ext}`;
  }

  used.add(candidate);
  return candidate;
}

/** 单个文件的完整处理：读取 → 解密 → 写标签 → 输出 Blob */
export async function decryptNcmFile(
  file: File,
  onProgress?: (stage: NcmTaskStage, ratio: number) => void
): Promise<NcmFileResult> {
  onProgress?.('read', 0);
  const input = new Uint8Array(await file.arrayBuffer());

  onProgress?.('decrypt', 0.2);
  const decoded = decryptNcm(input);

  onProgress?.('tags', 0.8);
  const blob = await writeAudioTags(decoded);

  const format = decoded.format;
  const extension = format === 'unknown' ? 'bin' : format;
  const fallbackBase = sanitizeFileName(file.name.replace(/\.ncm$/i, ''));
  const fileName = `${buildOutputBaseName(decoded.tags, fallbackBase)}.${extension}`;

  onProgress?.('done', 1);
  return {
    blob,
    fileName,
    format,
    tags: decoded.tags,
    warnings: decoded.warnings,
  };
}
