import type { WorkerResponseMessage } from './protocol';

/** Worker 端可用的最小作用域，避免依赖 WebWorker 类型库 */
interface WorkerScope {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
}

export interface WorkerTaskContext {
  /** 进度 0–1，stage 由业务决定 */
  report: (progress: number, stage?: string) => void;
}

export interface WorkerTaskOutput<TResult> {
  result: TResult;
  transfer?: Transferable[];
}

export type WorkerTaskHandler<TRequest extends { id: string }, TResult> = (
  request: TRequest,
  context: WorkerTaskContext
) => Promise<WorkerTaskOutput<TResult>>;

/**
 * Worker 入口统一封装：处理 try/catch、进度与结果消息，业务只关心请求本身。
 */
export function createWorkerHandler<TRequest extends { id: string }, TResult>(
  handler: WorkerTaskHandler<TRequest, TResult>
): void {
  const scope = globalThis as unknown as WorkerScope;

  scope.onmessage = async (event: MessageEvent<unknown>) => {
    const request = event.data as TRequest;

    const post = (
      message: WorkerResponseMessage<TResult>,
      transfer?: Transferable[]
    ) => {
      scope.postMessage(message, transfer);
    };

    try {
      const { result, transfer } = await handler(request, {
        report: (progress, stage) => {
          post({
            id: request.id,
            type: 'progress',
            progress,
            stage,
          });
        },
      });
      post({ id: request.id, type: 'result', result }, transfer);
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      post({
        id: request.id,
        type: 'error',
        code: typeof code === 'string' ? code : undefined,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };
}
