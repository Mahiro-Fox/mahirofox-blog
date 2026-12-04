import { runWorkerTask } from '@/lib/worker/client';
import type { NcmFileResult, NcmTaskStage } from './task';
import type {
  NcmDecryptRequest,
  NcmZipEntry,
  NcmZipRequest,
} from './worker-protocol';

export type NcmProgressHandler = (
  stage: NcmTaskStage | 'zip',
  ratio: number
) => void;

export interface NcmWorkerClient {
  decrypt(file: File, onProgress?: NcmProgressHandler): Promise<NcmFileResult>;
  zip(entries: NcmZipEntry[], onProgress?: NcmProgressHandler): Promise<Blob>;
  terminate(): void;
}

/** 每个客户端独占一个 Worker，队列串行调用即可 */
export function createNcmWorkerClient(): NcmWorkerClient {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), {
    type: 'module',
  });
  const controllers = new Set<AbortController>();
  let nextId = 0;

  const createId = () => `ncm-${(nextId += 1)}`;

  const toProgress = (handler?: NcmProgressHandler) =>
    handler
      ? (ratio: number, stage?: string) => {
          handler((stage ?? 'decrypt') as NcmTaskStage | 'zip', ratio);
        }
      : undefined;

  const run = <TResult>(
    request: NcmDecryptRequest | NcmZipRequest,
    onProgress?: NcmProgressHandler
  ): Promise<TResult> => {
    const controller = new AbortController();
    controllers.add(controller);

    return runWorkerTask<NcmDecryptRequest | NcmZipRequest, TResult>({
      worker,
      request,
      signal: controller.signal,
      onProgress: toProgress(onProgress),
    }).finally(() => {
      controllers.delete(controller);
    });
  };

  return {
    decrypt: (file, onProgress) =>
      run<NcmFileResult>({ id: createId(), type: 'decrypt', file }, onProgress),
    zip: (entries, onProgress) =>
      run<Blob>({ id: createId(), type: 'zip', entries }, onProgress),
    terminate: () => {
      for (const controller of controllers) {
        controller.abort();
      }
      controllers.clear();
      worker.terminate();
    },
  };
}
