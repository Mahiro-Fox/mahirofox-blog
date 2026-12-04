import type { NcmFileResult } from './task';

export interface NcmZipEntry {
  name: string;
  blob: Blob;
}

export interface NcmDecryptRequest {
  id: string;
  type: 'decrypt';
  file: File;
}

export interface NcmZipRequest {
  id: string;
  type: 'zip';
  entries: NcmZipEntry[];
}

export type NcmWorkerRequest = NcmDecryptRequest | NcmZipRequest;

/** 解密任务返回文件结果，ZIP 任务返回打包后的 Blob */
export type NcmWorkerResult = NcmFileResult | Blob;
