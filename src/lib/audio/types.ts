export type AudioFormat = 'mp3' | 'flac' | 'm4a' | 'ogg' | 'wav' | 'unknown';

export interface MusicTags {
  title?: string;
  /** 写标签用，保留多艺术家结构 */
  artists?: string[];
  album?: string;
}

export interface EmbeddedPicture {
  data: Uint8Array;
  mime: string;
}

export interface DecodedAudio {
  /** 解密后的原始音频数据 */
  audio: Uint8Array;
  format: AudioFormat;
  mime: string;
  tags: MusicTags;
  picture?: EmbeddedPicture;
  /** 非致命问题，例如 CRC 不匹配、元数据缺失 */
  warnings: string[];
}
