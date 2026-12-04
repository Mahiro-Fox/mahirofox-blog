/**
 * 图片混淆 Worker 入口：只做像素运算，不接触 DOM。
 */
import { createWorkerHandler } from '@/lib/worker/handler';
import { deobfuscateImageData, obfuscateImageData } from './index';
import type { ObfuscationProgress } from './types';
import type {
  ObfuscatorWorkerRequest,
  ObfuscatorWorkerResult,
} from './worker-protocol';

createWorkerHandler<ObfuscatorWorkerRequest, ObfuscatorWorkerResult>(
  async (request, { report }) => {
    const image = {
      width: request.width,
      height: request.height,
      data: new Uint8ClampedArray(request.buffer),
    };

    const options = {
      password: request.password,
      strength: request.strength,
      enhancement: request.enhancement,
      onProgress: (progress: ObfuscationProgress) => {
        report(progress.ratio, progress.stage);
      },
    };

    const result =
      request.mode === 'obfuscate'
        ? await obfuscateImageData(image, options)
        : await deobfuscateImageData(image, options);

    const buffer = result.data.buffer as ArrayBuffer;

    return {
      result: {
        buffer,
        width: result.width,
        height: result.height,
      },
      transfer: [buffer],
    };
  }
);
