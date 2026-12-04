import { writeToBlob } from 'audio-tag/browser';
import type { DecodedAudio, MusicTags } from './types';

export function hasWritableTags(tags: MusicTags): boolean {
  return Boolean(tags.title || tags.artists?.length || tags.album);
}

/**
 * 把标签与内嵌封面写回音频。
 * 只处理 MP3 / FLAC；其他格式或无标签时原样返回。
 */
export async function writeAudioTags(decoded: DecodedAudio): Promise<Blob> {
  // 解密结果始终是独立切片，buffer 就是完整音频，直接引用避免大文件再复制一次
  const audioBlob = new Blob([decoded.audio.buffer as ArrayBuffer], {
    type: decoded.mime,
  });

  if (
    (decoded.format !== 'mp3' && decoded.format !== 'flac') ||
    (!hasWritableTags(decoded.tags) && !decoded.picture)
  ) {
    return audioBlob;
  }

  return writeToBlob(audioBlob, {
    metadata: {
      title: decoded.tags.title,
      artist: decoded.tags.artists,
      album: decoded.tags.album,
      pictures: decoded.picture
        ? [
            {
              type: 3, // 封面（front cover）
              mimeType: decoded.picture.mime,
              description: 'Cover',
              data: decoded.picture.data,
            },
          ]
        : undefined,
    },
  });
}
