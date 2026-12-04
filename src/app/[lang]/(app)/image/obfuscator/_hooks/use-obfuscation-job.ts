'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  EnhancementId,
  ObfuscationMode,
  ObfuscationStage,
  RgbaImage,
} from '@/lib/media/image/obfuscator/types';
import { createImageObfuscatorWorker } from '@/lib/media/image/obfuscator/worker';
import type {
  ObfuscatorWorkerRequest,
  ObfuscatorWorkerResult,
} from '@/lib/media/image/obfuscator/worker-protocol';
import { runWorkerTask, type WorkerTaskFailure } from '@/lib/worker/client';

export type JobStatus = 'idle' | 'running' | 'done' | 'error';

export interface JobFailure extends Error {
  code: string;
}

export interface RunJobInput {
  image: RgbaImage;
  mode: ObfuscationMode;
  password: string;
  strength: number;
  enhancement: EnhancementId;
}

/** 批量队列用：把当前任务的进度同步到对应列表项 */
export interface RunJobCallbacks {
  onProgress?: (stage: ObfuscationStage, ratio: number) => void;
}

function createJobFailure(code: string, message: string): JobFailure {
  const error = new Error(message) as JobFailure;
  error.code = code;
  return error;
}

/**
 * 管理一次图片混淆任务：Worker 生命周期、transferable、进度与取消。
 */
export function useObfuscationJob() {
  const workerRef = useRef<Worker | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef(0);
  const mountedRef = useRef(true);

  const [status, setStatus] = useState<JobStatus>('idle');
  const [progress, setProgress] = useState(0);
  const [stage, setStage] = useState<ObfuscationStage>('derive-key');
  const [error, setError] = useState<JobFailure | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, []);

  /**
   * 主线程兜底：Worker 构造失败时仍保证功能可用。
   */
  const runOnMainThread = useCallback(
    async (
      input: RunJobInput,
      callbacks?: RunJobCallbacks
    ): Promise<RgbaImage> => {
      const { obfuscateImageData, deobfuscateImageData } = await import(
        '@/lib/media'
      );

      const options = {
        password: input.password,
        strength: input.strength,
        enhancement: input.enhancement,
        onProgress: (update: { stage: ObfuscationStage; ratio: number }) => {
          if (!mountedRef.current) return;
          setStage(update.stage);
          setProgress(update.ratio);
          callbacks?.onProgress?.(update.stage, update.ratio);
        },
      };

      const result =
        input.mode === 'obfuscate'
          ? await obfuscateImageData(input.image, options)
          : await deobfuscateImageData(input.image, options);

      if (mountedRef.current) {
        setStatus('done');
        setProgress(1);
      }

      return result;
    },
    []
  );

  const run = useCallback(
    async (
      input: RunJobInput,
      callbacks?: RunJobCallbacks
    ): Promise<RgbaImage> => {
      setStatus('running');
      setProgress(0);
      setStage('derive-key');
      setError(null);

      const controller = new AbortController();
      abortRef.current = controller;

      let worker: Worker;
      try {
        worker = createImageObfuscatorWorker();
      } catch {
        abortRef.current = null;
        return runOnMainThread(input, callbacks);
      }

      workerRef.current = worker;

      const request: ObfuscatorWorkerRequest = {
        id: String((requestIdRef.current += 1)),
        mode: input.mode,
        buffer: input.image.data.buffer as ArrayBuffer,
        width: input.image.width,
        height: input.image.height,
        password: input.password,
        strength: input.strength,
        enhancement: input.enhancement,
      };

      try {
        const result = await runWorkerTask<
          ObfuscatorWorkerRequest,
          ObfuscatorWorkerResult
        >({
          worker,
          request,
          // 使用 transferable 转移像素缓冲区，避免结构化克隆拷贝
          transfer: [request.buffer],
          terminateOnSettle: true,
          signal: controller.signal,
          onProgress: (ratio, nextStage) => {
            const resolvedStage = (nextStage ??
              'derive-key') as ObfuscationStage;
            if (mountedRef.current) {
              setStage(resolvedStage);
              setProgress(ratio);
            }
            callbacks?.onProgress?.(resolvedStage, ratio);
          },
        });

        if (mountedRef.current) {
          setStatus('done');
          setProgress(1);
        }

        return {
          width: result.width,
          height: result.height,
          data: new Uint8ClampedArray(result.buffer),
        };
      } catch (error) {
        const failure = error as WorkerTaskFailure;
        const jobFailure = createJobFailure(
          failure.code ?? 'WORKER_ERROR',
          failure.message || 'Image worker failed'
        );

        // 用户取消时 cancel() 已经把状态重置为 idle，这里不要再报错
        if (failure.code !== 'ABORTED' && mountedRef.current) {
          setStatus('error');
          setError(jobFailure);
        }

        throw jobFailure;
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        if (workerRef.current === worker) workerRef.current = null;
      }
    },
    [runOnMainThread]
  );

  const cancel = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;

    workerRef.current?.terminate();
    workerRef.current = null;

    if (mountedRef.current) {
      setStatus('idle');
      setProgress(0);
      setError(null);
    }
  }, []);

  const reset = useCallback(() => {
    if (mountedRef.current) {
      setStatus('idle');
      setProgress(0);
      setError(null);
    }
  }, []);

  return {
    status,
    progress,
    stage,
    error,
    run,
    cancel,
    reset,
  };
}
