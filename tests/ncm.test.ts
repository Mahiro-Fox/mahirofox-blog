import * as aesjs from 'aes-js';
import { describe, expect, it } from 'vitest';
import {
  buildKeyBox,
  buildKeyStream,
  CORE_KEY,
  decryptAudioInPlace,
  META_KEY,
  stripPkcs7,
  xorBytes,
} from '@/lib/audio/ncm/crypto';
import { decryptNcm, isNcmFile, sniffAudioFormat } from '@/lib/audio/ncm/decrypt';
import type { NcmMeta } from '@/lib/audio/ncm/meta';
import {
  buildOutputBaseName,
  sanitizeFileName,
  uniqueFileName,
} from '@/lib/audio/ncm/task';

const MAGIC = 'CTENFDAM';
const META_PREFIX = "163 key(Don't modify):";

function ascii(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) {
    bytes[i] = text.charCodeAt(i);
  }
  return bytes;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function pkcs7Pad(data: Uint8Array): Uint8Array {
  const pad = 16 - (data.length % 16);
  const output = new Uint8Array(data.length + pad);
  output.set(data);
  output.fill(pad, data.length);
  return output;
}

function writeUint32(target: Uint8Array, offset: number, value: number): void {
  new DataView(target.buffer, target.byteOffset, target.byteLength).setUint32(
    offset,
    value,
    true
  );
}

function buildKeyBlob(key: Uint8Array): Uint8Array {
  const plain = concat(ascii('neteasecloudmusic'), key);
  const encrypted = new aesjs.ModeOfOperation.ecb(CORE_KEY).encrypt(
    pkcs7Pad(plain)
  );
  return xorBytes(encrypted, 0x64);
}

function buildMetaBlob(meta: NcmMeta): Uint8Array {
  const json = `music:${JSON.stringify(meta)}`;
  const encrypted = new aesjs.ModeOfOperation.ecb(META_KEY).encrypt(
    pkcs7Pad(ascii(json))
  );
  const base64 = Buffer.from(encrypted).toString('base64');
  return xorBytes(ascii(`${META_PREFIX}${base64}`), 0x63);
}

function buildNcm(options: {
  key: Uint8Array;
  audio: Uint8Array;
  meta: NcmMeta;
  image: Uint8Array;
}): Uint8Array {
  const { key, audio, meta, image } = options;
  const keyBlob = buildKeyBlob(key);
  const metaBlob = buildMetaBlob(meta);

  // 加密与解密是同一个 XOR 过程
  const encryptedAudio = audio.slice();
  decryptAudioInPlace(
    encryptedAudio,
    buildKeyStream(buildKeyBox(key))
  );

  const total =
    8 + 2 + 4 + keyBlob.length + 4 + metaBlob.length + 4 + 5 + 4 + image.length + encryptedAudio.length;
  const output = new Uint8Array(total);
  let offset = 0;

  output.set(ascii(MAGIC), offset);
  offset += 8;
  offset += 2; // 版本占位

  writeUint32(output, offset, keyBlob.length);
  offset += 4;
  output.set(keyBlob, offset);
  offset += keyBlob.length;

  writeUint32(output, offset, metaBlob.length);
  offset += 4;
  output.set(metaBlob, offset);
  offset += metaBlob.length;

  offset += 4; // CRC32（不校验）
  offset += 5; // 占位

  writeUint32(output, offset, image.length);
  offset += 4;
  output.set(image, offset);
  offset += image.length;

  output.set(encryptedAudio, offset);
  return output;
}

describe('NCM 解密', () => {
  const key = new Uint8Array(16).fill(0x11);
  const audio = new Uint8Array([
    0xff, 0xfb, 0x90, 0x64, 0x00, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03, 0x04,
    0x05, 0x06, 0x07, 0x08,
  ]);
  const meta: NcmMeta = {
    musicName: 'Test Song',
    artist: [
      ['Artist A', 1],
      ['Artist B', 2],
    ],
    album: 'Test Album',
    format: 'mp3',
  };
  const image = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

  it('完整解析头部、元数据、封面并还原音频', () => {
    const file = buildNcm({ key, audio, meta, image });
    const decoded = decryptNcm(file);

    expect(decoded.format).toBe('mp3');
    expect(Array.from(decoded.audio)).toEqual(Array.from(audio));
    expect(decoded.tags).toEqual({
      title: 'Test Song',
      artists: ['Artist A', 'Artist B'],
      album: 'Test Album',
    });
    expect(decoded.picture?.mime).toBe('image/jpeg');
    expect(Array.from(decoded.picture?.data ?? [])).toEqual(Array.from(image));
    expect(decoded.warnings).toEqual([]);
  });

  it('拒绝非 NCM 文件', () => {
    expect(isNcmFile(new Uint8Array([1, 2, 3]))).toBe(false);
    expect(() => decryptNcm(new Uint8Array(16))).toThrow('不是有效的 NCM 文件');
  });
});

describe('NCM 工具函数', () => {
  it('stripPkcs7 只移除合法填充', () => {
    expect(Array.from(stripPkcs7(new Uint8Array([1, 2, 3, 3, 3])))).toEqual([
      1, 2,
    ]);
    expect(Array.from(stripPkcs7(new Uint8Array([1, 2, 3, 4])))).toEqual([
      1, 2, 3, 4,
    ]);
  });

  it('key box 是 0-255 的排列，且可重复生成', () => {
    const key = new Uint8Array([0x01, 0x02, 0x03, 0x04]);
    const box = buildKeyBox(key);
    const again = buildKeyBox(key);

    expect(box.length).toBe(256);
    expect(new Set(box).size).toBe(256);
    expect(Array.from(box)).toEqual(Array.from(again));
  });

  it('按魔数识别音频格式', () => {
    expect(sniffAudioFormat(ascii('fLaC')).format).toBe('flac');
    expect(sniffAudioFormat(ascii('ID3')).format).toBe('mp3');
    expect(sniffAudioFormat(new Uint8Array([0xff, 0xfb, 0x00])).format).toBe(
      'mp3'
    );
    expect(sniffAudioFormat(ascii('OggS')).format).toBe('ogg');
    expect(sniffAudioFormat(ascii('RIFF')).format).toBe('wav');
    expect(sniffAudioFormat(new Uint8Array([0, 1, 2, 3])).format).toBe(
      'unknown'
    );
  });
});

describe('输出文件命名', () => {
  it('过滤非法字符并按“歌手 - 歌名”生成', () => {
    expect(sanitizeFileName('a/b:c*?"<>|d')).not.toMatch(/[\\/:*?"<>|]/);
    expect(
      buildOutputBaseName({ title: 'Song', artists: ['A', 'B'] }, 'fallback')
    ).toBe('A, B - Song');
    expect(buildOutputBaseName({}, 'My File')).toBe('My File');
  });

  it('重名时追加序号', () => {
    const used = new Set<string>();
    expect(uniqueFileName('a.mp3', used)).toBe('a.mp3');
    expect(uniqueFileName('a.mp3', used)).toBe('a (2).mp3');
    expect(uniqueFileName('a.mp3', used)).toBe('a (3).mp3');
  });
});
