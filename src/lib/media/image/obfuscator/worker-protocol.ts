/**
 * 主线程与图片混淆 Worker 之间的消息协议。
 */
import type { EnhancementId } from './types';

export interface ObfuscatorWorkerRequest {
  id: string;
  mode: 'obfuscate' | 'deobfuscate';
  buffer: ArrayBuffer;
  width: number;
  height: number;
  password: string;
  strength: number;
  enhancement?: EnhancementId;
}

export interface ObfuscatorWorkerResult {
  buffer: ArrayBuffer;
  width: number;
  height: number;
}
