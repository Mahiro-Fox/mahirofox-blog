import JSZip from 'jszip';
import { createWorkerHandler } from '@/lib/worker/handler';
import { decryptNcmFile } from './task';
import type { NcmWorkerRequest, NcmWorkerResult } from './worker-protocol';

createWorkerHandler<NcmWorkerRequest, NcmWorkerResult>(
  async (request, { report }) => {
    if (request.type === 'decrypt') {
      const result = await decryptNcmFile(request.file, (stage, ratio) => {
        report(ratio, stage);
      });
      return { result };
    }

    const zip = new JSZip();
    for (const entry of request.entries) {
      zip.file(entry.name, entry.blob);
    }

    // 音频本身已压缩，用 STORE 避免无意义的 DEFLATE 与 CPU 开销
    const blob = await zip.generateAsync(
      { type: 'blob', compression: 'STORE' },
      (metadata) => {
        report(metadata.percent / 100, 'zip');
      }
    );

    return { result: blob };
  }
);
