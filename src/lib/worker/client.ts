import type { WorkerResponseMessage } from './protocol';

export interface WorkerTaskFailure extends Error {
  code?: string;
}

/** 与项目其他错误保持一致：用函数创建带 code 的 Error，而不是自定义 class */
export function createWorkerTaskFailure(
  message: string,
  code?: string
): WorkerTaskFailure {
  const error = new Error(message) as WorkerTaskFailure;
  error.code = code;
  return error;
}

export interface RunWorkerTaskOptions<TRequest extends { id: string }> {
  worker: Worker;
  request: TRequest;
  /** 需要转移的 ArrayBuffer 等，避免结构化克隆拷贝 */
  transfer?: Transferable[];
  /** 进度 0–1，stage 由具体 Worker 决定 */
  onProgress?: (progress: number, stage?: string) => void;
  /** 单次任务 Worker（如图片混淆）在结束或取消后直接终止 */
  terminateOnSettle?: boolean;
  signal?: AbortSignal;
}

/**
 * 向 Worker 发送一次任务并按 id 等待结果。
 * 同一个 Worker 可以同时服务多个任务，消息按 id 分流。
 */
export function runWorkerTask<TRequest extends { id: string }, TResult>({
  worker,
  request,
  transfer,
  onProgress,
  terminateOnSettle = false,
  signal,
}: RunWorkerTaskOptions<TRequest>): Promise<TResult> {
  return new Promise<TResult>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      worker.removeEventListener('message', handleMessage);
      worker.removeEventListener('error', handleError);
      signal?.removeEventListener('abort', handleAbort);
      if (terminateOnSettle) worker.terminate();
    };

    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      finish();
    };

    const handleMessage = (
      event: MessageEvent<WorkerResponseMessage<TResult>>
    ) => {
      const message = event.data;
      if (!message || message.id !== request.id) return;

      if (message.type === 'progress') {
        onProgress?.(message.progress, message.stage);
        return;
      }

      if (message.type === 'result') {
        settle(() => resolve(message.result));
        return;
      }

      settle(() =>
        reject(createWorkerTaskFailure(message.message, message.code))
      );
    };

    const handleError = (event: ErrorEvent) => {
      settle(() =>
        reject(
          createWorkerTaskFailure(
            event.message || 'Worker 执行失败',
            'WORKER_ERROR'
          )
        )
      );
    };

    const handleAbort = () => {
      settle(() => reject(createWorkerTaskFailure('任务已取消', 'ABORTED')));
    };

    if (signal?.aborted) {
      settle(() => reject(createWorkerTaskFailure('任务已取消', 'ABORTED')));
      return;
    }

    worker.addEventListener('message', handleMessage);
    worker.addEventListener('error', handleError);
    signal?.addEventListener('abort', handleAbort);
    worker.postMessage(request, transfer ?? []);
  });
}
