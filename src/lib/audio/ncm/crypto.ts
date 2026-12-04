import * as aesjs from 'aes-js';

/** NCM 全局固定的 AES-128 核心密钥 */
export const CORE_KEY = aesjs.utils.hex.toBytes(
  '687A4852416D736F356B496E62617857'
);
/** NCM 元数据固定密钥 */
export const META_KEY = aesjs.utils.hex.toBytes(
  '2331346C6A6B5F215C5D2630553C2728'
);

/** keybox 解密前的固定异或值 */
export const KEYBOX_XOR = 0x64;
/** 元数据解密前的固定异或值 */
export const META_XOR = 0x63;

const KEYBOX_MAGIC = 'neteasecloudmusic';
const KEYBOX_MAGIC_LENGTH = KEYBOX_MAGIC.length;

/** AES-128-ECB 解密（NCM 的 keybox 与元数据都用这个模式） */
export function aesEcbDecrypt(encrypted: Uint8Array): Uint8Array {
  const ecb = new aesjs.ModeOfOperation.ecb(CORE_KEY);
  return ecb.decrypt(encrypted);
}

/** 元数据使用独立的 key，不能和 keybox 共用 */
export function aesEcbDecryptMeta(encrypted: Uint8Array): Uint8Array {
  const ecb = new aesjs.ModeOfOperation.ecb(META_KEY);
  return ecb.decrypt(encrypted);
}

/** 去掉 PKCS#7 填充；非法填充时原样返回，避免误删数据 */
export function stripPkcs7(data: Uint8Array): Uint8Array {
  if (data.length === 0) return data;
  const pad = data[data.length - 1];
  if (pad < 1 || pad > 16 || pad > data.length) return data;
  for (let i = data.length - pad; i < data.length; i += 1) {
    if (data[i] !== pad) return data;
  }
  return data.subarray(0, data.length - pad);
}

/** 逐字节异或，返回新数组 */
export function xorBytes(data: Uint8Array, value: number): Uint8Array {
  const output = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i += 1) {
    output[i] = data[i] ^ value;
  }
  return output;
}

/** 从解密后的 keybox 中取出音频密钥，失败返回 null */
export function extractAudioKey(keybox: Uint8Array): Uint8Array | null {
  if (keybox.length <= KEYBOX_MAGIC_LENGTH) return null;
  for (let i = 0; i < KEYBOX_MAGIC_LENGTH; i += 1) {
    if (keybox[i] !== KEYBOX_MAGIC.charCodeAt(i)) return null;
  }
  return keybox.subarray(KEYBOX_MAGIC_LENGTH);
}

/** NCM 的 RC4 变体 KSA，生成 256 字节的 key box */
export function buildKeyBox(key: Uint8Array): Uint8Array {
  const box = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) {
    box[i] = i;
  }

  let c = 0;
  let lastByte = 0;
  let keyOffset = 0;
  for (let i = 0; i < 256; i += 1) {
    const swap = box[i];
    c = (swap + lastByte + key[keyOffset]) & 0xff;
    keyOffset = (keyOffset + 1) % key.length;
    box[i] = box[c];
    box[c] = swap;
    lastByte = c;
  }
  return box;
}

/**
 * 音频密钥流周期为 256 字节，预计算后逐字节异或。
 * 与原实现按 0x8000 分块的结果完全一致（0x8000 是 256 的整数倍）。
 */
export function buildKeyStream(box: Uint8Array): Uint8Array {
  const stream = new Uint8Array(256);
  for (let j = 0; j < 256; j += 1) {
    stream[j] = box[(box[j] + box[(box[j] + j) & 0xff]) & 0xff];
  }
  return stream;
}

/** 原地解密音频 */
export function decryptAudioInPlace(
  audio: Uint8Array,
  stream: Uint8Array
): void {
  for (let i = 0; i < audio.length; i += 1) {
    audio[i] ^= stream[(i + 1) & 0xff];
  }
}
